import { randomBytes } from "node:crypto";
import { createSecurityAuditKeyWrapper, type SecurityAuditKeyWrapper } from "./credential-store.js";
import {
  db,
  getDatabaseTotalChanges,
  getLastSecurityAuditEvent,
  getSecurityAuditDataVersion,
  getSecurityAuditHead,
  getSecurityAuditState,
  insertSecurityAuditEvent,
  insertSecurityAuditHead,
  insertSecurityAuditState,
  listSecurityAuditEvents,
  listSecurityAuditRequestEvents,
  updateSecurityAuditHead,
  withTransaction,
} from "./db.js";
import {
  appendVerifiedSecurityAuditEvent,
  createSecurityAuditCheckpoint,
  createSecurityAuditCommitment,
  makeAuthorizationAuditPayload,
  makeExecutionAuditPayload,
  makeResultAuditPayload,
  verifyAndIndexSecurityAuditChain,
  verifySecurityAuditChain,
  verifySecurityAuditEventHash,
  verifySecurityAuditCheckpoint,
  type AppendSecurityAuditEventInput,
  type AuthorizationAuditPayload,
  type SecurityAuditCheckpoint,
  type SecurityAuditEvent,
} from "./security-audit.js";

export interface SecurityAuditJournalSummary {
  readonly schemaVersion: 1;
  readonly integrity: "verified";
  readonly eventCount: number;
  readonly headHash: string;
}

export interface SecurityAuditJournal {
  readonly append: (input: AppendSecurityAuditEventInput) => Promise<SecurityAuditEvent>;
  readonly commit: (value: unknown) => string;
  readonly verify: () => Promise<SecurityAuditJournalSummary>;
  readonly close: () => void;
}

const timestampPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

function assertPersistedState(state: NonNullable<ReturnType<typeof getSecurityAuditState>>, wrapper: SecurityAuditKeyWrapper): void {
  if (state.schemaVersion !== 1
    || state.algorithm !== wrapper.algorithm
    || state.scope !== wrapper.scope
    || !Buffer.isBuffer(state.wrappedKey)
    || state.wrappedKey.length < 1
    || state.wrappedKey.length > 64 * 1024
    || !timestampPattern.test(state.createdAt)
    || new Date(state.createdAt).toISOString() !== state.createdAt) {
    throw new Error("Security audit state is invalid");
  }
}

function readAuditHead(): SecurityAuditCheckpoint {
  const head = getSecurityAuditHead();
  if (!head) throw new Error("Security audit checkpoint is missing");
  return head;
}

function verifyPersistedAudit(masterKey: Uint8Array) {
  const { requests, summary } = verifyAndIndexSecurityAuditChain(listSecurityAuditEvents(), masterKey);
  const head = readAuditHead();
  verifySecurityAuditCheckpoint(head, summary, masterKey);
  return { requests, head };
}

function verifyPersistedTip(expected: SecurityAuditCheckpoint, masterKey: Uint8Array, mismatch: string): void {
  const head = readAuditHead();
  verifySecurityAuditCheckpoint(head, { eventCount: expected.eventCount, headHash: expected.headHash }, masterKey);
  const last = getLastSecurityAuditEvent();
  if (last) verifySecurityAuditEventHash(last, masterKey);
  if (head.checkpointMac !== expected.checkpointMac || (last?.sequence ?? 0) !== expected.eventCount
    || (last && last.eventHash !== expected.headHash)) throw new Error(mismatch);
}

function persistSecurityAuditEvent(
  head: SecurityAuditCheckpoint,
  event: SecurityAuditEvent,
  masterKey: Uint8Array
): SecurityAuditCheckpoint {
  const changesBefore = getDatabaseTotalChanges();
  insertSecurityAuditEvent(event);
  const next = createSecurityAuditCheckpoint(masterKey, { eventCount: event.sequence, headHash: event.eventHash });
  updateSecurityAuditHead(head, next);
  verifyPersistedTip(next, masterKey, "Security audit append verification failed");
  // One event and one head. Any other write means a planted trigger touched rows the tip check does not read.
  if (getDatabaseTotalChanges() - changesBefore !== 2) throw new Error("Security audit append changed unexpected rows");
  return next;
}

interface VerifiedAuditState {
  readonly dataVersion: number;
  readonly head: SecurityAuditCheckpoint;
}

function recoverIncompleteAuditRequests(masterKey: Uint8Array): VerifiedAuditState {
  return withTransaction(() => {
    const dataVersion = getSecurityAuditDataVersion();
    const persisted = verifyPersistedAudit(masterKey);
    let head = persisted.head;
    const history = (id: string) => persisted.requests.get(id) ?? [];
    for (const related of persisted.requests.values()) {
      if (related.length === 4) continue;
      const request = related[0];
      if (!request || request.phase !== "request") throw new Error("Security audit recovery found an invalid request prefix");
      const common = {
        principal: request.principal,
        operationKind: request.operationKind,
        operationName: request.operationName,
        requestCommitment: request.requestCommitment,
      } as const;
      const append = (input: AppendSecurityAuditEventInput): void => {
        const event = appendVerifiedSecurityAuditEvent(head, history, input, masterKey);
        head = persistSecurityAuditEvent(head, event, masterKey);
        related.push(event);
      };
      if (related.length === 1) {
        append({
          ...common,
          phase: "authorization",
          correlation: request.correlation,
          outcome: "denied",
          code: "SEC06_RECOVERED_INCOMPLETE_REQUEST",
          safePayload: makeAuthorizationAuditPayload({
            decision: "denied",
            policyDigest: null,
            personaDigest: null,
            approvalKind: "none",
          }),
        });
      }
      const authorization = related[1];
      if (!authorization || authorization.phase !== "authorization") throw new Error("Security audit recovery found an invalid authorization prefix");
      if (related.length === 2) {
        append({
          ...common,
          phase: "execution",
          correlation: authorization.correlation,
          outcome: "not_started",
          code: "SEC06_RECOVERED_INCOMPLETE_REQUEST",
          safePayload: makeExecutionAuditPayload({ state: "not_started", executor: "none", profile: null, proofDigest: null }),
        });
      }
      const execution = related[2];
      if (!execution || execution.phase !== "execution") throw new Error("Security audit recovery found an invalid execution prefix");
      if (related.length === 3) {
        const decision = (authorization.safePayload as AuthorizationAuditPayload).decision;
        const status = decision === "denied" ? "denied" : "interrupted";
        append({
          ...common,
          phase: "result",
          correlation: execution.correlation,
          outcome: status,
          code: "SEC06_RECOVERED_INCOMPLETE_REQUEST",
          safePayload: makeResultAuditPayload({
            status,
            durationMs: 0,
            outputBytes: 0,
            truncated: false,
            resultCommitment: null,
          }),
        });
      }
    }
    if (head !== persisted.head && verifyPersistedAudit(masterKey).head.checkpointMac !== head.checkpointMac) {
      throw new Error("Security audit recovery checkpoint differs");
    }
    return { dataVersion, head };
  });
}

async function loadOrCreateMasterKey(wrapper: SecurityAuditKeyWrapper): Promise<Buffer> {
  let state = getSecurityAuditState();
  if (!state) {
    if (getLastSecurityAuditEvent() || getSecurityAuditHead()) throw new Error("Security audit key is missing for an existing chain");
    const generated = randomBytes(32);
    let wrapped: Buffer | null = null;
    try {
      wrapped = await wrapper.wrapKey(generated);
      if (!Buffer.isBuffer(wrapped) || wrapped.length < 1 || wrapped.length > 64 * 1024) throw new Error("Security audit key wrapping failed");
      const genesis = createSecurityAuditCheckpoint(generated, verifySecurityAuditChain([], generated));
      withTransaction(() => {
        if (getSecurityAuditState() || getSecurityAuditHead() || getLastSecurityAuditEvent()) {
          throw new Error("Security audit state was initialized concurrently");
        }
        insertSecurityAuditState(Object.freeze({
          schemaVersion: 1,
          algorithm: wrapper.algorithm,
          scope: wrapper.scope,
          wrappedKey: Buffer.from(wrapped as Buffer),
          createdAt: new Date().toISOString(),
        }));
        insertSecurityAuditHead(genesis);
      });
      return Buffer.from(generated);
    } finally {
      generated.fill(0);
      wrapped?.fill(0);
    }
  }
  assertPersistedState(state, wrapper);
  const masterKey = await wrapper.unwrapKey(state.wrappedKey);
  state.wrappedKey.fill(0);
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== 32) {
    if (Buffer.isBuffer(masterKey)) masterKey.fill(0);
    throw new Error("Security audit key is unavailable");
  }
  return masterKey;
}

export async function openSecurityAuditJournal(
  wrapper: SecurityAuditKeyWrapper = createSecurityAuditKeyWrapper()
): Promise<SecurityAuditJournal> {
  if (!wrapper || wrapper.algorithm !== "electron-safe-storage"
    || wrapper.scope !== "windows-dpapi-current-user-v1"
    || typeof wrapper.wrapKey !== "function"
    || typeof wrapper.unwrapKey !== "function") {
    throw new TypeError("Security audit key wrapper is invalid");
  }
  const masterKey = await loadOrCreateMasterKey(wrapper);
  let closed = false;
  let poisoned = false;
  let poisonCause = "unknown";
  let tail = Promise.resolve();
  let verified: VerifiedAuditState | undefined;
  // A nested transaction only released a savepoint. Its outer owner can still roll back.
  const rememberCommitted = (state: VerifiedAuditState): void => {
    verified = db.inTransaction ? undefined : state;
  };
  try {
    rememberCommitted(recoverIncompleteAuditRequests(masterKey));
  } catch (error) {
    masterKey.fill(0);
    throw error;
  }

  const requireOpen = (): void => {
    if (closed) throw new Error("Security audit journal is closed");
    if (poisoned) throw new Error(`Security audit journal is poisoned: ${poisonCause}`);
  };
  const enqueue = <T>(action: () => T): Promise<T> => {
    requireOpen();
    const operation = tail.then(() => {
      requireOpen();
      try { return action(); }
      catch (error) {
        poisoned = true;
        poisonCause = error instanceof Error ? error.message : String(error);
        throw error;
      }
    });
    tail = operation.then(() => undefined, () => undefined);
    return operation;
  };

  return Object.freeze({
    append: (input: AppendSecurityAuditEventInput) => enqueue(() => {
      const { event, state } = withTransaction(() => {
        const dataVersion = getSecurityAuditDataVersion();
        let head: SecurityAuditCheckpoint;
        if (verified?.dataVersion === dataVersion) {
          head = verified.head;
          verifyPersistedTip(head, masterKey, "Security audit checkpoint differs from the event chain");
        } else {
          head = verifyPersistedAudit(masterKey).head;
        }
        const history = (requestId: string) => {
          const related = listSecurityAuditRequestEvents(requestId);
          for (const row of related) verifySecurityAuditEventHash(row, masterKey);
          return related;
        };
        const event = appendVerifiedSecurityAuditEvent(head, history, input, masterKey);
        const next = persistSecurityAuditEvent(head, event, masterKey);
        return { event, state: { dataVersion, head: next } };
      });
      rememberCommitted(state);
      return event;
    }),
    commit: (value: unknown) => {
      requireOpen();
      return createSecurityAuditCommitment(masterKey, value);
    },
    verify: () => enqueue(() => {
      const state = withTransaction(() => ({
        dataVersion: getSecurityAuditDataVersion(),
        head: verifyPersistedAudit(masterKey).head,
      }));
      rememberCommitted(state);
      return Object.freeze({ schemaVersion: 1 as const, integrity: "verified" as const, eventCount: state.head.eventCount, headHash: state.head.headHash });
    }),
    close: () => {
      if (closed) return;
      closed = true;
      masterKey.fill(0);
    },
  });
}
