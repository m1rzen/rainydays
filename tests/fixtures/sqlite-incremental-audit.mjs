import assert from "node:assert/strict";
import { Hmac } from "node:crypto";
import Database from "better-sqlite3";
import * as db from "../../dist/db.js";
import { appendVerifiedSecurityAuditEvent, createSecurityAuditCheckpoint } from "../../dist/security-audit.js";
import { openSecurityAuditJournal } from "../../dist/security-audit-journal.js";

async function countAppend(journal, input) {
  const prototype = Object.getPrototypeOf(db.db.prepare("SELECT 1"));
  const { all, get } = prototype;
  const update = Hmac.prototype.update;
  const counts = { rows: 0, eventHashes: 0 };
  try {
    prototype.all = function (...args) {
      const rows = all.apply(this, args);
      if (/FROM security_audit_events\b/iu.test(this.source)) counts.rows += rows.length;
      return rows;
    };
    prototype.get = function (...args) {
      const row = get.apply(this, args);
      if (row && /FROM security_audit_events\b/iu.test(this.source)) counts.rows++;
      return row;
    };
    Hmac.prototype.update = function (...args) {
      if (args[0] === "mini-lux/sec06/audit-event/v1\0") counts.eventHashes++;
      return update.apply(this, args);
    };
    await journal.append(input);
    return counts;
  } finally {
    prototype.get = get;
    prototype.all = all;
    Hmac.prototype.update = update;
  }
}

export async function checkIncrementalAudit(mainPath) {
  let key;
  const wrapper = {
    algorithm: "electron-safe-storage", scope: "windows-dpapi-current-user-v1",
    wrapKey: async generated => { key = Buffer.from(generated); return Buffer.from("test-key"); },
    unwrapKey: async () => Buffer.from(key),
  };
  const journal = await openSecurityAuditJournal(wrapper);
  const commitment = journal.commit("fixture");
  const stages = [
    { phase: "request", outcome: "received", safePayload: { ingress: "agent-tool", argumentBytes: 7, argumentsCommitment: commitment } },
    { phase: "authorization", outcome: "denied", safePayload: { decision: "denied", policyDigest: null, personaDigest: null, approvalKind: "none" } },
    { phase: "execution", outcome: "not_started", safePayload: { state: "not_started", executor: "none", profile: null, proofDigest: null } },
    { phase: "result", outcome: "denied", safePayload: { status: "denied", durationMs: 0, outputBytes: 0, truncated: false, resultCommitment: null } },
  ];
  function input(requestId, phaseIndex, parentRequestId = null) {
    return {
      principal: "agent", operationKind: "tool", operationName: "fixture", code: null, requestCommitment: commitment,
      correlation: { sessionId: "session", runId: "run", requestId, parentRequestId, toolCallId: null, contextId: null, executionId: null },
      ...stages[phaseIndex],
    };
  }
  function seedRequests(from, until) {
    db.withTransaction(() => {
      const start = db.getSecurityAuditHead();
      let summary = { eventCount: start.eventCount, headHash: start.headHash };
      for (let i = from; i < until; i++) {
        const related = [];
        for (let stage = 0; stage < stages.length; stage++) {
          const event = appendVerifiedSecurityAuditEvent(summary, () => related, input("seed-" + i, stage), key);
          db.insertSecurityAuditEvent(event);
          related.push(event);
          summary = { eventCount: event.sequence, headHash: event.eventHash };
        }
      }
      db.updateSecurityAuditHead(start, createSecurityAuditCheckpoint(key, summary));
    });
  }

  let reopened;
  try {
    seedRequests(0, 1);
    assert.equal((await journal.verify()).eventCount, 4);
    const small = await countAppend(journal, input("child", 0, "seed-0"));
    for (let stage = 1; stage < stages.length; stage++) await journal.append(input("child", stage, "seed-0"));
    seedRequests(2, 500);
    assert.equal((await journal.verify()).eventCount, 2000);
    const large = await countAppend(journal, input("next-child", 0, "seed-0"));
    assert.deepEqual(large, small);
    assert(large.rows >= 3 && large.rows <= 6, JSON.stringify(large));
    assert(large.eventHashes >= 3 && large.eventHashes <= 7, JSON.stringify(large));

    const committed = db.getSecurityAuditHead();
    const pending = input("rolled-back", 0);
    db.db.exec("BEGIN");
    try {
      assert.equal((await journal.append(pending)).sequence, committed.eventCount + 1);
      assert.equal(db.getSecurityAuditHead().eventCount, committed.eventCount + 1);
    } finally {
      db.db.exec("ROLLBACK");
    }
    assert.deepEqual(db.getSecurityAuditHead(), committed);
    const retried = await journal.append(pending);
    assert.equal(retried.sequence, committed.eventCount + 1);
    assert.equal(retried.previousEventHash, committed.headHash);

    // A deferred constraint fails only at COMMIT: the bad row is added after the last read-back check.
    db.db.exec(`CREATE TEMP TABLE fixture_parent(id INTEGER PRIMARY KEY);
      CREATE TEMP TABLE fixture_child(id INTEGER REFERENCES fixture_parent DEFERRABLE INITIALLY DEFERRED);`);
    const prototype = Object.getPrototypeOf(db.db.prepare("SELECT 1"));
    const { get } = prototype;
    let changeReads = 0;
    prototype.get = function (...args) {
      const value = get.apply(this, args);
      if (this.source === "SELECT total_changes()" && ++changeReads === 2) db.db.exec("INSERT INTO fixture_child VALUES (1)");
      return value;
    };
    const beforeFailure = db.getSecurityAuditHead();
    try {
      await assert.rejects(journal.append(input("cannot-commit", 0)), /FOREIGN KEY constraint failed/u);
    } finally {
      prototype.get = get;
    }
    assert.equal(changeReads, 2);
    assert.throws(() => journal.commit("after failure"), /poisoned/u);
    assert.deepEqual(db.getSecurityAuditHead(), beforeFailure);
    assert.equal(db.getLastSecurityAuditEvent().eventHash, beforeFailure.headHash);
    journal.close();
    reopened = await openSecurityAuditJournal(wrapper);
    await reopened.append(input("changed-parent", 0, "seed-0"));

    db.db.exec("BEGIN");
    try {
      db.db.exec("DROP TRIGGER security_audit_events_no_update");
      db.db.prepare("UPDATE security_audit_events SET outcome = 'changed' WHERE sequence = 1").run();
      await assert.rejects(reopened.append(input("changed-parent", 1, "seed-0")), /event hash differs/u);
      assert.throws(() => reopened.commit("parent was modified"), /poisoned/u);
    } finally {
      db.db.exec("ROLLBACK");
      reopened.close();
    }
    reopened = await openSecurityAuditJournal(wrapper);

    db.db.exec("BEGIN");
    try {
      db.db.exec(`DROP TRIGGER security_audit_events_no_update;
        CREATE TEMP TRIGGER fixture_changed_row AFTER INSERT ON main.security_audit_events
        BEGIN UPDATE security_audit_events SET outcome = 'changed' WHERE sequence = NEW.sequence; END;`);
      const beforeInsert = db.getSecurityAuditHead();
      await assert.rejects(reopened.append(input("changed-on-write", 0)), /event hash differs/u);
      assert.deepEqual(db.getSecurityAuditHead(), beforeInsert);
    } finally {
      db.db.exec("ROLLBACK");
      reopened.close();
    }
    reopened = await openSecurityAuditJournal(wrapper);
    const other = new Database(mainPath);
    try {
      // A trigger planted by another connection leaves the chain valid until the next append fires it.
      other.exec(`DROP TRIGGER security_audit_events_no_update;
        CREATE TRIGGER fixture_old_row AFTER INSERT ON security_audit_events
        BEGIN UPDATE security_audit_events SET outcome = 'changed' WHERE sequence = 1; END;`);
      const beforePlanted = db.getSecurityAuditHead();
      await assert.rejects(reopened.append(input("planted-trigger", 0)), /changed unexpected rows/u);
      assert.deepEqual(db.getSecurityAuditHead(), beforePlanted);
      other.exec("DROP TRIGGER fixture_old_row");
      reopened.close();
      reopened = await openSecurityAuditJournal(wrapper);
      other.transaction(() => {
        assert.equal(other.prepare("UPDATE security_audit_events SET outcome = 'changed' WHERE sequence = 1").run().changes, 1);
      })();
      const beforeTamperCheck = db.getSecurityAuditHead();
      await assert.rejects(reopened.append(input("after-external-commit", 0)), /event hash differs/u);
      assert.throws(() => reopened.append(input("poisoned", 0)), /journal is poisoned/u);
      assert.deepEqual(db.getSecurityAuditHead(), beforeTamperCheck);
    } finally {
      other.close();
    }
    return large;
  } finally {
    reopened?.close();
    journal.close();
    key.fill(0);
    await db.closeDb();
  }
}
