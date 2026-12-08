
    // ========== 全局状态 ==========
    const messagesEl = document.getElementById("messages");
    const documentOutputsEl = document.getElementById("document-outputs");
    const inputEl = document.getElementById("input");
    const formEl = document.getElementById("input-form");
    const submitBtn = document.getElementById("submit");
    const personaSelect = document.getElementById("persona-select");
    const personaInfo = document.getElementById("persona-info");
    const sessionListEl = document.getElementById("session-list");
    const currentTitleEl = document.getElementById("current-title");
    const taskPanel = document.getElementById("task-panel");
    const taskListEl = document.getElementById("task-list");
    const subagentPanel = document.getElementById("subagent-panel");
    const subagentListEl = document.getElementById("subagent-list");
    const subagentProgressText = document.getElementById("subagent-progress-text");
    const slashMenu = document.getElementById("slash-menu");
    const pinArea = document.getElementById("pin-area");
    const statusDot = document.getElementById("status-dot");
    const statusText = document.getElementById("status-text");
    const statusTokens = document.getElementById("status-tokens");
    const statusModel = document.getElementById("status-model");
    const statusPersona = document.getElementById("status-persona");
    const appVersionEl = document.getElementById("app-version");
    const workbenchTreeEl = document.getElementById("workbench-pane-tree");
    const workbenchStagingEl = document.getElementById("workbench-staging");
    const attachmentDraftListEl = document.getElementById("attachment-draft-list");
    const attachmentFileInputEl = document.getElementById("attachment-file-input");
    const responseAnnouncerEl = document.getElementById("response-announcer");
    const baseDocumentTitle = document.title;

    // All shell and generated controls share the same square SVG symbols.
    function createUiIcon(name) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", `#i-${name}`);
      svg.appendChild(use);
      return svg;
    }
    function iconMarkup(name) {
      return createUiIcon(name).outerHTML;
    }
    function renderWelcomeState() {
      if (messagesEl.querySelector(".msg, .welcome-state")) return;
      messagesEl.prepend(document.getElementById("welcome-template").content.cloneNode(true));
    }

    let currentSessionId = null;
    let modelConfigured = null; // unknown until the first /api/status answer
    const unavailableSessionIds = new Set();
    let sessionSelectionGeneration = 0;
    let sessionSelectionQueue = Promise.resolve();
    let knownSessions = [];
    let desktopState = { schemaVersion: 1, unread: 0, running: 0, errors: 0, firstUnreadSessionId: null, sessions: [], notifications: [] };
    let desktopEvents = null;
    let desktopNavigationQueue = Promise.resolve();
    let desktopNavigationReady = false;
    const pendingDesktopNavigationTargets = [];
    const handledDesktopNotificationIds = new Set();
    let removeDesktopNotificationClick = null;
    let workbenchLayout = null;
    let workbenchRevision = 0;
    const closedWorkbenchTabs = [];
    const inputHistoryBySession = new Map();
    let historyNavIndex = -1;
    let historyDraftBeforeNavigation = "";
    function sessionHistory(sessionId) {
      if (!inputHistoryBySession.has(sessionId)) {
        let history = [];
        try {
          const parsed = JSON.parse(localStorage.getItem("rd-history-" + sessionId) || "[]");
          if (Array.isArray(parsed)) history = parsed.filter(value => typeof value === "string" && value.length > 0 && value.length <= 32768).slice(-50);
        } catch {}
        inputHistoryBySession.set(sessionId, history);
      }
      return inputHistoryBySession.get(sessionId);
    }
    function pushSessionHistory(sessionId, text) {
      if (!sessionId || typeof text !== "string" || text.length < 1 || text.length > 32768) return;
      const history = sessionHistory(sessionId);
      if (history[history.length - 1] !== text) history.push(text);
      if (history.length > 50) history.splice(0, history.length - 50);
      try { localStorage.setItem("rd-history-" + sessionId, JSON.stringify(history)); } catch {}
    }
    function saveDraft(sessionId, value) {
      if (!sessionId) return;
      try { localStorage.setItem("rd-draft-" + sessionId, value); } catch {}
    }
    function restoreDraft(sessionId) {
      historyNavIndex = -1;
      historyDraftBeforeNavigation = "";
      let value = "";
      try { value = localStorage.getItem("rd-draft-" + sessionId) || ""; } catch {}
      inputEl.value = value;
      resizeMessageInput();
    }
    const activeRunsBySession = new Map();
    const runOutcomesBySession = new Map();
    const questionsBySession = new Map();
    let missionTasks = [];
    const sessionAutoApproveBySession = new Map();
    const AUTO_APPROVE_OFF_TITLE = "开启后，本对话的例行工具调用自动放行。删除、推送和对外发送仍会询问；不建议在长对话中开启。";
    function renderAutoApproveToggle() {
      const btn = document.getElementById("auto-approve-toggle");
      if (!btn) return;
      const enabled = Boolean(currentSessionId && sessionAutoApproveBySession.get(currentSessionId) === true);
      btn.setAttribute("aria-pressed", enabled ? "true" : "false");
      btn.textContent = enabled ? "⚡ Auto 授权: 开" : "⚡ Auto 授权: 关";
      btn.title = enabled ? "Auto 已开启：例行工具调用会自动放行，请留意助手的操作。删除、推送和对外发送仍会询问；对话整理历史时会自动关闭。" : AUTO_APPROVE_OFF_TITLE;
    }
    const attachmentUploads = new Map();
    let attachmentDrafts = [];
    let attachmentLoadGeneration = 0;
    let subagentPollTimer = null;
    const dialogStack = [];
    const dialogReturnFocus = new WeakMap();
    const sidebarEl = document.getElementById("sidebar");
    const sidebarMedia = matchMedia("(max-width:720px)");
    const focusableSelector = [
      "button:not([disabled])", "a[href]", "input:not([disabled])", "select:not([disabled])",
      "textarea:not([disabled])", "[tabindex]:not([tabindex='-1'])",
    ].join(",");

    function isRestorableFocusTarget(element) {
      return element instanceof HTMLElement && element.isConnected
        && !element.closest("[inert], [hidden], [aria-hidden='true']")
        && element.getClientRects().length > 0;
    }

    function visibleFocusableElements(container) {
      return Array.from(container.querySelectorAll(focusableSelector)).filter(isRestorableFocusTarget);
    }

    function syncDialogInertState() {
      const active = dialogStack.at(-1) || null;
      for (const child of document.body.children) {
        if (child.tagName === "SCRIPT") continue;
        const hiddenSidebar = child === sidebarEl && (sidebarMedia.matches
          ? !document.body.classList.contains("sidebar-visible") : document.body.classList.contains("sidebar-collapsed"));
        child.inert = Boolean(active && child !== active) || hiddenSidebar;
      }
    }

    function syncSidebarPresentation() {
      const narrow = sidebarMedia.matches;
      if (!narrow && dialogStack.includes(sidebarEl)) {
        document.body.classList.remove("sidebar-visible");
        hideAccessibleDialog(sidebarEl);
      }
      const open = narrow ? document.body.classList.contains("sidebar-visible") : !document.body.classList.contains("sidebar-collapsed");
      sidebarEl.setAttribute("aria-hidden", String(!open));
      if (!narrow || !open) { sidebarEl.removeAttribute("role"); sidebarEl.removeAttribute("aria-modal"); }
      document.querySelectorAll("[data-action='toggle-sidebar']").forEach(button => button.setAttribute("aria-expanded", String(open)));
      syncDialogInertState();
    }

    function setSidebarOpen(open) {
      if (sidebarMedia.matches) {
        document.body.classList.toggle("sidebar-visible", open);
        if (open) {
          sidebarEl.setAttribute("role", "dialog"); sidebarEl.setAttribute("aria-modal", "true");
          showAccessibleDialog(sidebarEl, ".sidebar-close");
        } else hideAccessibleDialog(sidebarEl);
      } else {
        document.body.classList.toggle("sidebar-collapsed", !open);
        if (!open) queueMicrotask(() => Array.from(document.querySelectorAll(".sidebar-open")).find(isRestorableFocusTarget)?.focus());
      }
      syncSidebarPresentation();
    }
    sidebarMedia.addEventListener("change", syncSidebarPresentation);

    function showAccessibleDialog(modal, initialFocus) {
      const existingIndex = dialogStack.indexOf(modal);
      if (existingIndex >= 0) dialogStack.splice(existingIndex, 1);
      if (!dialogReturnFocus.has(modal)) dialogReturnFocus.set(modal, document.activeElement instanceof HTMLElement ? document.activeElement : null);
      dialogStack.push(modal);
      modal.classList.add("visible");
      modal.setAttribute("aria-hidden", "false");
      syncDialogInertState();
      queueMicrotask(() => {
        const preferred = typeof initialFocus === "string" ? modal.querySelector(initialFocus) : initialFocus;
        (preferred || visibleFocusableElements(modal)[0] || modal).focus();
      });
    }

    function hideAccessibleDialog(modal) {
      const index = dialogStack.indexOf(modal);
      const wasTop = index >= 0 && index === dialogStack.length - 1;
      const previous = dialogReturnFocus.get(modal) || null;
      if (index >= 0) {
        for (const upperDialog of dialogStack.slice(index + 1)) {
          const upperReturnTarget = dialogReturnFocus.get(upperDialog);
          if (upperReturnTarget instanceof Node && modal.contains(upperReturnTarget)) dialogReturnFocus.set(upperDialog, previous);
        }
        dialogStack.splice(index, 1);
      }
      modal.classList.remove("visible");
      modal.setAttribute("aria-hidden", "true");
      dialogReturnFocus.delete(modal);
      syncDialogInertState();
      if (!wasTop) return;
      const active = dialogStack.at(-1) || null;
      const target = active
        ? (previous && active.contains(previous) && isRestorableFocusTarget(previous) ? previous : visibleFocusableElements(active)[0] || active)
        : previous;
      if (isRestorableFocusTarget(target)) queueMicrotask(() => target.focus());
    }

    function installAccessibleNames() {
      document.querySelectorAll("button[title]:not([aria-label])").forEach(button => button.setAttribute("aria-label", button.title));
      document.querySelectorAll(".settings-grid").forEach(grid => {
        let pendingLabel = "";
        for (const child of grid.children) {
          if (child.matches("label") && !child.querySelector("input,select,textarea")) {
            pendingLabel = child.textContent.trim();
            continue;
          }
          const controls = child.matches("input,select,textarea") ? [child] : Array.from(child.querySelectorAll("input,select,textarea"));
          if (controls.length === 0) continue;
          for (const control of controls) {
            if (control.labels?.length || control.hasAttribute("aria-label") || control.hasAttribute("aria-labelledby")) continue;
            const label = control.placeholder || pendingLabel;
            if (label) control.setAttribute("aria-label", label);
          }
          pendingLabel = "";
        }
      });
    }

    function trapActiveDialogFocus(event) {
      const active = dialogStack.at(-1);
      if (!active || event.key !== "Tab") return false;
      const focusable = visibleFocusableElements(active);
      if (focusable.length === 0) { event.preventDefault(); active.focus(); return true; }
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      return true;
    }

    function sessionHeaders(sessionId = currentSessionId, json = false) {
      const headers = {};
      if (json) headers["Content-Type"] = "application/json";
      if (sessionId) headers["X-RainyDays-Session"] = sessionId;
      return headers;
    }

    if (typeof marked !== "undefined") { marked.setOptions({ breaks: true, gfm: true }); }

    function sanitizeHtml(html) {
      const template = document.createElement("template");
      template.innerHTML = html;
      const allowedTags = new Set([
        "P", "BR", "PRE", "CODE", "STRONG", "B", "EM", "I", "DEL", "S", "BLOCKQUOTE",
        "UL", "OL", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "HR", "A", "IMG",
        "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TH", "TD", "DETAILS", "SUMMARY",
      ]);
      const allowedAttributes = new Set(["href", "src", "alt", "title", "class", "colspan", "rowspan", "start"]);
      const dangerousTags = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "LINK", "META", "FORM", "INPUT", "BUTTON", "SVG", "MATH", "TEMPLATE"]);

      for (const el of Array.from(template.content.querySelectorAll("*")).reverse()) {
        if (dangerousTags.has(el.tagName)) { el.remove(); continue; }
        if (!allowedTags.has(el.tagName)) {
          el.replaceWith(document.createTextNode(el.textContent || ""));
          continue;
        }
        for (const attr of Array.from(el.attributes)) {
          const name = attr.name.toLowerCase();
          if (!allowedAttributes.has(name)) { el.removeAttribute(attr.name); continue; }
          if (name === "href" || name === "src") {
            const normalized = attr.value.replace(/[\u0000-\u0020\u007f-\u009f]/g, "");
            try {
              const parsed = new URL(normalized, location.href);
              const allowedProtocols = name === "href" ? new Set(["http:", "https:", "mailto:"]) : new Set(["http:", "https:"]);
              if (!allowedProtocols.has(parsed.protocol)) el.removeAttribute(attr.name);
              else el.setAttribute(attr.name, normalized);
            } catch { el.removeAttribute(attr.name); }
          }
        }
        if (el.tagName === "A") {
          el.setAttribute("rel", "noopener noreferrer");
          el.setAttribute("target", "_blank");
        }
      }
      return template.innerHTML;
    }

    function highlightRenderedCode() {
      if (typeof hljs === "undefined") return;
      document.querySelectorAll("pre code:not([data-highlighted])").forEach(block => {
        try { hljs.highlightElement(block); block.dataset.highlighted = "true"; } catch(e) {}
      });
    }

    function renderMarkdown(text) {
      if (typeof marked !== "undefined") {
        try {
          const html = sanitizeHtml(marked.parse(text));
          setTimeout(highlightRenderedCode, 0);
          return html;
        } catch(e) { return escapeHtml(text); }
      }
      return escapeHtml(text);
    }

    const slashCommands = [
      { cmd: "/clear", desc: "清空当前对话记忆", action: () => clearChat() },
      { cmd: "/compact", desc: "手动压缩对话历史", action: () => sendSlashMessage("请压缩对话历史") },
      { cmd: "/persona", desc: "切换 Persona（后接名称）", action: null },
      { cmd: "/pin", desc: "固定一条持久指令（后接内容）", action: null },
      { cmd: "/pins", desc: "列出所有固定指令", action: () => loadPins() },
      { cmd: "/unpin", desc: "移除固定指令（后接序号）", action: null },
      { cmd: "/rollback", desc: "回退到上一个用户消息", action: () => rollback() },
      { cmd: "/regenerate", desc: "重新生成上一轮回复", action: () => regenerateResponse() },
      { cmd: "/fork", desc: "从当前位置分叉新对话", action: () => forkCurrentSession() },
      { cmd: "/export", desc: "导出当前对话", action: () => exportCurrentSession() },
      { cmd: "/import", desc: "导入对话文件", action: () => document.getElementById("import-file").click() },
      { cmd: "/search", desc: "搜索对话（后接关键词）", action: null },
      { cmd: "/task", desc: "显示当前任务列表", action: () => sendMessage("列出当前任务") },
      { cmd: "/time", desc: "获取当前时间", action: () => sendMessage("现在几点了？") },
      { cmd: "/tts", desc: "开启/关闭语音播报", action: () => toggleTTS() },
      { cmd: "/voice", desc: "开始语音输入", action: () => toggleASR() },
      { cmd: "/settings", desc: "打开设置面板", action: () => openSettings() },
      { cmd: "/files", desc: "打开文件查看器", action: () => toggleFileViewer(true) },
      { cmd: "/terminal", desc: "打开持久终端面板", action: () => toggleTerminal(true) },
    ];

    let slashSelectedIdx = 0;

    function closeSlashMenu() {
      slashMenu.classList.remove("visible");
      inputEl.setAttribute("aria-expanded", "false");
      inputEl.removeAttribute("aria-activedescendant");
    }

    function showSlashMenu(query) {
      const filtered = slashCommands.filter(c => c.cmd.startsWith(query));
      if (filtered.length === 0) { closeSlashMenu(); return; }
      slashSelectedIdx = 0;
      slashMenu.innerHTML = filtered.map((c, i) =>
        `<button type="button" id="slash-option-${i}" role="option" aria-selected="${i === 0}" class="slash-item ${i === 0 ? "selected" : ""}" data-cmd="${c.cmd}" data-idx="${i}"><span class="cmd">${c.cmd}</span><span class="desc">${c.desc}</span></button>`
      ).join("");
      slashMenu.classList.add("visible");
      inputEl.setAttribute("aria-expanded", "true");
      inputEl.setAttribute("aria-activedescendant", "slash-option-0");
      slashMenu.querySelectorAll(".slash-item").forEach(item => {
        item.addEventListener("click", () => { inputEl.value = item.dataset.cmd + " "; closeSlashMenu(); inputEl.focus(); });
      });
    }

    function handleSlashCommand(text) {
      const parts = text.trim().split(/\\s+/);
      const cmd = parts[0]; const arg = parts.slice(1).join(" ");
      const match = slashCommands.find(c => c.cmd === cmd);
      if (match && match.action) { match.action(); return true; }
      if (cmd === "/pin" && arg) { addPin(arg); return true; }
      if (cmd === "/unpin" && arg) { removePin(parseInt(arg)); return true; }
      if (cmd === "/persona" && arg) { personaSelect.value = arg; switchPersona(); return true; }
      if (cmd === "/search" && arg) { document.getElementById("search-input").value = arg; doSearch(arg); return true; }
      return false;
    }

    // ========== 搜索 ==========
    let searchTimer = null;
    document.getElementById("search-input").addEventListener("input", (e) => {
      clearTimeout(searchTimer);
      const q = e.target.value.trim();
      if (!q) {
        document.getElementById("session-list").hidden = false;
        document.getElementById("search-results").hidden = true;
        return;
      }
      searchTimer = setTimeout(() => doSearch(q), 300);
    });

    async function doSearch(query) {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
        const data = await res.json();
        const resultsEl = document.getElementById("search-results");
        const sessionList = document.getElementById("session-list");
        sessionList.hidden = true;
        resultsEl.hidden = false;
        resultsEl.innerHTML = "";

        if (!data.results || data.results.length === 0) {
          resultsEl.innerHTML = '<div class="empty-sessions">未找到匹配的对话</div>';
          return;
        }

        // 按会话分组
        const grouped = {};
        for (const r of data.results) {
          if (!grouped[r.session_id]) {
            grouped[r.session_id] = { title: r.session_title, persona: r.session_persona, items: [] };
          }
          grouped[r.session_id].items.push(r);
        }

        for (const [sid, group] of Object.entries(grouped)) {
          for (const item of group.items.slice(0, 2)) {
            const el = document.createElement("button");
            el.type = "button";
            el.className = "search-result-item";
            const snippet = item.content.slice(0, 80).replace(/\\n/g, " ");
            el.innerHTML = `<div class="sr-title">${escapeHtml(group.title)}</div><div class="sr-snippet">${escapeHtml(snippet)}...</div>`;
            el.addEventListener("click", () => {
              document.getElementById("search-input").value = "";
              resultsEl.hidden = true;
              sessionList.hidden = false;
              selectSession(sid);
            });
            resultsEl.appendChild(el);
          }
        }
      } catch (err) { console.error("搜索失败:", err); }
    }

    // ========== Fork ==========
    async function forkCurrentSession(messageId) {
      if (!currentSessionId) { addSystemMessage("⚠️ 请先选择一个对话"); return; }
      try {
        const res = await fetch(`/api/sessions/${currentSessionId}/fork`, {
          method: "POST", headers: sessionHeaders(currentSessionId, true),
          body: JSON.stringify({ messageId: messageId || null }),
        });
        const data = await res.json();
        if (data.session) {
          addSystemMessage("🔱 已从当前对话分叉出新对话: " + data.session.title);
          await loadSessions();
          await selectSession(data.session.id);
        } else if (data.error) {
          addSystemMessage("⚠️ Fork 失败: " + data.error);
        }
      } catch (err) { addSystemMessage("⚠️ Fork 错误: " + err.message); }
    }

    // ========== 导出 ==========
    async function exportCurrentSession() {
      if (!currentSessionId) { addSystemMessage("⚠️ 请先选择一个对话"); return; }
      try {
        const res = await fetch(`/api/sessions/${currentSessionId}/export`, { headers: sessionHeaders(currentSessionId) });
        const data = await res.json();
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url; a.download = `${data.session.title || "对话"}.json`;
        a.click(); URL.revokeObjectURL(url);
        addSystemMessage("📥 已导出: " + (data.session.title || "对话"));
      } catch (err) { addSystemMessage("⚠️ 导出失败: " + err.message); }
    }

    // ========== 导入 ==========
    async function importSession(event) {
      const file = event.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        const res = await fetch("/api/sessions/import", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        });
        const result = await res.json();
        if (result.session) {
          addSystemMessage("📤 已导入: " + result.session.title);
          await loadSessions();
          await selectSession(result.session.id);
        } else if (result.error) {
          addSystemMessage("⚠️ 导入失败: " + result.error);
        }
      } catch (err) { addSystemMessage("⚠️ 导入错误: " + err.message); }
      event.target.value = "";
    }

    async function addPin(content) {
      if (!currentSessionId) await newChat();
      await fetch(`/api/sessions/${currentSessionId}/pins`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content }) });
      loadPins(); addSystemMessage("📌 已固定指令: " + content);
    }
    async function removePin(index) {
      const pins = pinArea.querySelectorAll(".pin-item"); if (index < 1 || index > pins.length) return;
      const pinId = pins[index - 1].dataset.pinId;
      await fetch(`/api/sessions/${currentSessionId}/pins/${pinId}`, { method: "DELETE" });
      loadPins(); addSystemMessage("📌 已移除指令 #" + index);
    }
    async function loadPins() {
      if (!currentSessionId) { pinArea.classList.remove("visible"); return; }
      try {
        const res = await fetch(`/api/sessions/${currentSessionId}/pins`); const data = await res.json();
        if (data.pins && data.pins.length > 0) {
          pinArea.classList.add("visible");
          pinArea.innerHTML = data.pins.map((p, i) => `<div class="pin-item" data-pin-id="${escapeHtml(p.id)}"><span class="pin-icon">${iconMarkup("pin")}</span><span>${escapeHtml(p.content)}</span><button class="pin-del" data-action="remove-pin" data-pin-index="${i + 1}" aria-label="移除固定指令">${iconMarkup("close")}</button></div>`).join("");
        } else pinArea.classList.remove("visible");
      } catch {}
    }

    async function rollback() {
      if (!currentSessionId) return;
      const res = await fetch(`/api/sessions/${currentSessionId}/rollback`, { method: "POST" }); const data = await res.json();
      if (!res.ok) { addSystemMessage(data.error || "回退失败，原对话已保留。"); return; }
      addSystemMessage("⏪ 已回退 " + data.deletedMessages + " 条消息"); await selectSession(currentSessionId);
    }

    async function regenerateResponse() {
      if (!currentSessionId) return;
      if (isSessionRunning(currentSessionId)) { addSystemMessage("⚠️ 当前会话正在运行，稍后再试"); return; }
      // The rollback deletes the old answer, so check first that a new one can be produced.
      const sessionId = currentSessionId;
      await updateStatus();
      if (currentSessionId !== sessionId || isSessionRunning(sessionId)) return;
      if (modelConfigured !== true) { await openModelSettings("连接模型后才能重新生成，原来的回答还在。"); return; }
      const res = await fetch(`/api/sessions/${currentSessionId}/rollback`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { addSystemMessage("⚠️ " + (data.error || "回退失败")); return; }
      const mres = await fetch(`/api/sessions/${currentSessionId}/messages`, { headers: sessionHeaders(currentSessionId) });
      const mdata = await mres.json().catch(() => ({}));
      const lastUser = [...(mdata.messages || [])].reverse().find(m => m.role === "user");
      await selectSession(currentSessionId);
      if (!lastUser) { addSystemMessage("⚠️ 没有可重新生成的用户消息"); return; }
      sendMessage(lastUser.content);
    }

    // ========== Unified Workbench (DS-03) ==========
    let workbenchSaveQueue = Promise.resolve();

    function workbenchId(prefix) { return `${prefix}-${crypto.randomUUID()}`; }
    function workbenchFallbackTab() {
      const session = knownSessions.find(candidate => candidate.id === currentSessionId) || knownSessions[0];
      if (!session) throw new Error("工作台需要一个真实 Session");
      return { id: workbenchId("tab"), kind: "session", title: session.title, sessionId: session.id };
    }
    function createDefaultWorkbenchLayout() {
      const tab = workbenchFallbackTab();
      return { schemaVersion: 1, focusedPaneId: "pane-main", root: { type: "pane", id: "pane-main", tabs: [tab], activeTabId: tab.id } };
    }
    function workbenchPanes(node = workbenchLayout?.root, output = []) {
      if (!node) return output;
      if (node.type === "pane") output.push(node);
      else { workbenchPanes(node.first, output); workbenchPanes(node.second, output); }
      return output;
    }
    function findWorkbenchPane(paneId) { return workbenchPanes().find(pane => pane.id === paneId) || null; }
    function findWorkbenchTab(tabId) {
      for (const pane of workbenchPanes()) {
        const index = pane.tabs.findIndex(tab => tab.id === tabId);
        if (index >= 0) return { pane, tab: pane.tabs[index], index };
      }
      return null;
    }
    function focusedWorkbenchPane() { return findWorkbenchPane(workbenchLayout?.focusedPaneId) || workbenchPanes()[0] || null; }
    function workbenchResourceMatches(left, right) {
      if (left.kind !== right.kind) return false;
      if (left.kind === "session") return left.sessionId === right.sessionId;
      if (left.kind === "terminal") return left.sessionId === right.sessionId && left.terminalId === right.terminalId;
      if (left.kind === "file") return left.sessionId === right.sessionId && left.rootId === right.rootId && left.path === right.path;
      if (left.kind === "browser") return left.url === right.url;
      return left.module === right.module;
    }
    function activeWorkbenchTab(pane = focusedWorkbenchPane()) {
      return pane?.tabs.find(tab => tab.id === pane.activeTabId) || null;
    }
    function workbenchTabIcon(tab) {
      if (tab.kind === "session") return isSessionRunning(tab.sessionId) ? "loader" : "chat";
      return { terminal: "terminal", file: "file", browser: "globe", prism: "sliders" }[tab.kind] || "file";
    }
    function workbenchPlaceholder(tab, reason) {
      const host = document.createElement("div");
      host.className = "workbench-placeholder";
      const icon = document.createElement("div");
      icon.appendChild(createUiIcon(workbenchTabIcon(tab)));
      const title = document.createElement("strong");
      title.textContent = workbenchTabTitle(tab);
      if (tab.kind === "session") title.dataset.placeholderSessionId = tab.sessionId;
      const detail = document.createElement("div");
      detail.textContent = reason;
      host.append(icon, title, detail);
      return host;
    }
    function mountWorkbenchView(tab, paneId, livePaneByKind) {
      const viewByKind = {
        session: document.getElementById("chat-view"),
        terminal: document.getElementById("terminal-panel"),
        file: document.getElementById("file-viewer"),
      };
      const view = viewByKind[tab.kind];
      if (!view) return workbenchPlaceholder(tab, `${tab.kind === "browser" ? "Browser" : "Prism"} 后端将在对应任务卡接入；布局已保留。`);
      if (livePaneByKind.get(tab.kind) !== paneId) return workbenchPlaceholder(tab, "该视图实例已在另一 Pane 显示；聚焦此标签后会移动到这里。");
      view.classList.add("workbench-mounted", "visible");
      return view;
    }
    function renderWorkbenchNode(node, livePaneByKind) {
      if (node.type === "split") {
        const split = document.createElement("div");
        split.className = `workbench-split ${node.direction} ratio-${Math.max(1, Math.min(9, Math.round(node.ratio * 10)))}`;
        split.dataset.workbenchNodeId = node.id;
        split.append(renderWorkbenchNode(node.first, livePaneByKind), renderWorkbenchNode(node.second, livePaneByKind));
        return split;
      }
      const pane = document.createElement("section");
      pane.className = `workbench-pane ${node.id === workbenchLayout.focusedPaneId ? "focused" : ""} ${node.tabs.length === 1 && workbenchPanes().length === 1 && activeWorkbenchTab(node)?.kind === "session" ? "chat-only" : ""}`;
      pane.dataset.workbenchPaneId = node.id;
      const strip = document.createElement("div");
      strip.className = "workbench-tabs";
      const tablist = document.createElement("div");
      tablist.className = "workbench-tab-list";
      tablist.setAttribute("role", "tablist");
      for (const tab of node.tabs) {
        const active = tab.id === node.activeTabId;
        const button = document.createElement("button");
        button.type = "button";
        button.id = `workbench-tab-${tab.id}`;
        button.className = `workbench-tab ${active ? "active" : ""}`;
        button.dataset.action = "select-workbench-tab";
        button.dataset.tabId = tab.id;
        button.dataset.paneId = node.id;
        if (tab.kind === "session") button.dataset.sessionId = tab.sessionId;
        button.setAttribute("role", "tab");
        button.setAttribute("aria-selected", String(active));
        button.setAttribute("aria-controls", `workbench-panel-${node.id}`);
        button.tabIndex = active ? 0 : -1;
        button.setAttribute("draggable", "true");
        button.addEventListener("keydown", event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const index = node.tabs.findIndex(candidate => candidate.id === tab.id);
          const targetIndex = event.key === "Home" ? 0 : event.key === "End" ? node.tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + node.tabs.length) % node.tabs.length;
          void selectWorkbenchTab(node.tabs[targetIndex].id, node.id).then(() => document.getElementById(`workbench-tab-${node.tabs[targetIndex].id}`)?.focus());
        });
        const icon = document.createElement("span");
        icon.className = "workbench-tab-kind";
        icon.appendChild(createUiIcon(workbenchTabIcon(tab)));
        const title = document.createElement("span");
        title.className = "workbench-tab-title";
        title.textContent = workbenchTabTitle(tab);
        button.append(icon, title);
        tablist.appendChild(button);
      }
      strip.appendChild(tablist);
      const tools = document.createElement("div");
      tools.className = "workbench-pane-tools";
      const closeActive = document.createElement("button");
      closeActive.type = "button";
      closeActive.className = "workbench-pane-tool workbench-tab-close";
      closeActive.dataset.action = "close-workbench-tab";
      closeActive.dataset.tabId = node.activeTabId;
      closeActive.setAttribute("aria-label", `关闭 ${workbenchTabTitle(activeWorkbenchTab(node))}`);
      closeActive.appendChild(createUiIcon("close"));
      tools.appendChild(closeActive);
      for (const [direction, label] of [["horizontal", "左右分屏"], ["vertical", "上下分屏"]]) {
        const split = document.createElement("button");
        split.className = "workbench-pane-tool";
        split.dataset.action = "split-workbench-pane";
        split.dataset.paneId = node.id;
        split.dataset.direction = direction;
        split.title = label;
        split.setAttribute("aria-label", label);
        split.appendChild(createUiIcon(direction === "horizontal" ? "split-h" : "split-v"));
        tools.appendChild(split);
      }
      const restore = document.createElement("button");
      restore.className = "workbench-pane-tool";
      restore.dataset.action = "restore-workbench-tab";
      restore.dataset.paneId = node.id;
      restore.title = "恢复最近关闭的标签";
      restore.setAttribute("aria-label", restore.title);
      restore.appendChild(createUiIcon("undo"));
      restore.disabled = closedWorkbenchTabs.length === 0;
      tools.appendChild(restore);
      strip.appendChild(tools);
      const content = document.createElement("div");
      content.id = `workbench-panel-${node.id}`;
      content.className = "workbench-pane-content";
      content.setAttribute("role", "tabpanel");
      content.setAttribute("aria-labelledby", `workbench-tab-${node.activeTabId}`);
      content.dataset.workbenchDropPane = node.id;
      content.appendChild(mountWorkbenchView(activeWorkbenchTab(node), node.id, livePaneByKind));
      pane.append(strip, content);
      return pane;
    }
    function renderWorkbenchLayout() {
      if (!workbenchLayout) return;
      for (const view of [document.getElementById("chat-view"), document.getElementById("terminal-panel"), document.getElementById("file-viewer")]) {
        view.classList.remove("workbench-mounted", "visible");
        workbenchStagingEl.appendChild(view);
      }
      const panes = workbenchPanes();
      const focused = focusedWorkbenchPane();
      const livePaneByKind = new Map();
      for (const kind of ["session", "terminal", "file"]) {
        const preferred = activeWorkbenchTab(focused)?.kind === kind ? focused : panes.find(pane => activeWorkbenchTab(pane)?.kind === kind);
        if (preferred) livePaneByKind.set(kind, preferred.id);
      }
      const terminalPane = findWorkbenchPane(livePaneByKind.get("terminal"));
      const terminalTab = activeWorkbenchTab(terminalPane);
      const nextTerminalOwner = terminalTab?.kind === "terminal" ? terminalTab.sessionId : null;
      if (nextTerminalOwner !== activeTerminalOwnerSessionId) {
        if (terminalEvents) { terminalEvents.close(); terminalEvents = null; }
        terminalSessions = [];
        activeTerminalId = terminalTab?.kind === "terminal" && terminalTab.terminalId !== "terminal-manager" ? terminalTab.terminalId : null;
      }
      activeTerminalOwnerSessionId = nextTerminalOwner;
      const filePane = findWorkbenchPane(livePaneByKind.get("file"));
      const fileTab = activeWorkbenchTab(filePane);
      const nextFileOwner = fileTab?.kind === "file" ? fileTab.sessionId : null;
      if (nextFileOwner !== activeFileOwnerSessionId) {
        fileDirectoryGeneration += 1;
        filePreviewGeneration += 1;
        if (fileEvents) { fileEvents.close(); fileEvents = null; }
        selectedFilePreview = null;
        fileEditing = false;
        fileEditDirty = false;
        fileEditConflict = false;
        fileRoots = [];
      }
      activeFileOwnerSessionId = nextFileOwner;
      if (fileTab?.kind === "file") { currentFileRoot = fileTab.rootId; currentFilePath = fileTab.path === "." ? "" : fileTab.path; }
      workbenchTreeEl.replaceChildren(renderWorkbenchNode(workbenchLayout.root, livePaneByKind));
      refreshWorkbenchTabStatus();
      const kinds = new Set(panes.map(pane => activeWorkbenchTab(pane)?.kind));
      if (kinds.has("terminal")) Promise.resolve(loadTerminals()).catch(error => addSystemMessage(`⚠️ ${error.message}`));
      if (kinds.has("file")) {
        const directoryGeneration = fileDirectoryGeneration;
        const previewGeneration = filePreviewGeneration;
        Promise.resolve(ensureFileRoots().then(() => {
          if (directoryGeneration !== fileDirectoryGeneration || previewGeneration !== filePreviewGeneration) return;
          return openFileDirectory(currentFilePath, false);
        })).catch(error => showFileRootError(error));
      }
    }
    /* The saved layout keeps the title from when the tab was opened; the session list has the current one. */
    function workbenchTabTitle(tab) {
      return (tab.kind === "session" && knownSessions.find(session => session.id === tab.sessionId)?.title) || tab.title;
    }
    function refreshWorkbenchTabStatus() {
      document.querySelectorAll("[data-placeholder-session-id]").forEach(title => {
        const session = knownSessions.find(candidate => candidate.id === title.dataset.placeholderSessionId);
        if (session) title.textContent = session.title;
      });
      document.querySelectorAll(".workbench-tab[data-session-id]").forEach(button => {
        const sessionState = desktopSessionState(button.dataset.sessionId);
        const running = isSessionRunning(button.dataset.sessionId);
        const session = knownSessions.find(candidate => candidate.id === button.dataset.sessionId);
        if (session) {
          button.querySelector(".workbench-tab-title").textContent = session.title;
          if (button.getAttribute("aria-selected") === "true") button.closest(".workbench-tabs")?.querySelector(".workbench-tab-close")?.setAttribute("aria-label", `关闭 ${session.title}`);
        }
        button.classList.toggle("running", running);
        button.classList.toggle("unread", sessionState.unread > 0);
        button.title = sessionState.unread > 0 ? `${sessionState.unread} 条未读` : "";
        const icon = button.querySelector(".workbench-tab-kind");
        if (icon) {
          icon.replaceChildren(createUiIcon(running ? "loader" : sessionState.status === "error" ? "alert" : "chat"));
          if (sessionState.unread > 0) {
            const badge = document.createElement("span"); badge.className = "workbench-unread-count";
            badge.textContent = String(sessionState.unread); icon.appendChild(badge);
          }
        }
      });
    }
    async function loadWorkbenchLayout() {
      const response = await fetch("/api/workbench/layout");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "工作台布局加载失败");
      workbenchRevision = data.revision;
      if (!data.layout && knownSessions.length === 0) {
        const created = await fetch("/api/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        if (!created.ok) throw new Error("工作台初始 Session 创建失败");
        await loadSessions();
      }
      workbenchLayout = data.layout || createDefaultWorkbenchLayout();
      renderWorkbenchLayout();
      if (!data.layout) await persistWorkbenchLayout();
    }
    function persistWorkbenchLayout() {
      const snapshot = JSON.parse(JSON.stringify(workbenchLayout));
      workbenchSaveQueue = workbenchSaveQueue.catch(() => undefined).then(async () => {
        const response = await fetch("/api/workbench/layout", {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ revision: workbenchRevision, layout: snapshot }),
        });
        const data = await response.json();
        if (!response.ok) {
          if (response.status === 409) await loadWorkbenchLayout();
          throw new Error(data.error || "工作台布局保存失败");
        }
        workbenchRevision = data.revision;
        workbenchLayout = data.layout;
      });
      return workbenchSaveQueue;
    }
    function performWorkbenchOperation(operation) {
      workbenchSaveQueue = workbenchSaveQueue.catch(() => undefined).then(async () => {
        const response = await fetch("/api/workbench/layout/operations", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ revision: workbenchRevision, operation }),
        });
        const data = await response.json();
        if (!response.ok) {
          if (response.status === 409) await loadWorkbenchLayout();
          throw new Error(data.error || "工作台操作失败");
        }
        workbenchRevision = data.revision;
        workbenchLayout = data.layout;
        renderWorkbenchLayout();
        return data.layout;
      });
      return workbenchSaveQueue;
    }
    async function ensureWorkbenchTab(tab, paneId = workbenchLayout?.focusedPaneId) {
      const targetPane = findWorkbenchPane(paneId) || focusedWorkbenchPane();
      if (activeWorkbenchTab(targetPane)?.kind === "file" && tab.kind !== "file" && blockDirtyFileNavigation()) return;
      const existing = workbenchPanes().flatMap(pane => pane.tabs.map(candidate => ({ pane, candidate })))
        .find(entry => workbenchResourceMatches(entry.candidate, tab));
      if (existing) {
        await performWorkbenchOperation({ type: "activate", paneId: existing.pane.id, tabId: existing.candidate.id });
        return;
      }
      const pane = findWorkbenchPane(paneId) || focusedWorkbenchPane();
      await performWorkbenchOperation({ type: "restore", paneId: pane.id, tab, index: pane.tabs.length });
    }
    async function selectWorkbenchTab(tabId, paneId) {
      const pane = findWorkbenchPane(paneId);
      const located = findWorkbenchTab(tabId);
      if (!pane || !located || located.pane !== pane) return;
      const current = activeWorkbenchTab(pane);
      if (current?.kind === "file" && current.id !== tabId && blockDirtyFileNavigation()) return;
      await performWorkbenchOperation({ type: "activate", paneId, tabId });
      if (located.tab.kind === "session") await selectSession(located.tab.sessionId, true);
    }
    let outputPreviewReturn = null;
    async function closeWorkbenchTab(tabId) {
      const located = findWorkbenchTab(tabId);
      if (!located) return;
      if (located.tab.kind === "file" && blockDirtyFileNavigation()) return;
      const origin = outputPreviewReturn;
      const returnFromOutput = origin?.fileTabId === tabId && activeWorkbenchTab()?.id === tabId
        && origin.path === selectedAbsoluteFilePath && origin.generation === sessionSelectionGeneration;
      const closeButton = returnFromOutput && document.activeElement instanceof HTMLButtonElement
        && document.activeElement.matches('[data-action="close-file-viewer"], [data-action="close-workbench-tab"]')
        ? document.activeElement : null;
      if (closeButton) closeButton.disabled = true;
      const closing = performWorkbenchOperation({ type: "close", tabId, fallback: workbenchFallbackTab() });
      try { await closing; } finally { if (closeButton) closeButton.disabled = false; }
      closedWorkbenchTabs.push({ tab: { ...located.tab }, paneId: located.pane.id, index: located.index });
      if (closedWorkbenchTabs.length > 20) closedWorkbenchTabs.shift();
      renderWorkbenchLayout();
      if (origin?.fileTabId === tabId && outputPreviewReturn === origin) outputPreviewReturn = null;
      if (returnFromOutput && workbenchSaveQueue === closing && activeWorkbenchTab()?.id === origin.chatTabId
        && currentSessionId === origin.sessionId && sessionSelectionGeneration === origin.generation
        && document.activeElement === document.body && !dialogStack.length && !inputEl.disabled
        && isRestorableFocusTarget(inputEl)) inputEl.focus({ preventScroll: true });
    }
    async function removeSessionWorkbenchTabs(sessionId) {
      if (!workbenchLayout || !workbenchPanes().some(pane => pane.tabs.some(tab => tab.kind === "session" && tab.sessionId === sessionId))) return;
      await performWorkbenchOperation({ type: "remove-session", sessionId, fallback: workbenchFallbackTab() });
    }
    async function restoreWorkbenchTab(paneId) {
      const closed = closedWorkbenchTabs.at(-1);
      const pane = findWorkbenchPane(paneId);
      if (!closed || !pane || findWorkbenchTab(closed.tab.id)) return;
      await performWorkbenchOperation({ type: "restore", paneId, tab: closed.tab, index: Math.min(closed.index, pane.tabs.length) });
      closedWorkbenchTabs.pop();
      renderWorkbenchLayout();
    }
    async function splitWorkbenchPane(paneId, direction) {
      const pane = findWorkbenchPane(paneId);
      const active = activeWorkbenchTab(pane);
      if (!pane || !active || !["horizontal", "vertical"].includes(direction)) return;
      await performWorkbenchOperation({
        type: "split", paneId, direction, newTab: { ...active, id: workbenchId("tab") },
        splitId: workbenchId("split"), newPaneId: workbenchId("pane"), ratio: 0.5,
      });
    }
    function parseWorkbenchDrop(data) {
      if (typeof data !== "string" || new TextEncoder().encode(data).byteLength > 1024) throw new Error("无效的工作台拖放数据");
      const value = JSON.parse(data);
      const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
      if (!value || typeof value !== "object" || Array.isArray(value)
        || Object.keys(value).sort().join(",") !== "schemaVersion,sourcePaneId,tabId"
        || value.schemaVersion !== 1 || !idPattern.test(value.tabId) || !idPattern.test(value.sourcePaneId)) throw new Error("无效的工作台拖放数据");
      return value;
    }
    async function moveWorkbenchTabFromDrop(payload, targetPaneId, targetIndex) {
      const located = findWorkbenchTab(payload.tabId);
      const target = findWorkbenchPane(targetPaneId);
      if (!located || located.pane.id !== payload.sourcePaneId || !target) throw new Error("工作台拖放目标已失效");
      await performWorkbenchOperation({ type: "move", tabId: payload.tabId, targetPaneId, targetIndex });
    }

    // ========== Persistent Terminal ==========
    let terminalSessions = [];
    let activeTerminalId = null;
    let activeTerminalOwnerSessionId = null;
    let terminalEvents = null;
    let terminalViewGeneration = 0;
    const terminalInputQueues = new Map();
    let terminalResizeTimer = null;
    let xtermTerminal = null;
    let xtermFitAddon = null;
    let xtermResizeObserver = null;

    function ensureXtermTerminal() {
      if (xtermTerminal) return xtermTerminal;
      if (typeof window.Terminal !== "function" || typeof window.FitAddon?.FitAddon !== "function") {
        throw new Error("xterm 离线运行时不可用");
      }
      const screen = document.getElementById("terminal-screen");
      screen.replaceChildren();
      xtermTerminal = new window.Terminal({
        cursorBlink: true,
        convertEol: false,
        scrollback: 10000,
        fontFamily: '"Cascadia Mono","Cascadia Code",Consolas,monospace',
        fontSize: 13,
        allowProposedApi: false,
        theme: {
          background: "#090b10", foreground: "#d6d9e0", cursor: "#8b7cf6",
          black: "#090b10", red: "#f7768e", green: "#9ece6a", yellow: "#e0af68",
          blue: "#7aa2f7", magenta: "#bb9af7", cyan: "#7dcfff", white: "#c0caf5",
          brightBlack: "#565f89", brightRed: "#f7768e", brightGreen: "#9ece6a", brightYellow: "#e0af68",
          brightBlue: "#7aa2f7", brightMagenta: "#bb9af7", brightCyan: "#7dcfff", brightWhite: "#ffffff",
        },
      });
      xtermFitAddon = new window.FitAddon.FitAddon();
      xtermTerminal.loadAddon(xtermFitAddon);
      xtermTerminal.open(screen);
      xtermTerminal.onData(data => sendTerminalInput(data));
      xtermTerminal.onResize(({ cols, rows }) => scheduleTerminalResize(cols, rows));
      xtermResizeObserver = new ResizeObserver(() => fitActiveTerminal());
      xtermResizeObserver.observe(screen);
      return xtermTerminal;
    }

    function fitActiveTerminal() {
      if (!xtermTerminal || !xtermFitAddon || !document.getElementById("terminal-panel").classList.contains("workbench-mounted")) return;
      requestAnimationFrame(() => {
        try { xtermFitAddon.fit(); }
        catch { /* transient zero-sized pane */ }
      });
    }

    function scheduleTerminalResize(cols, rows) {
      if (!activeTerminalId || currentSessionId !== activeTerminalOwnerSessionId || typeof window.electronAPI?.terminalResize !== "function") return;
      if (terminalSessions.find(terminal => terminal.id === activeTerminalId)?.readOnly) return;
      if (terminalResizeTimer) clearTimeout(terminalResizeTimer);
      const terminalId = activeTerminalId;
      const ownerSessionId = activeTerminalOwnerSessionId;
      terminalResizeTimer = setTimeout(() => {
        terminalResizeTimer = null;
        if (terminalId !== activeTerminalId || ownerSessionId !== activeTerminalOwnerSessionId || terminalSessions.find(terminal => terminal.id === terminalId)?.readOnly) return;
        Promise.resolve(window.electronAPI.terminalResize({ id: terminalId, cols, rows }))
          .then(data => updateTerminalInfo(data?.terminal))
          .catch(() => undefined);
      }, 60);
    }

    function requireCurrentTerminalOwner() {
      if (!activeTerminalOwnerSessionId || currentSessionId !== activeTerminalOwnerSessionId) {
        throw new Error("终端所属 Session 当前未激活；请先选择对应会话标签");
      }
    }

    async function toggleTerminal(forceOpen) {
      const active = activeWorkbenchTab();
      if (forceOpen === false || (forceOpen !== true && active?.kind === "terminal")) {
        const terminal = active?.kind === "terminal" ? active : workbenchPanes().map(activeWorkbenchTab).find(tab => tab?.kind === "terminal");
        if (terminal) await closeWorkbenchTab(terminal.id);
        return;
      }
      if (!currentSessionId) throw new Error("终端标签需要已选择的 Session");
      activeTerminalOwnerSessionId = currentSessionId;
      await loadTerminals();
      const terminal = terminalSessions.find(candidate => candidate.id === activeTerminalId);
      await ensureWorkbenchTab({
        id: workbenchId("tab"), kind: "terminal", title: terminal?.name || "终端",
        sessionId: currentSessionId, terminalId: terminal?.id || "terminal-manager",
      });
      ensureXtermTerminal().focus();
      fitActiveTerminal();
    }

    async function loadTerminals() {
      try {
        const res = await fetch("/api/terminals", { headers: sessionHeaders(activeTerminalOwnerSessionId) });
        const data = await res.json();
        terminalSessions = data.terminals || [];
        renderTerminalTabs();
        if (activeTerminalId && !terminalSessions.some(t => t.id === activeTerminalId)) activeTerminalId = null;
        if (!activeTerminalId && terminalSessions.length > 0) await selectTerminal(terminalSessions[0].id);
        else updateTerminalInputState();
      } catch (err) { addSystemMessage("⚠️ 终端列表加载失败: " + err.message); }
    }

    function renderTerminalTabs() {
      const tabs = document.getElementById("terminal-tabs");
      tabs.replaceChildren();
      for (const terminal of terminalSessions) {
        const active = terminal.id === activeTerminalId;
        const tab = document.createElement("button");
        tab.type = "button";
        tab.id = `terminal-tab-${terminal.id}`;
        tab.className = `terminal-tab ${active ? "active" : ""}`;
        tab.dataset.action = "select-terminal";
        tab.dataset.terminalId = terminal.id;
        tab.setAttribute("role", "tab");
        tab.setAttribute("aria-selected", String(active));
        tab.setAttribute("aria-controls", "terminal-output-panel");
        if (active) document.getElementById("terminal-output-panel").setAttribute("aria-labelledby", tab.id);
        tab.tabIndex = active ? 0 : -1;
        tab.addEventListener("keydown", event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const index = terminalSessions.findIndex(candidate => candidate.id === terminal.id);
          const targetIndex = event.key === "Home" ? 0 : event.key === "End" ? terminalSessions.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + terminalSessions.length) % terminalSessions.length;
          void selectTerminal(terminalSessions[targetIndex].id).then(() => document.getElementById(`terminal-tab-${terminalSessions[targetIndex].id}`)?.focus());
        });
        const dot = document.createElement("span");
        dot.className = `term-dot ${terminal.status === "running" ? "" : "stopped"}`;
        const name = document.createElement("span");
        name.textContent = terminal.readOnly ? `助手 · ${terminal.name}` : terminal.name;
        tab.title = terminal.readOnly ? "助手正在使用此终端；可查看输出，用停止任务结束运行" : terminal.cwd;
        tab.append(dot, name);
        tabs.appendChild(tab);
      }
      if (terminalSessions.length === 0) {
        document.getElementById("terminal-output-panel").removeAttribute("aria-labelledby");
        const empty = document.createElement("span");
        empty.className = "terminal-empty-label";
        empty.textContent = "无终端";
        tabs.appendChild(empty);
        if (xtermTerminal) {
          xtermTerminal.reset();
          xtermTerminal.write("\x1b[2m点击 ＋ 创建持久终端\x1b[0m");
          xtermTerminal.options.disableStdin = true;
        }
      }
    }

    async function createTerminal() {
      try {
        requireCurrentTerminalOwner();
        const shell = document.getElementById("terminal-shell-select").value;
        if (typeof window.electronAPI?.terminalStart !== "function") throw new Error("manual terminal unavailable");
        const data = await window.electronAPI.terminalStart({ shell });
        terminalSessions.unshift(data.terminal);
        await selectTerminal(data.terminal.id);
      } catch (err) { addSystemMessage("⚠️ " + err.message); }
    }

    async function selectTerminal(id) {
      activeTerminalId = id;
      const generation = ++terminalViewGeneration;
      if (terminalEvents) { terminalEvents.close(); terminalEvents = null; }
      renderTerminalTabs();
      const terminal = ensureXtermTerminal();
      terminal.reset();

      const eventSessionId = activeTerminalOwnerSessionId;
      terminalEvents = new EventSource(`/api/terminals/${encodeURIComponent(id)}/events?sessionId=${encodeURIComponent(eventSessionId || "")}`);
      terminalEvents.onmessage = (event) => {
        if (generation !== terminalViewGeneration || activeTerminalId !== id) return;
        const data = JSON.parse(event.data);
        if (data.type === "snapshot") {
          terminal.reset();
          terminal.write(data.data || "");
          updateTerminalInfo(data.info);
          fitActiveTerminal();
        } else if (data.type === "output") {
          appendTerminalOutput(data.data || "");
        } else if (data.type === "resize") {
          const info = terminalSessions.find(candidate => candidate.id === id);
          if (info) { info.cols = data.cols; info.rows = data.rows; }
        } else if (data.type === "status") {
          const info = terminalSessions.find(candidate => candidate.id === id);
          if (info) { info.status = data.status; info.exitCode = data.exitCode; info.completionReason = data.completionReason; }
          renderTerminalTabs(); updateTerminalInputState();
          appendTerminalOutput(`\r\n\x1b[2m[进程状态: ${data.status}${data.exitCode === null ? "" : `, exit ${data.exitCode}`}${data.completionReason ? `, ${data.completionReason}` : ""} ]\x1b[0m\r\n`);
        }
      };
      terminalEvents.onerror = () => {
        if (generation === terminalViewGeneration && terminalEvents && activeTerminalId === id) updateTerminalInputState();
      };
      updateTerminalInputState();
      terminal.focus();
      fitActiveTerminal();
    }

    function updateTerminalInfo(info) {
      if (!info) return;
      const index = terminalSessions.findIndex(t => t.id === info.id);
      if (index >= 0) terminalSessions[index] = info;
      else terminalSessions.unshift(info);
      renderTerminalTabs(); updateTerminalInputState();
    }

    function appendTerminalOutput(text) {
      if (!text) return;
      ensureXtermTerminal().write(text);
    }

    function updateTerminalInputState() {
      const terminal = terminalSessions.find(candidate => candidate.id === activeTerminalId);
      for (const action of ["clear-terminal", "kill-terminal", "close-terminal"]) {
        const button = document.querySelector(`[data-action="${action}"]`);
        if (button) { button.disabled = Boolean(terminal?.readOnly); button.title = terminal?.readOnly ? "助手终端只读，请使用停止任务" : { "clear-terminal": "清屏", "kill-terminal": "终止进程树", "close-terminal": "关闭终端" }[action]; }
      }
      if (!xtermTerminal) return;
      xtermTerminal.options.disableStdin = !terminal || terminal.readOnly || terminal.status !== "running" || currentSessionId !== activeTerminalOwnerSessionId;
    }

    function sendTerminalInput(data) {
      const terminalId = activeTerminalId;
      const ownerSessionId = activeTerminalOwnerSessionId;
      if (!terminalId || !data || currentSessionId !== ownerSessionId || xtermTerminal?.options.disableStdin) return;
      const previous = terminalInputQueues.get(terminalId) || Promise.resolve();
      const pending = previous.catch(() => undefined).then(async () => {
        if (typeof window.electronAPI?.terminalInput !== "function") throw new Error("manual terminal unavailable");
        await window.electronAPI.terminalInput({ id: terminalId, input: data, appendNewline: false });
      }).catch(error => {
        if (terminalId === activeTerminalId) appendTerminalOutput(`\r\n\x1b[31m[发送失败] ${error.message}\x1b[0m\r\n`);
      });
      terminalInputQueues.set(terminalId, pending);
      void pending.finally(() => {
        if (terminalInputQueues.get(terminalId) === pending) terminalInputQueues.delete(terminalId);
      });
    }

    async function clearActiveTerminal() {
      if (!activeTerminalId) return;
      requireCurrentTerminalOwner();
      if (typeof window.electronAPI?.terminalClear !== "function") throw new Error("manual terminal unavailable");
      await window.electronAPI.terminalClear({ id:activeTerminalId });
      xtermTerminal?.clear();
      xtermTerminal?.write("\x1b[2J\x1b[H");
    }

    async function killActiveTerminal() {
      if (!activeTerminalId) return;
      requireCurrentTerminalOwner();
      if (typeof window.electronAPI?.terminalKill !== "function") throw new Error("manual terminal unavailable");
      try {
        const data = await window.electronAPI.terminalKill({ id:activeTerminalId });
        updateTerminalInfo(data.terminal);
      } catch (err) { appendTerminalOutput(`\n[终止失败] ${err.message}\n`); }
    }

    async function closeActiveTerminal() {
      if (!activeTerminalId) return;
      requireCurrentTerminalOwner();
      const closingId = activeTerminalId;
      if (typeof window.electronAPI?.terminalClose !== "function") throw new Error("manual terminal unavailable");
      if (terminalEvents) { terminalEvents.close(); terminalEvents = null; }
      try { await window.electronAPI.terminalClose({ id:closingId }); }
      catch { return; }
      terminalSessions = terminalSessions.filter(t => t.id !== closingId);
      activeTerminalId = null;
      renderTerminalTabs();
      if (terminalSessions.length > 0) await selectTerminal(terminalSessions[0].id);
      else updateTerminalInputState();
    }

    // ========== File Viewer ==========
    let fileRoots = [];
    const fileRootRequests = new Map();
    let activeFileOwnerSessionId = null;
    let currentFileRoot = "workspace";
    let currentFilePath = "";
    let fileEntries = [];
    let fileOffset = 0;
    let fileHasMore = false;
    let selectedFilePath = "";
    let selectedAbsoluteFilePath = "";
    let selectedFileRoot = "workspace";
    let filePreviewOffset = 1;
    const filePageSize = 200;
    const previewPageSize = 500;
    let fileDirectoryGeneration = 0;
    let filePreviewGeneration = 0;
    let fileEvents = null;
    let selectedFilePreview = null;
    let fileDisplayMode = "preview";
    let fileEditing = false;
    let fileEditDirty = false;
    let fileEditConflict = false;
    let fileSaving = false;
    let fileSaveToken = null;

    async function toggleFileViewer(forceOpen) {
      const active = activeWorkbenchTab();
      if (forceOpen === false || (forceOpen !== true && active?.kind === "file")) {
        const file = active?.kind === "file" ? active : workbenchPanes().map(activeWorkbenchTab).find(tab => tab?.kind === "file");
        if (file) await closeWorkbenchTab(file.id);
        return;
      }
      try {
        if (!currentSessionId) throw new Error("文件标签需要已选择的 Session");
        if (activeFileOwnerSessionId !== currentSessionId) fileRoots = [];
        activeFileOwnerSessionId = currentSessionId;
        await ensureFileRoots();
        await ensureWorkbenchTab({
          id: workbenchId("tab"), kind: "file", title: "文件", sessionId: currentSessionId,
          rootId: currentFileRoot, path: currentFilePath || ".",
        });
      } catch (err) { showFileRootError(err); }
    }

    async function ensureFileRoots(force = false) {
      if (fileRoots.length > 0 && !force) {
        selectAvailableFileRoot();
        return fileRoots;
      }
      const owner = activeFileOwnerSessionId || currentSessionId;
      if (!force && fileRootRequests.has(owner)) return fileRootRequests.get(owner);
      const request = loadFileRoots(owner);
      fileRootRequests.set(owner, request);
      try { return await request; }
      finally { if (fileRootRequests.get(owner) === request) fileRootRequests.delete(owner); }
    }

    async function loadFileRoots(owner) {
      const res = await fetch("/api/files/roots", { headers: sessionHeaders(owner) });
      const data = await res.json();
      if (!res.ok) {
        const error = new Error(data.error || "根目录加载失败");
        error.code = data.code;
        throw error;
      }
      fileRoots = data.roots || [];
      const select = document.getElementById("file-root-select");
      select.innerHTML = "";
      for (const root of fileRoots) {
        const option = document.createElement("option");
        option.value = root.id;
        option.textContent = `${root.name}${root.available || root.name.includes("未启用") ? "" : "（不可用，请在设置中重选）"}`;
        option.disabled = !root.available;
        select.appendChild(option);
      }
      selectAvailableFileRoot();
      return fileRoots;
    }

    function selectAvailableFileRoot() {
      if (!fileRoots.some(root => root.id === currentFileRoot && root.available)) {
        currentFileRoot = fileRoots.find(root => root.available)?.id || "workspace";
        currentFilePath = "";
      }
      document.getElementById("file-root-select").value = currentFileRoot;
    }

    function showFileRootError(error) {
      showFileDirectoryError(error.message);
      showFileError(error.message);
      if (error.code === "SESSION_PERSONA_CHANGED" && activeFileOwnerSessionId) {
        const button = document.createElement("button");
        button.className = "msg-action-btn";
        button.dataset.action = "return-file-session";
        button.dataset.sessionId = activeFileOwnerSessionId;
        button.textContent = "打开原对话";
        document.getElementById("file-preview-content").appendChild(button);
      }
    }

    function blockDirtyFileNavigation() {
      if (!fileEditing || !fileEditDirty) return false;
      const meta = document.getElementById("file-preview-meta");
      meta.classList.add("file-conflict");
      meta.textContent = `当前文件有未保存修改；请先保存或从磁盘重载。\n${selectedAbsoluteFilePath || selectedFilePath}`;
      addSystemMessage("⚠️ 当前文件有未保存修改，已阻止导航。");
      return true;
    }

    async function changeFileRoot() {
      if (blockDirtyFileNavigation()) {
        document.getElementById("file-root-select").value = currentFileRoot;
        return;
      }
      currentFileRoot = document.getElementById("file-root-select").value;
      currentFilePath = "";
      selectedFilePath = "";
      document.getElementById("file-search").value = "";
      try { await openFileDirectory("", false); }
      catch (err) { showFileDirectoryError(err.message); }
    }

    async function refreshFileDirectory() {
      try {
        await ensureFileRoots(true);
        document.getElementById("file-root-select").value = currentFileRoot;
        await openFileDirectory(currentFilePath, false);
      } catch (err) { showFileDirectoryError(err.message); }
    }

    async function openFileDirectory(relativePath = "", append = false) {
      if (!append && blockDirtyFileNavigation()) return;
      const generation = ++fileDirectoryGeneration;
      const previewGeneration = filePreviewGeneration;
      const requestedRoot = currentFileRoot;
      const offset = append ? fileOffset : 0;
      const query = new URLSearchParams({ root: requestedRoot, path: relativePath, offset: String(offset), limit: String(filePageSize) });
      const res = await fetch(`/api/files/list?${query}`, { headers: sessionHeaders(activeFileOwnerSessionId) });
      const data = await res.json();
      if (generation !== fileDirectoryGeneration || requestedRoot !== currentFileRoot) return;
      if (!res.ok) throw new Error(data.error || "目录加载失败");
      currentFilePath = data.path || "";
      fileOffset = data.offset + data.entries.length;
      fileHasMore = Boolean(data.hasMore);
      fileEntries = append ? fileEntries.concat(data.entries || []) : (data.entries || []);
      if (!append && previewGeneration === filePreviewGeneration) {
        selectedFilePath = "";
        selectedAbsoluteFilePath = "";
        selectedFileRoot = currentFileRoot;
        clearFilePreview();
      }
      renderFileBreadcrumbs();
      renderFileEntries();
      document.getElementById("file-list-count").textContent = `${fileEntries.length}/${data.total} 项`;
      document.getElementById("file-load-more").hidden = !fileHasMore;
    }

    async function loadMoreFiles() {
      if (!fileHasMore) return;
      try { await openFileDirectory(currentFilePath, true); }
      catch (err) { showFileError(err.message); }
    }

    function renderFileBreadcrumbs() {
      const container = document.getElementById("file-breadcrumbs");
      container.innerHTML = "";
      const root = fileRoots.find(item => item.id === currentFileRoot);
      const parts = currentFilePath ? currentFilePath.split(/[\\/]/).filter(Boolean) : [];
      const addCrumb = (label, target) => {
        const button = document.createElement("button");
        button.className = "file-crumb";
        button.textContent = label;
        button.addEventListener("click", () => openFileDirectory(target, false).catch(err => showFileError(err.message)));
        container.appendChild(button);
      };
      addCrumb(root?.name || currentFileRoot, "");
      let accumulated = "";
      for (const part of parts) {
        const separator = accumulated ? "\\" : "";
        accumulated += separator + part;
        container.appendChild(createUiIcon("chevron"));
        addCrumb(part, accumulated);
      }
    }

    function renderFileEntries() {
      const list = document.getElementById("file-list");
      const filter = document.getElementById("file-search").value.trim().toLocaleLowerCase();
      const visible = fileEntries.filter(entry => !filter || entry.name.toLocaleLowerCase().includes(filter));
      list.innerHTML = "";
      if (visible.length === 0) {
        list.innerHTML = `<div class="file-list-message">${filter ? "当前页没有匹配项" : "目录为空"}</div>`;
        return;
      }
      for (const entry of visible) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = `file-entry ${entry.path === selectedFilePath ? "active" : ""}`;
        if (entry.path === selectedFilePath) row.setAttribute("aria-current", "true");
        row.title = entry.path;
        const icon = createUiIcon(entry.type === "directory" ? "folder" : fileIcon(entry.extension));
        const name = document.createElement("span"); name.className = "file-entry-name"; name.textContent = entry.name;
        const meta = document.createElement("span"); meta.className = "file-entry-meta"; meta.textContent = entry.type === "file" ? formatBytes(entry.size) : "";
        row.append(icon, name, meta);
        row.addEventListener("click", () => {
          if (entry.type === "directory") openFileDirectory(entry.path, false).catch(err => showFileError(err.message));
          else previewFile(entry.path, 1, entry.absolutePath).catch(err => showFileError(err.message));
        });
        list.appendChild(row);
      }
    }

    function fileIcon(ext) {
      if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"].includes(ext)) return "image";
      if ([".xlsx", ".xls", ".csv"].includes(ext)) return "table";
      if ([".mp3", ".m4a", ".wav", ".ogg", ".oga"].includes(ext)) return "audio";
      if ([".mp4", ".m4v", ".webm", ".ogv", ".mov"].includes(ext)) return "video";
      if ([".js", ".ts", ".json", ".html", ".css", ".py"].includes(ext)) return "code";
      return "file";
    }

    function formatBytes(value) {
      if (value === null || value === undefined) return "";
      if (value < 1024) return `${value} B`;
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
      return `${(value / 1024 / 1024).toFixed(1)} MB`;
    }

    function showFileDirectoryError(message) {
      message = filePathErrorMessage(message);
      fileEntries = [];
      document.getElementById("file-list").innerHTML = `<div class="file-list-message">${iconMarkup("alert")} ${escapeHtml(message)}</div>`;
      document.getElementById("file-list-count").textContent = "加载失败";
      document.getElementById("file-load-more").hidden = true;
      clearFilePreview();
    }

    function closeFileEvents() {
      if (fileEvents) { fileEvents.close(); fileEvents = null; }
    }

    function resetFileEditState() {
      selectedFilePreview = null;
      fileDisplayMode = "preview";
      fileEditing = false;
      fileEditDirty = false;
      fileEditConflict = false;
      fileSaving = false;
      fileSaveToken = null;
      document.getElementById("file-preview-meta").classList.remove("file-conflict");
    }

    function updateFilePreviewActions() {
      const data = selectedFilePreview;
      const textKind = data && ["text", "markdown", "html"].includes(data.kind);
      document.getElementById("file-source-mode").hidden = !textKind || fileEditing;
      document.getElementById("file-preview-mode").hidden = !textKind || fileEditing || data.kind === "text";
      document.getElementById("file-edit").hidden = !textKind || !data.editable || fileEditing;
      document.getElementById("file-save").hidden = !fileEditing;
      document.getElementById("file-save").disabled = !fileEditDirty || fileSaving || fileEditConflict;
      document.getElementById("file-reload").hidden = !fileEditing && !fileEditConflict;
    }

    function fileContentUrl(data) {
      const url = new URL(data.contentUrl, location.href);
      url.searchParams.set("sessionId", activeFileOwnerSessionId || "");
      return url.href;
    }

    function renderSelectedFilePreview() {
      const data = selectedFilePreview;
      if (!data) return;
      const content = document.getElementById("file-preview-content");
      content.innerHTML = "";
      if (fileEditing) {
        const editor = document.createElement("textarea");
        editor.className = "file-editor";
        editor.value = data.fullText || "";
        editor.setAttribute("aria-label", `编辑 ${data.name}`);
        editor.addEventListener("input", () => {
          data.fullText = editor.value;
          fileEditDirty = true;
          updateFilePreviewActions();
        });
        content.appendChild(editor);
        editor.focus();
      } else if (data.kind === "image") {
        const image = document.createElement("img"); image.src = fileContentUrl(data); image.alt = data.name; content.appendChild(image);
      } else if (data.kind === "pdf") {
        const frame = document.createElement("iframe"); frame.src = fileContentUrl(data); frame.title = data.name; content.appendChild(frame);
      } else if (data.kind === "audio") {
        const audio = document.createElement("audio"); audio.src = fileContentUrl(data); audio.controls = true; audio.preload = "metadata"; content.appendChild(audio);
      } else if (data.kind === "video") {
        const video = document.createElement("video"); video.src = fileContentUrl(data); video.controls = true; video.preload = "metadata"; content.appendChild(video);
      } else if (data.kind === "html" && fileDisplayMode === "preview") {
        const frame = document.createElement("iframe");
        frame.setAttribute("sandbox", "");
        frame.referrerPolicy = "no-referrer";
        frame.title = data.name;
        frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'">${data.html || ""}`;
        content.appendChild(frame);
      } else if (data.kind === "markdown" && fileDisplayMode === "preview") {
        const article = document.createElement("article"); article.className = "markdown-preview"; article.innerHTML = renderMarkdown(data.text || ""); content.appendChild(article);
      } else if (["text", "markdown", "html", "office"].includes(data.kind)) {
        const pre = document.createElement("pre");
        const code = document.createElement("code"); code.className = `language-${data.language || "plaintext"}`; code.textContent = data.text || "";
        pre.appendChild(code); content.appendChild(pre); setTimeout(highlightRenderedCode, 0);
      } else {
        const empty = document.createElement("div"); empty.className = "file-preview-empty"; empty.textContent = data.message || "暂不支持此文件类型"; content.appendChild(empty);
      }
      updateFilePreviewActions();
    }

    function markFileEditConflict(relativePath = selectedFilePath) {
      fileEditConflict = true;
      const meta = document.getElementById("file-preview-meta");
      meta.classList.add("file-conflict");
      meta.textContent = `文件已在外部修改，保存已锁定；请从磁盘重载。\n${selectedAbsoluteFilePath || relativePath}`;
      updateFilePreviewActions();
    }

    function startFileEvents(generation, relativePath, rootId, ownerSessionId) {
      closeFileEvents();
      const query = new URLSearchParams({ root: rootId, path: relativePath, sessionId: ownerSessionId || "" });
      const events = new EventSource(`/api/files/events?${query}`);
      fileEvents = events;
      events.onmessage = event => {
        if (fileEvents !== events || generation !== filePreviewGeneration || selectedFilePath !== relativePath
          || selectedFileRoot !== rootId || activeFileOwnerSessionId !== ownerSessionId) return;
        let data;
        try { data = JSON.parse(event.data); } catch { return; }
        if (data.type === "snapshot") {
          if (data.watchRevision === selectedFilePreview?.watchRevision) return;
          if (fileEditDirty || fileEditing) markFileEditConflict(relativePath);
          else previewFile(relativePath, filePreviewOffset, selectedAbsoluteFilePath, rootId).catch(error => showFileError(error.message));
          return;
        }
        if (fileSaving) return;
        if (fileEditDirty || fileEditing) {
          markFileEditConflict(relativePath);
          return;
        }
        if (data.type === "file_removed") {
          closeFileEvents();
          showFileError("文件已被外部删除");
          return;
        }
        previewFile(relativePath, filePreviewOffset, selectedAbsoluteFilePath, rootId).catch(error => showFileError(error.message));
      };
    }

    function clearFilePreview() {
      filePreviewGeneration++;
      closeFileEvents();
      resetFileEditState();
      document.getElementById("file-preview-meta").textContent = "选择文件以预览";
      document.getElementById("file-preview-actions").hidden = true;
      document.getElementById("file-preview-content").innerHTML = '<div class="file-preview-empty">支持 Code、Markdown、HTML、PDF、Office、Image、Audio 和 Video</div>';
      document.getElementById("file-preview-pager").hidden = true;
    }

    async function previewFile(relativePath, lineOffset = 1, absolutePath = selectedAbsoluteFilePath, rootId = currentFileRoot) {
      if ((selectedFilePath !== relativePath || selectedFileRoot !== rootId) && blockDirtyFileNavigation()) return;
      const generation = ++filePreviewGeneration;
      const ownerSessionId = activeFileOwnerSessionId;
      const sameFile = selectedFilePath === relativePath && selectedFileRoot === rootId;
      closeFileEvents();
      if (!sameFile) resetFileEditState();
      selectedFilePath = relativePath;
      selectedAbsoluteFilePath = absolutePath || "";
      selectedFileRoot = rootId;
      filePreviewOffset = lineOffset;
      renderFileEntries();
      const content = document.getElementById("file-preview-content");
      const meta = document.getElementById("file-preview-meta");
      const pager = document.getElementById("file-preview-pager");
      content.innerHTML = '<div class="file-preview-empty">正在加载预览...</div>';
      meta.classList.remove("file-conflict");
      meta.textContent = selectedAbsoluteFilePath ? `${relativePath}\n${selectedAbsoluteFilePath}` : relativePath;
      document.getElementById("file-preview-actions").hidden = !selectedAbsoluteFilePath;
      pager.hidden = true;

      const query = new URLSearchParams({ root: rootId, path: relativePath, lineOffset: String(lineOffset), lineLimit: String(previewPageSize) });
      const res = await fetch(`/api/files/preview?${query}`, { headers: sessionHeaders(ownerSessionId) });
      const data = await res.json();
      if (generation !== filePreviewGeneration || selectedFilePath !== relativePath || selectedFileRoot !== rootId || activeFileOwnerSessionId !== ownerSessionId) return;
      if (!res.ok) throw new Error(data.error || "文件预览失败");

      selectedFilePreview = data;
      selectedAbsoluteFilePath = data.absolutePath || selectedAbsoluteFilePath;
      fileEditing = false;
      fileEditDirty = false;
      fileEditConflict = false;
      if (data.kind === "text") fileDisplayMode = "source";
      else if (!["markdown", "html"].includes(data.kind)) fileDisplayMode = "preview";
      document.getElementById("file-preview-actions").hidden = !selectedAbsoluteFilePath;
      meta.textContent = `${data.name} · ${formatBytes(data.size)} · ${data.modifiedAt ? new Date(data.modifiedAt).toLocaleString("zh-CN") : ""}\n${data.absolutePath || data.path}`;
      renderSelectedFilePreview();

      if (["text", "markdown", "html", "office"].includes(data.kind)) {
        pager.hidden = false;
        document.getElementById("file-preview-page").textContent = `第 ${data.lineOffset}-${data.lineEnd} 行 / 共 ${data.totalLines} 行`;
        document.getElementById("file-preview-prev").disabled = data.lineOffset <= 1;
        document.getElementById("file-preview-next").disabled = !data.hasMore;
      }
      startFileEvents(generation, relativePath, rootId, ownerSessionId);
    }

    function showFileSource() {
      if (!selectedFilePreview || fileEditing) return;
      fileDisplayMode = "source";
      renderSelectedFilePreview();
    }

    function showFileRenderedPreview() {
      if (!selectedFilePreview || fileEditing || !["markdown", "html"].includes(selectedFilePreview.kind)) return;
      fileDisplayMode = "preview";
      renderSelectedFilePreview();
    }

    function editSelectedFile() {
      if (!selectedFilePreview?.editable || typeof selectedFilePreview.fullText !== "string") return;
      fileDisplayMode = "source";
      fileEditing = true;
      fileEditDirty = false;
      fileEditConflict = false;
      document.getElementById("file-preview-pager").hidden = true;
      renderSelectedFilePreview();
    }

    async function saveSelectedFile() {
      const data = selectedFilePreview;
      if (!data || !fileEditing || !fileEditDirty || fileEditConflict || fileSaving) return;
      const operation = Object.freeze({
        generation: filePreviewGeneration,
        ownerSessionId: activeFileOwnerSessionId,
        rootId: selectedFileRoot,
        path: selectedFilePath,
        absolutePath: selectedAbsoluteFilePath,
        preview: data,
      });
      const isCurrent = () => fileSaveToken === operation
        && operation.generation === filePreviewGeneration
        && operation.ownerSessionId === activeFileOwnerSessionId
        && operation.rootId === selectedFileRoot
        && operation.path === selectedFilePath
        && operation.preview === selectedFilePreview;
      fileSaveToken = operation;
      fileSaving = true;
      updateFilePreviewActions();
      try {
        const response = await fetch("/api/files/content", {
          method: "PUT",
          headers: sessionHeaders(operation.ownerSessionId, true),
          body: JSON.stringify({
            root: operation.rootId,
            path: operation.path,
            expectedRevision: data.revision,
            encoding: data.encoding,
            text: data.fullText,
          }),
        });
        const result = await response.json();
        if (!isCurrent()) return;
        if (!response.ok) {
          if (response.status === 409) markFileEditConflict(operation.path);
          throw new Error(result.error || "文件保存失败");
        }
        data.revision = result.revision;
        fileEditDirty = false;
        fileEditing = false;
        await previewFile(operation.path, 1, operation.absolutePath, operation.rootId);
      } catch (error) {
        if (!isCurrent()) return;
        if (!fileEditConflict) {
          const meta = document.getElementById("file-preview-meta");
          meta.classList.add("file-conflict");
          const message = filePathErrorMessage(error.message);
          meta.textContent = `保存失败：${message}\n${operation.absolutePath || operation.path}`;
          addSystemMessage(`⚠️ 文件保存失败：${message}`);
        }
      } finally {
        if (fileSaveToken === operation) {
          fileSaveToken = null;
          fileSaving = false;
          updateFilePreviewActions();
        }
      }
    }

    async function reloadSelectedFile() {
      if (!selectedFilePath || fileSaving) return;
      fileEditing = false;
      fileEditDirty = false;
      fileEditConflict = false;
      document.getElementById("file-preview-meta").classList.remove("file-conflict");
      try { await previewFile(selectedFilePath, 1, selectedAbsoluteFilePath, selectedFileRoot); }
      catch (error) { showFileError(error.message); }
    }

    async function pageFilePreview(direction) {
      if (!selectedFilePath || fileEditing) return;
      const next = Math.max(1, filePreviewOffset + direction * previewPageSize);
      try { await previewFile(selectedFilePath, next, selectedAbsoluteFilePath, selectedFileRoot); }
      catch (err) { showFileError(err.message); }
    }

    async function copySelectedFilePath() {
      if (!selectedAbsoluteFilePath) return;
      try {
        await navigator.clipboard.writeText(selectedAbsoluteFilePath);
        document.getElementById("file-preview-meta").textContent = `已复制路径\n${selectedAbsoluteFilePath}`;
      } catch {
        const helper = document.createElement("textarea");
        helper.value = selectedAbsoluteFilePath; helper.className = "clipboard-helper";
        document.body.appendChild(helper); helper.select();
        const copied = document.execCommand("copy"); helper.remove();
        if (!copied) addSystemMessage("⚠️ 无法复制路径，请手动复制预览标题中的路径。");
      }
    }

    async function revealSelectedFile() {
      if (!selectedFilePath) return;
      try {
        const res = await fetch("/api/files/reveal", {
          method: "POST", headers: sessionHeaders(activeFileOwnerSessionId, true),
          body: JSON.stringify({ root: selectedFileRoot, path: selectedFilePath }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "无法在资源管理器中定位");
      } catch (err) { showFileError(err.message); }
    }

    function useSelectedFileWithAgent() {
      if (!selectedAbsoluteFilePath) return;
      inputEl.value = `请处理这个文件：${selectedAbsoluteFilePath}`;
      inputEl.dispatchEvent(new Event("input"));
      toggleFileViewer(false);
      inputEl.focus();
    }

    function filePathErrorMessage(message) {
      const code = /PATH_[A-Z_]+/.exec(String(message))?.[0] || (message === "Path operation denied" ? "PATH_OPERATION_DENIED" : null);
      if (!code) return message;
      if (code === "PATH_NOT_FOUND" || code === "PATH_ROOT_UNAVAILABLE") return `文件或目录已不可用。请检查网络，或在设置中重新选择目录。（${code}）`;
      return `无法访问此文件或目录。请检查读写权限和已选工作范围，或在设置中重新选择目录。（${code}）`;
    }

    function showFileError(message) {
      message = filePathErrorMessage(message);
      closeFileEvents();
      const content = document.getElementById("file-preview-content");
      const error = document.createElement("div"); error.className = "file-preview-empty"; error.append(createUiIcon("alert"), message);
      content.innerHTML = ""; content.appendChild(error);
      document.getElementById("file-preview-meta").textContent = selectedAbsoluteFilePath ? `预览失败\n${selectedAbsoluteFilePath}` : "预览失败";
      document.getElementById("file-preview-actions").hidden = !selectedAbsoluteFilePath;
      document.getElementById("file-preview-pager").hidden = true;
    }

    function relativeDirectory(relativePath) {
      const parts = String(relativePath || "").split(/[\\/]/).filter(Boolean);
      parts.pop();
      return parts.join("\\");
    }

    async function openResolvedFilePath(absolutePath, ownerSessionId = currentSessionId, fromOutput = false) {
      const chat = fromOutput ? activeWorkbenchTab() : null;
      const generation = sessionSelectionGeneration;
      try {
        const res = await fetch(`/api/files/resolve?path=${encodeURIComponent(absolutePath)}`, { headers: sessionHeaders(ownerSessionId) });
        const data = await res.json();
        if (ownerSessionId !== currentSessionId) return;
        if (!res.ok) throw new Error(data.error || "无法打开该路径");
        currentFileRoot = data.rootId;
        currentFilePath = data.type === "directory" ? data.path : relativeDirectory(data.path);
        await toggleFileViewer(true);
        const file = activeWorkbenchTab();
        outputPreviewReturn = chat?.kind === "session" && chat.sessionId === ownerSessionId
          && file?.kind === "file" && file.sessionId === ownerSessionId && data.type === "file"
          ? { fileTabId: file.id, chatTabId: chat.id, sessionId: ownerSessionId, generation, path: absolutePath } : null;
        document.getElementById("file-root-select").value = currentFileRoot;
        if (data.type === "file") await previewFile(data.path, 1, absolutePath, data.rootId);
      } catch (err) {
        addSystemMessage("⚠️ 文件查看器: " + err.message);
      }
    }

    const resolvedPathCache = new Map();
    const linkedFileExtensions = "txt|md|markdown|csv|log|json|jsonl|xml|ya?ml|toml|ini|conf|config|env|js|mjs|cjs|jsx|ts|tsx|css|scss|less|html?|vue|svelte|py|java|c|h|cpp|hpp|cs|go|rs|php|rb|sh|bash|ps1|bat|cmd|sql|graphql|gql|docx?|xlsx?|pdf|png|jpe?g|gif|webp|bmp";

    async function pathExistsInViewer(absolutePath) {
      if (resolvedPathCache.has(absolutePath)) return resolvedPathCache.get(absolutePath);
      const request = fetch(`/api/files/resolve?path=${encodeURIComponent(absolutePath)}`, { headers: sessionHeaders(activeFileOwnerSessionId) })
        .then(res => res.ok)
        .catch(() => false);
      resolvedPathCache.set(absolutePath, request);
      return request;
    }

    function extractLocalPathCandidates(sourceText, roots) {
      const candidates = [];
      const source = String(sourceText || "");
      const add = candidate => {
        const cleaned = String(candidate || "").replace(/[\s，。；;：:!！?？)）\]\}]+$/g, "");
        if (cleaned && !candidates.some(item => item.toLocaleLowerCase() === cleaned.toLocaleLowerCase())) candidates.push(cleaned);
      };

      // 先识别任意 Windows 文件绝对路径；服务端会验证其真实目标是否属于允许根目录。
      const boundary = "(?=$|[\\s，。；;：:!！?？)）\\]\\}])";
      const drivePattern = new RegExp(`[A-Za-z]:[\\\\/][^\\r\\n\u0060\"'<>|]*?\\.(?:${linkedFileExtensions})${boundary}`, "gi");
      const uncPattern = new RegExp(`\\\\\\\\[^\\\\\\r\\n\u0060\"'<>|]+\\\\[^\\r\\n\u0060\"'<>|]*?\\.(?:${linkedFileExtensions})${boundary}`, "gi");
      for (const match of source.matchAll(drivePattern)) add(match[0]);
      for (const match of source.matchAll(uncPattern)) add(match[0]);

      // 根前缀识别保留目录路径和 POSIX 路径支持。
      const lower = source.toLocaleLowerCase();
      for (const root of roots) {
        const rootLower = root.path.toLocaleLowerCase();
        let searchFrom = 0;
        while (searchFrom < source.length) {
          const start = lower.indexOf(rootLower, searchFrom);
          if (start < 0) break;
          const lineRemainder = source.slice(start).split(/[\r\n`"'<>|]/, 1)[0].trim();
          const extensionMatch = lineRemainder.match(new RegExp(`^(.+?\\.(?:${linkedFileExtensions}))${boundary}`, "i"));
          add(extensionMatch ? extensionMatch[1] : lineRemainder);
          searchFrom = start + root.path.length;
        }
      }
      return candidates;
    }

    function createLocalFileLink(absolutePath) {
      const link = document.createElement("a");
      link.href = "#"; link.className = "local-file-link"; link.textContent = absolutePath; link.dataset.path = absolutePath; link.title = "在文件查看器中打开";
      link.addEventListener("click", (event) => { event.preventDefault(); openResolvedFilePath(absolutePath, currentSessionId, documentOutputsEl.contains(link)); });
      return link;
    }

    function replaceTextPathWithLink(container, absolutePath) {
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const parent = node.parentElement;
        if (!parent || parent.closest("a,.local-file-link") || ["SCRIPT", "STYLE"].includes(parent.tagName)) continue;
        const text = node.nodeValue || "";
        const start = text.toLocaleLowerCase().indexOf(absolutePath.toLocaleLowerCase());
        if (start < 0) continue;
        const fragment = document.createDocumentFragment();
        fragment.appendChild(document.createTextNode(text.slice(0, start)));
        fragment.appendChild(createLocalFileLink(absolutePath));
        fragment.appendChild(document.createTextNode(text.slice(start + absolutePath.length)));
        node.replaceWith(fragment);
        return true;
      }
      return false;
    }

    async function enhanceLocalFileLinks(container, sourceText) {
      if (!container || !container.isConnected) return;
      try { await ensureFileRoots(); } catch { return; }
      const availableRoots = fileRoots.filter(root => root.available && root.path).sort((a, b) => b.path.length - a.path.length);
      const candidates = extractLocalPathCandidates(sourceText === undefined ? container.innerText : sourceText, availableRoots);
      for (const absolutePath of candidates) {
        if (!(await pathExistsInViewer(absolutePath)) || !container.isConnected) continue;
        if (Array.from(container.querySelectorAll(".local-file-link")).some(link => link.dataset.path === absolutePath)) continue;
        if (replaceTextPathWithLink(container, absolutePath)) continue;
        const row = document.createElement("div"); row.className = "attachment-row";
        const label = createUiIcon("paperclip");
        const link = createLocalFileLink(absolutePath); link.dataset.path = absolutePath;
        row.append(label, link); container.appendChild(row);
      }
    }

    let documentOutputGeneration = 0;
    const researchSourcesEl = document.getElementById("research-sources");
    function renderResearchSources(research = { sources: [], unreadLinks: [] }) {
      const sources = research.sources || [], unreadLinks = research.unreadLinks || [];
      researchSourcesEl.hidden = !sources.length && !unreadLinks.length;
      researchSourcesEl.querySelector("#research-source-count").textContent = sources.length ? `（${sources.length}）` : "";
      const list = researchSourcesEl.querySelector("#research-source-list"); list.replaceChildren();
      for (const source of sources) {
        const row = document.createElement("div"); row.className = "research-source-row";
        const icon = createUiIcon("globe");
        const text = document.createElement("div"); text.className = "research-source-copy";
        const title = document.createElement("span"); title.className = "research-source-title"; title.textContent = source.title;
        const url = document.createElement("span"); url.className = "research-source-url"; url.textContent = source.url; url.title = source.url;
        const state = document.createElement("span"); state.className = "research-source-status";
        state.textContent = { read: "已获取正文", partial: "部分读取", failed: "获取失败" }[source.status] || "未确认";
        state.title = source.readAt ? `获取时间：${new Date(source.readAt).toLocaleString()}` : "";
        if (source.status === "failed") state.title = source.error;
        if (source.status === "partial") state.title = "只获取了部分内容，不能据此声称完整阅读。";
        const copy = document.createElement("button"); copy.type = "button"; copy.textContent = "复制网址";
        copy.setAttribute("aria-label", `复制来源网址：${source.title}`);
        copy.addEventListener("click", async () => {
          try { await navigator.clipboard.writeText(source.url); copy.textContent = "已复制"; }
          catch { copy.textContent = "请选中网址复制"; }
        });
        text.append(title, url, state); row.append(icon, text, copy); list.append(row);
      }
      const warning = researchSourcesEl.querySelector("#research-link-warning"); warning.hidden = !unreadLinks.length;
      warning.textContent = unreadLinks.length ? `回答含 ${unreadLinks.length} 个尚未读取的网页链接，请核对：${unreadLinks.join("、")}` : "";
      messagesEl.appendChild(researchSourcesEl);
    }
    function renderDocumentOutputs(outputs, error = "", research) {
      documentOutputGeneration += 1;
      const panel = documentOutputsEl;
      const list = panel.querySelector("#document-output-list");
      list.replaceChildren();
      panel.hidden = outputs.length === 0 && !error;
      document.getElementById("header-outputs").hidden = outputs.length === 0;
      document.getElementById("header-output-count").textContent = String(outputs.length);
      panel.querySelector("#document-output-count").textContent = outputs.length ? `（${outputs.length}）` : "";
      if (error) {
        const row = document.createElement("div"); row.className = "document-output-row document-output-error";
        const text = document.createElement("span"); text.textContent = error;
        const retry = document.createElement("button"); retry.type = "button"; retry.textContent = "重试";
        retry.addEventListener("click", () => refreshDocumentOutputs(currentSessionId));
        row.append(text, retry); list.append(row);
      }
      for (const output of outputs) {
        const row = document.createElement("div"); row.className = "document-output-row";
        const type = document.createElement("span");
        const format = String(output.format || "unknown").toLowerCase();
        type.className = `document-output-type ${format === "docx" || format === "xlsx" ? format : "generic"}`;
        type.appendChild(createUiIcon(format === "xlsx" ? "table" : "file"));
        row.dataset.artifactKind = output.kind || "document";
        const link = createLocalFileLink(output.path); link.textContent = output.name; link.title = `预览：${output.path}`;
        const copy = document.createElement("div"); copy.className = "document-output-copy";
        const meta = document.createElement("span"); meta.className = "document-output-meta";
        const formats = { docx: "Word 文档", xlsx: "Excel 工作簿", pdf: "PDF 文档", mp4: "MP4 视频", mp3: "MP3 音频", png: "PNG 图片", jpeg: "JPEG 图片", gif: "GIF 图片", webp: "WebP 图片", "zip-container": "ZIP 容器", text: String(output.name).toLowerCase().endsWith(".md") ? "Markdown 文稿" : "文本文件", unknown: "文件" };
        const roles = { document: "文档产物", deliverable: "交付件", intermediate: "中间产物", source: "原始资料" };
        meta.textContent = `${formats[format] || `${format.toUpperCase()} 文件`} · ${roles[output.kind] || "文件"}`;
        copy.append(link, meta);
        const actions = document.createElement("div"); actions.className = "document-output-actions";
        const open = document.createElement("button"); open.type = "button"; open.append("打开", createUiIcon("external"));
        open.setAttribute("aria-label", `打开 ${output.name}`);
        open.addEventListener("click", () => link.click());
        const revise = document.createElement("button"); revise.type = "button"; revise.textContent = "继续修改";
        revise.className = "revise-output";
        revise.setAttribute("aria-label", `继续修改 ${output.name}`);
        revise.addEventListener("click", () => {
          const prompt = `请读取成果文件 ${JSON.stringify(output.path)}，按以下要求修改，并另存为新文件：`;
          inputEl.value = [inputEl.value.trim(), prompt].filter(Boolean).join("\n");
          inputEl.dispatchEvent(new Event("input")); inputEl.focus();
        });
        actions.append(open, revise); row.append(type, copy, actions); list.append(row);
      }
      messagesEl.appendChild(panel);
      renderResearchSources(research);
    }
    async function refreshDocumentOutputs(sessionId) {
      if (!sessionId) return;
      const generation = ++documentOutputGeneration;
      try {
        const res = await fetch(`/api/sessions/${sessionId}/messages`, { headers: sessionHeaders(sessionId) });
        if (!res.ok) throw new Error("成果列表加载失败");
        const data = await res.json();
        if (currentSessionId === sessionId && generation === documentOutputGeneration) {
          renderDocumentOutputs(data.outputs || [], "", data.research);
          if (!isSessionRunning(sessionId)) renderCheckpointNotice(data.checkpoint);
        }
      } catch {
        if (currentSessionId === sessionId && generation === documentOutputGeneration) renderDocumentOutputs([], "成果列表加载失败");
      }
    }
    let checkpointNoticeEl = null;
    function renderCheckpointNotice(checkpoint) {
      checkpointNoticeEl?.remove();
      checkpointNoticeEl = null;
      if (!checkpoint || checkpoint.state === "completed" || isSessionRunning(currentSessionId)) return;
      checkpointNoticeEl = document.createElement("p");
      checkpointNoticeEl.className = "run-status-note checkpoint-recovery-notice";
      checkpointNoticeEl.setAttribute("role", "status");
      checkpointNoticeEl.id = "checkpoint-notice";
      checkpointNoticeEl.textContent = checkpoint.reason === "stale"
        ? "检查点需要重新核对。请说明按哪些新材料或环境继续，已保存的文件会保留。"
        : "任务尚未完成，已保存检查点。输入“继续”将先校验已有文件，再接着处理。";
      messagesEl.appendChild(checkpointNoticeEl);
    }

    // ========== Settings ==========
    let settingsState = null;
    let editingProviderName = null;
    let activeSettingsDomain = "common";
    let settingsRequestGeneration = 0;
    let providerTestGeneration = 0;
    const settingsDirtyDomains = new Set();

    function showSettingsMessage(message, type = "") {
      const el = document.getElementById("settings-message");
      el.textContent = message || "";
      el.className = type;
    }

    function settingsControlDomain(control) {
      return control?.closest?.("[data-settings-domain]")?.dataset.settingsDomain || null;
    }

    function captureDirtySettingsControls() {
      const snapshot = new Map();
      document.querySelectorAll("#settings-modal input[id], #settings-modal select[id], #settings-modal textarea[id]").forEach(control => {
        const domainId = settingsControlDomain(control);
        if (!domainId || !settingsDirtyDomains.has(domainId)) return;
        snapshot.set(control.id, { value: control.value, checked: control.checked });
      });
      return snapshot;
    }

    function restoreDirtySettingsControls(snapshot) {
      for (const [id, value] of snapshot) {
        const control = document.getElementById(id);
        if (!control) continue;
        control.value = value.value;
        if (typeof value.checked === "boolean") control.checked = value.checked;
      }
    }

    function renderSettingsPreservingDirty() {
      const dirty = captureDirtySettingsControls();
      renderSettings();
      restoreDirtySettingsControls(dirty);
    }

    async function loadSettingsRuntimeState() {
      const generation = ++settingsRequestGeneration;
      const res = await fetch("/api/settings");
      const state = await res.json();
      if (!res.ok) throw new Error(state.error || "加载设置失败");
      if (generation !== settingsRequestGeneration) return null;
      settingsState = state;
      applyImmediateSettings(state.domains);
      return state;
    }

    async function openSettings() {
      const modal = document.getElementById("settings-modal");
      showAccessibleDialog(modal, ".settings-close");
      showSettingsMessage("正在加载设置...");
      try {
        const state = await loadSettingsRuntimeState();
        if (!state) return false;
        renderSettingsPreservingDirty();
        void window.SkillSettings?.refresh({ headers: () => sessionHeaders(currentSessionId) });
        document.querySelector(".settings-domain-tab.active")?.focus();
        showSettingsMessage("");
        return true;
      } catch (err) {
        showSettingsMessage(err.message, "error");
        return false;
      }
    }

    function closeSettings() {
      hideAccessibleDialog(document.getElementById("settings-modal"));
    }

    async function openModelSettings(message = "") {
      showSettingsPanel("profiles");
      if (!await openSettings()) return;
      if (modelConfigured === false) {
        // The missing key belongs to the profile in use, which may not be the one edited last.
        const current = settingsState.currentProfile;
        if (editingProviderName !== current && settingsDirtyDomains.has("profiles")) {
          showSettingsMessage(`正在使用的配置“${current}”还没有密钥。先保存现在的修改，再选择“${current}”填写。`);
          return;
        }
        if (editingProviderName !== current) selectProviderEditor(current);
        document.getElementById("provider-api-key").focus();
      }
      if (message) showSettingsMessage(message);
    }

    function switchSettingsDomain(domainId) {
      if (!visibleSettingsDomains().some(domain => domain.id === domainId)) return;
      showSettingsPanel(domainId);
    }

    function showSettingsPanel(domainId) {
      activeSettingsDomain = domainId;
      document.querySelectorAll("[data-settings-domain]").forEach(panel => { panel.hidden = panel.dataset.settingsDomain !== domainId; });
      document.querySelectorAll(".settings-domain-tab").forEach(button => {
        const selected = button.dataset.domainId === domainId;
        button.classList.toggle("active", selected);
        button.setAttribute("aria-selected", String(selected));
        button.tabIndex = selected ? 0 : -1;
      });
      const profilesVisible = domainId === "profiles";
      document.getElementById("settings-provider-list").hidden = !profilesVisible;
      document.querySelector(".settings-new-provider").hidden = !profilesVisible;
    }

    function visibleSettingsDomains() {
      return (settingsState?.domainManifest || []).filter(domain => domain.id === "common" || domain.available);
    }

    function renderSettingsDomainNavigation() {
      const nav = document.getElementById("settings-domain-nav");
      // Keep unsupported remote speech fields out of the form while preserving stored values.
      for (const id of ["setting-asr-provider", "setting-asr-endpoint", "setting-asr-api-key", "setting-asr-clear-key"]) {
        const control = document.getElementById(id);
        control.hidden = true;
        if (control.previousElementSibling?.tagName === "LABEL") control.previousElementSibling.hidden = true;
      }
      for (const label of document.querySelectorAll(".settings-grid > label")) {
        if (label.htmlFor || label.querySelector("input,select,textarea")) continue;
        const sibling = label.nextElementSibling;
        const control = sibling?.matches("input,select,textarea") ? sibling : sibling?.querySelector("input,select,textarea");
        if (control?.id) label.htmlFor = control.id;
      }
      nav.replaceChildren();
      const visibleDomains = visibleSettingsDomains();
      if (!visibleDomains.some(domain => domain.id === activeSettingsDomain)) activeSettingsDomain = "common";
      for (const domain of visibleDomains) {
        const button = document.createElement("button");
        button.className = "settings-domain-tab";
        button.id = `settings-tab-${domain.id}`;
        button.dataset.action = "select-settings-domain";
        button.dataset.domainId = domain.id;
        button.setAttribute("role", "tab");
        button.setAttribute("aria-controls", `settings-panel-${domain.id}`);
        button.setAttribute("aria-selected", String(domain.id === activeSettingsDomain));
        button.tabIndex = domain.id === activeSettingsDomain ? 0 : -1;
        button.addEventListener("keydown", event => {
          if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const tabs = visibleSettingsDomains();
          const index = tabs.findIndex(candidate => candidate.id === domain.id);
          const delta = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
          const targetIndex = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + delta + tabs.length) % tabs.length;
          switchSettingsDomain(tabs[targetIndex].id);
          document.getElementById(`settings-tab-${tabs[targetIndex].id}`)?.focus();
        });
        const panel = document.querySelector(`[data-settings-domain="${domain.id}"]`);
        if (panel) {
          panel.id = `settings-panel-${domain.id}`;
          panel.setAttribute("role", "tabpanel");
          panel.setAttribute("aria-labelledby", button.id);
          panel.tabIndex = 0;
        }
        const labels = { common:"通用", profiles:"模型配置", mcp:"MCP 连接", wire:"资料来源", animas:"Animas", nous:"Nous", tts:"语音播报", asr:"语音输入", shell:"终端", relay:"远程连接", update:"更新" };
        const icons = { common:"sliders", profiles:"chat", mcp:"code", wire:"file", animas:"circle", nous:"circle", tts:"volume-on", asr:"mic", shell:"terminal", relay:"globe", update:"download" };
        const label = document.createElement("span"); label.textContent = labels[domain.id] || domain.label;
        const state = document.createElement("span"); state.className = "domain-state";
        state.textContent = "";
        button.append(createUiIcon(icons[domain.id] || "settings"), label, state); nav.appendChild(button);
        const heading = panel?.querySelector("h3"); if (heading) heading.textContent = label.textContent;
        const status = document.querySelector(`[data-domain-status="${domain.id}"]`);
        if (status) {
          status.className = `settings-domain-status ${domain.available ? domain.applyMode : "unavailable"}`;
          const partial = domain.fields?.some(field => field.applyMode === "unavailable");
          status.textContent = domain.id === "common" ? "选择工作资料和成果的默认位置。"
            : domain.id === "profiles" ? "填写提供方的模型名称、接口地址与密钥，保存后检测连接。"
            : domain.id === "asr" ? "使用浏览器语音输入；是否支持由当前系统决定。"
            : partial ? "保存已接通的选项后生效。" : "保存后生效。";
        }
      }
      switchSettingsDomain(activeSettingsDomain);
    }

    function setSettingsControl(id, value, checkbox = false) {
      const control = document.getElementById(id);
      if (!control) return;
      if (checkbox) control.checked = Boolean(value);
      else control.value = value ?? "";
    }

    function renderSettingsDomains() {
      const domains = settingsState.domains || {};
      const common = domains.common || {};
      for (const [id, key] of [["setting-max-iterations", "maxIterations"], ["setting-max-canvas-tokens", "maxCanvasTokens"], ["setting-supervisor-rules", "defaultSupervisorRules"], ["setting-pin-render-mode", "pinRenderMode"], ["setting-pin-render-interval", "pinRenderInterval"], ["setting-supervisor-profile", "supervisorProfile"], ["setting-curator-profile", "curatorProfile"], ["setting-consolidation-profile", "consolidationProfile"], ["setting-oracle-profile", "oracleProfile"], ["setting-image-profile", "imageProfile"], ["setting-video-profile", "videoProfile"], ["setting-rename-profile", "renameProfile"]]) setSettingsControl(id, common[key]);
      for (const [id, key] of [["setting-org-mode", "orgMode"], ["setting-yolo-mode", "yoloMode"], ["setting-supervisor-enabled", "supervisorEnabled"], ["setting-auto-rename", "autoRename"]]) setSettingsControl(id, common[key], true);
      setSettingsControl("setting-worker-enabled", common.worker?.enabled, true); setSettingsControl("setting-worker-target", common.worker?.target);
      window.McpSettings.render(settingsState, { headers: () => sessionHeaders(currentSessionId, true), dirty: () => settingsDirtyDomains.has("mcp"), saved: value => { settingsState = value; renderSettingsDomains(); } });
      setSettingsControl("setting-wire-sources", JSON.stringify(domains.wire?.sources || [], null, 2));
      setSettingsControl("setting-anima-default", domains.animas?.defaultAnima);
      setSettingsControl("setting-nous-enabled", domains.nous?.enabled, true); setSettingsControl("setting-nous-threshold", domains.nous?.autoTriggerThreshold); setSettingsControl("setting-nous-cooldown", domains.nous?.cooldownMinutes); setSettingsControl("setting-nous-profile", domains.nous?.profile);
      setSettingsControl("setting-tts-enabled", domains.tts?.enabled, true); setSettingsControl("setting-tts-voice", domains.tts?.voice); setSettingsControl("setting-tts-language", domains.tts?.language); setSettingsControl("setting-tts-rate", domains.tts?.rate);
      setSettingsControl("setting-asr-provider", domains.asr?.provider); setSettingsControl("setting-asr-language", domains.asr?.language); setSettingsControl("setting-asr-endpoint", domains.asr?.endpoint); setSettingsControl("setting-asr-api-key", ""); setSettingsControl("setting-asr-clear-key", false, true);
      setSettingsControl("setting-shell-default", domains.shell?.defaultShell); setSettingsControl("setting-shell-init", domains.shell?.initializationScript);
      setSettingsControl("setting-relay-enabled", domains.relay?.enabled, true); setSettingsControl("setting-relay-url", domains.relay?.url); setSettingsControl("setting-relay-token", ""); setSettingsControl("setting-relay-clear-token", false, true);
      setSettingsControl("setting-update-channel", domains.update?.channel); setSettingsControl("setting-update-check", domains.update?.autoCheck, true); setSettingsControl("setting-update-download", domains.update?.autoDownload, true);
      applyImmediateSettings(domains);
    }

    function renderSettings() {
      if (!settingsState) return;
      renderSettingsDomainNavigation();
      renderSettingsDomains();
      const profiles = settingsState.profiles || [];
      const providerList = document.getElementById("settings-provider-list");
      providerList.replaceChildren();
      for (const profile of profiles) {
        const item = document.createElement("button");
        item.className = `settings-provider-item ${profile.name === editingProviderName ? "active" : ""}`;
        item.dataset.action = "select-provider";
        item.dataset.providerName = profile.name;
        const name = document.createElement("span");
        name.textContent = profile.name;
        const badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = profile.isCurrent ? "当前" : profile.isDefault ? "默认" : "";
        item.append(name, badge);
        providerList.appendChild(item);
      }

      const defaultProfile = document.getElementById("setting-default-profile");
      defaultProfile.innerHTML = profiles.map(p => `<option value="${escapeHtml(p.name)}">${escapeHtml(p.name)} · ${escapeHtml(p.model)}</option>`).join("");
      defaultProfile.value = settingsState.defaultProfile;

      const defaultPersona = document.getElementById("setting-default-persona");
      defaultPersona.innerHTML = personaSelect.innerHTML;
      defaultPersona.value = settingsState.settings.defaultPersona;
      document.getElementById("setting-workspace-root").value = settingsState.settings.workspaceRoot || "";
      document.getElementById("setting-department-root").value = settingsState.settings.departmentDataRoot || "";
      document.getElementById("setting-department-enabled").checked = settingsState.settings.departmentEnabled === true;
      document.getElementById("setting-developer-mode").checked = settingsState.domains.shell?.developerMode === true;
      document.getElementById("setting-output-dir").value = settingsState.settings.outputDir || "";

      if (!editingProviderName && profiles.length > 0) editingProviderName = settingsState.currentProfile || profiles[0].name;
      const editing = profiles.find(p => p.name === editingProviderName);
      if (editing) fillProviderEditor(editing);
      else newProviderEditor(false);
    }

    function fillProviderEditor(profile) {
      providerTestGeneration += 1;
      document.getElementById("provider-test-btn").disabled = false;
      document.getElementById("provider-test-result").textContent = "";
      editingProviderName = profile.name;
      document.getElementById("provider-name").value = profile.name;
      document.getElementById("provider-name").disabled = true;
      document.getElementById("provider-model").value = profile.model || "";
      renderModelPresetControls();
      document.getElementById("provider-context-window").value = profile.contextWindowTokens ?? 32768;
      document.getElementById("provider-output-reserve").value = profile.outputReserveTokens ?? 4096;
      document.getElementById("provider-base-url").value = profile.baseURL || "";
      document.getElementById("provider-type").value = profile.providerType || "openai-compatible";
      document.getElementById("provider-codex-transport").value = profile.codexTransport || "auto";
      document.getElementById("provider-proxy").value = profile.proxy || "";
      document.getElementById("provider-strip-images").checked = Boolean(profile.stripImages);
      document.getElementById("provider-knowledge-max").value = profile.knowledgeMaxCount ?? 20;
      document.getElementById("provider-persona-bindings").value = JSON.stringify(profile.personaProfileBindings || {}, null, 2);
      document.getElementById("provider-api-key").value = "";
      document.getElementById("provider-api-key").placeholder = profile.hasApiKey ? "留空则保留现有密钥" : "粘贴密钥";
      document.getElementById("provider-key-hint").textContent = profile.hasApiKey
        ? "已配置密钥；值不会回显，留空将保留。"
        : "还没有填写密钥。向模型服务的提供方或给你安装包的同事索取。";
      document.getElementById("provider-delete-btn").disabled = (settingsState.profiles || []).length <= 1 || profile.isDefault || profile.isCurrent;
      document.getElementById("provider-switch-btn").disabled = profile.isCurrent;
      renderProviderSelection();
    }

    function renderProviderSelection() {
      document.querySelectorAll(".settings-provider-item").forEach(el => {
        const name = el.querySelector("span")?.textContent;
        el.classList.toggle("active", name === editingProviderName);
      });
    }

    function selectProviderEditor(name) {
      const profile = settingsState?.profiles?.find(p => p.name === name);
      if (profile) fillProviderEditor(profile);
    }

    /* New profiles only; same value as the first-run profile in src/request-budget.ts. Saved profiles keep theirs. */
    const NEW_PROFILE_CONTEXT_TOKENS = 128000;
    const GCABLE_OUTPUT_RESERVE_TOKENS = 16384;
    function newProviderEditor(clearMessage = true) {
      providerTestGeneration += 1;
      document.getElementById("provider-test-btn").disabled = true;
      document.getElementById("provider-test-result").textContent = "先保存配置，再检测连接。";
      editingProviderName = null;
      document.getElementById("provider-name").disabled = false;
      document.getElementById("provider-name").value = "";
      document.getElementById("provider-model").value = "";
      renderModelPresetControls();
      document.getElementById("provider-context-window").value = NEW_PROFILE_CONTEXT_TOKENS;
      document.getElementById("provider-output-reserve").value = 4096;
      document.getElementById("provider-base-url").value = "";
      document.getElementById("provider-type").value = "openai-compatible";
      document.getElementById("provider-codex-transport").value = "auto";
      document.getElementById("provider-proxy").value = "";
      document.getElementById("provider-strip-images").checked = false;
      document.getElementById("provider-knowledge-max").value = "20";
      document.getElementById("provider-persona-bindings").value = "{}";
      document.getElementById("provider-api-key").value = "";
      document.getElementById("provider-key-hint").textContent = "填写密钥后才能开始对话。";
      document.getElementById("provider-api-key").placeholder = "粘贴密钥";
      document.getElementById("provider-delete-btn").disabled = true;
      document.getElementById("provider-switch-btn").disabled = true;
      renderProviderSelection();
      if (clearMessage) showSettingsMessage("");
    }

    function renderModelPresetControls() {
      const presets = settingsState?.modelPresets || [];
      const select = document.getElementById("provider-preset");
      const model = document.getElementById("provider-model").value.trim();
      const preset = presets.find(p => Object.hasOwn(p.aliases, model));
      select.replaceChildren(new Option("自定义模型", ""), ...presets.map(p => new Option(p.model, p.model)));
      select.value = preset?.model || "";
      document.querySelectorAll("[data-gcable-control]").forEach(el => { el.hidden = !preset; });
      if (!preset) return;
      const state = preset.aliases[model];
      const thinking = document.getElementById("provider-thinking");
      thinking.value = state.thinking ? "on" : "off";
      thinking.disabled = !preset.canDisableThinking;
      thinking.querySelector('[value="off"]').disabled = !preset.canDisableThinking;
      const effort = document.getElementById("provider-effort");
      effort.replaceChildren(...preset.efforts.map(value => new Option(({low:"低 · Low",medium:"中 · Medium",high:"高 · High",xhigh:"超高 · XHigh",max:"最高 · Max"})[value] || value, value)));
      effort.value = state.effort;
      effort.disabled = !state.thinking;
      document.getElementById("provider-thinking-hint").textContent = preset.canDisableThinking
        ? "关闭时使用即时模式；开启后可选择思考强度。保存后生效。"
        : "Gcable-Max 固定开启思考，可调整强度。保存后生效。";
    }

    function selectModelPreset(event) {
      if (event.type !== "change") return;
      const preset = settingsState?.modelPresets?.find(p => p.model === event.target.value);
      if (preset) {
        if (!editingProviderName && !document.getElementById("provider-name").value.trim()) document.getElementById("provider-name").value = preset.model;
        document.getElementById("provider-model").value = preset.model;
        document.getElementById("provider-base-url").value = preset.baseURL;
        document.getElementById("provider-type").value = "openai-compatible-vision";
        // Only a new profile, or the untouched first-run one, takes the preset's budget.
        const saved = settingsState.profiles.find(p => p.name === editingProviderName);
        if (!saved || (!saved.hasApiKey && saved.contextWindowTokens === NEW_PROFILE_CONTEXT_TOKENS && saved.outputReserveTokens === 4096)) {
          document.getElementById("provider-context-window").value = NEW_PROFILE_CONTEXT_TOKENS;
          document.getElementById("provider-output-reserve").value = GCABLE_OUTPUT_RESERVE_TOKENS;
        }
      } else document.getElementById("provider-model").value = "";
      renderModelPresetControls();
    }

    function changeModelThinking(event) {
      if (event.type !== "change") return;
      const preset = settingsState?.modelPresets?.find(p => p.model === document.getElementById("provider-preset").value);
      if (!preset) return;
      const enabled = !preset.canDisableThinking || document.getElementById("provider-thinking").value === "on";
      document.getElementById("provider-model").value = enabled ? preset.variants[document.getElementById("provider-effort").value] : preset.model;
      renderModelPresetControls();
    }

    async function addGcableModels() {
      const generation = ++settingsRequestGeneration;
      const button = document.getElementById("gcable-add-models");
      button.disabled = true;
      try {
        if (settingsDirtyDomains.has("profiles")) throw new Error("请先保存当前模型修改，再添加三款模型。");
        const source = settingsState?.profiles?.find(p => p.name === editingProviderName && p.hasApiKey && p.baseURL.replace(/\/+$/u, "") === "https://api.playground.ai.gcable.cc/v1")
          || settingsState?.profiles?.find(p => p.hasApiKey && p.baseURL.replace(/\/+$/u, "") === "https://api.playground.ai.gcable.cc/v1");
        if (!source) throw new Error("请先选择 Gcable 预设，填写 API Key 并保存，再添加三款模型。");
        const res = await fetch("/api/settings/gcable-models", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedRevision: settingsState.revision, sourceProfile: source.name }) });
        const data = await res.json();
        if (generation !== settingsRequestGeneration) return;
        if (!res.ok) throw new Error(data.error || "添加模型失败");
        settingsState = data.settings;
        renderSettingsPreservingDirty();
        showSettingsMessage("Gcable-Pro、Gcable-Plus、Gcable-Max 已添加。选择配置后可调整思考模式和强度，再切换使用。", "success");
      } catch (error) { if (generation === settingsRequestGeneration) showSettingsMessage(error.message, "error"); }
      finally { button.disabled = false; }
    }

    async function refreshSettingsState() {
      const generation = ++settingsRequestGeneration;
      const res = await fetch("/api/settings");
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "刷新设置失败");
      if (generation !== settingsRequestGeneration) return false;
      settingsState = data;
      renderSettingsPreservingDirty();
      fileRoots = [];
      resolvedPathCache.clear();
      currentFilePath = "";
      await ensureFileRoots(true);
      if (document.getElementById("file-viewer").classList.contains("visible")) await openFileDirectory("", false);
      await loadPersonas();
      await updateStatus();
      return true;
    }

    function settingsText(id) { return document.getElementById(id).value.trim(); }
    function settingsNumber(id) { return Number(document.getElementById(id).value); }
    function settingsChecked(id) { return document.getElementById(id).checked; }
    function readSettingsDomain(domainId) {
      if (domainId === "common") return {
        maxIterations: settingsNumber("setting-max-iterations"), maxCanvasTokens: settingsNumber("setting-max-canvas-tokens"), defaultSupervisorRules: document.getElementById("setting-supervisor-rules").value, worker: { enabled: settingsChecked("setting-worker-enabled"), target: settingsText("setting-worker-target") },
        orgMode: settingsChecked("setting-org-mode"), yoloMode: settingsChecked("setting-yolo-mode"), supervisorEnabled: settingsChecked("setting-supervisor-enabled"),
        supervisorProfile: settingsText("setting-supervisor-profile"), curatorProfile: settingsText("setting-curator-profile"), consolidationProfile: settingsText("setting-consolidation-profile"),
        oracleProfile: settingsText("setting-oracle-profile"), visionProfile: settingsState.domains.common.visionProfile || "", imageProfile: settingsText("setting-image-profile"), videoProfile: settingsText("setting-video-profile"),
        autoRename: settingsChecked("setting-auto-rename"), renameProfile: settingsText("setting-rename-profile"), pinRenderMode: settingsText("setting-pin-render-mode"), pinRenderInterval: settingsNumber("setting-pin-render-interval"),
      };
      if (domainId === "mcp") return window.McpSettings.collect();
      if (domainId === "wire") return { sources: JSON.parse(document.getElementById("setting-wire-sources").value) };
      if (domainId === "animas") return { defaultAnima: settingsText("setting-anima-default") };
      if (domainId === "nous") return { enabled: settingsChecked("setting-nous-enabled"), autoTriggerThreshold: settingsNumber("setting-nous-threshold"), cooldownMinutes: settingsNumber("setting-nous-cooldown"), profile: settingsText("setting-nous-profile") };
      if (domainId === "tts") return { enabled: settingsChecked("setting-tts-enabled"), voice: settingsText("setting-tts-voice"), language: settingsText("setting-tts-language"), rate: settingsNumber("setting-tts-rate") };
      if (domainId === "asr") return { provider: settingsText("setting-asr-provider"), language: settingsText("setting-asr-language"), endpoint: settingsText("setting-asr-endpoint"), apiKey: document.getElementById("setting-asr-api-key").value.trim(), clearCredential: settingsChecked("setting-asr-clear-key") };
      if (domainId === "shell") return { defaultShell: settingsText("setting-shell-default"), initializationScript: document.getElementById("setting-shell-init").value, developerMode: settingsState.domains.shell?.developerMode === true };
      if (domainId === "relay") return { enabled: settingsChecked("setting-relay-enabled"), url: settingsText("setting-relay-url"), accessToken: document.getElementById("setting-relay-token").value.trim(), clearCredential: settingsChecked("setting-relay-clear-token") };
      if (domainId === "update") return { channel: settingsText("setting-update-channel"), autoCheck: settingsChecked("setting-update-check"), autoDownload: settingsChecked("setting-update-download") };
      throw new Error(`未知 Settings domain: ${domainId}`);
    }

    async function saveSettingsDomain(domainId) {
      const generation = ++settingsRequestGeneration;
      const expectedRevision = settingsState.revision;
      try {
        const res = await fetch(`/api/settings/domains/${encodeURIComponent(domainId)}`, {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedRevision, value: readSettingsDomain(domainId) }),
        });
        const data = await res.json();
        if (generation !== settingsRequestGeneration) return;
        if (!res.ok) {
          if (res.status === 409 && data.settings) settingsState = data.settings;
          throw new Error(data.error || "保存失败");
        }
        settingsState = data.settings;
        settingsDirtyDomains.delete(domainId);
        renderSettingsPreservingDirty();
        showSettingsMessage(`${domainId} 设置已保存。`, "success");
      } catch (error) {
        if (generation === settingsRequestGeneration) showSettingsMessage(error.message, "error");
      }
    }

    async function saveDeveloperMode(control) {
      const enabled = control.checked;
      const shell = settingsState.domains.shell || {};
      const generation = ++settingsRequestGeneration;
      try {
        const res = await fetch("/api/settings/domains/shell", {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedRevision: settingsState.revision, value: { defaultShell: shell.defaultShell || "auto", initializationScript: shell.initializationScript || "", developerMode: enabled } }),
        });
        const data = await res.json();
        if (generation !== settingsRequestGeneration) return;
        if (!res.ok) {
          if (res.status === 409 && data.settings) settingsState = data.settings;
          throw new Error(data.error || "保存失败");
        }
        settingsState = data.settings;
        showSettingsMessage(enabled ? "开发模式已开启：命令将以你的身份运行。" : "开发模式已关闭：命令回到隔离环境。", "success");
      } catch (error) {
        control.checked = settingsState.domains.shell?.developerMode === true;
        if (generation === settingsRequestGeneration) showSettingsMessage(error.message, "error");
      }
    }

    async function chooseSettingsDirectory(targetId) {
      if (typeof window.electronAPI?.selectDirectory !== "function") throw new Error("原生目录选择仅在桌面应用可用");
      const result = await window.electronAPI.selectDirectory({ title: "选择 RainyDays 设置目录" });
      if (!result?.canceled && result?.path) document.getElementById(targetId).value = result.path;
    }

    async function exportSettingsBundle() {
      const response = await fetch("/api/settings/export");
      if (!response.ok) throw new Error("设置导出失败");
      const blob = await response.blob();
      const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = "rainydays-settings.json"; link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }

    async function importSettingsBundle(event) {
      const file = event.target.files?.[0]; event.target.value = "";
      if (!file) return;
      try {
        if (file.size > 1024 * 1024) throw new Error("设置文件超过 1MB");
        const bundle = JSON.parse(await file.text());
        const generation = ++settingsRequestGeneration;
        const response = await fetch("/api/settings/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedRevision: settingsState.revision, bundle }) });
        const data = await response.json();
        if (generation !== settingsRequestGeneration) return;
        if (!response.ok) throw new Error(data.error || "设置导入失败");
        settingsState = data.settings;
        settingsDirtyDomains.clear();
        renderSettings();
        showSettingsMessage("设置已导入；敏感凭据保持本机原值。", "success");
      } catch (error) { showSettingsMessage(error.message, "error"); }
    }

    async function saveGeneralSettings() {
      const generation = ++settingsRequestGeneration;
      try {
        const body = {
          expectedRevision: settingsState.revision,
          defaultProfile: document.getElementById("setting-default-profile").value,
          defaultPersona: document.getElementById("setting-default-persona").value,
          workspaceRoot: document.getElementById("setting-workspace-root").value.trim(),
          departmentDataRoot: document.getElementById("setting-department-root").value.trim(),
          departmentEnabled: document.getElementById("setting-department-enabled").checked,
          outputDir: document.getElementById("setting-output-dir").value.trim(),
          common: readSettingsDomain("common"),
        };
        const res = await fetch("/api/settings/general", { method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body) });
        const data = await res.json();
        if (generation !== settingsRequestGeneration) return;
        if (!res.ok) {
          if (res.status === 409 && data.settings) settingsState = data.settings;
          throw new Error(data.error || "保存失败");
        }
        settingsState = data.settings;
        settingsDirtyDomains.delete("common");
        renderSettingsPreservingDirty();
        fileRoots = [];
        resolvedPathCache.clear();
        currentFilePath = "";
        await ensureFileRoots(true);
        await loadPersonas();
        await updateStatus();
        const unavailable = fileRoots.filter(root => !root.available && !root.name.includes("未启用"));
        showSettingsMessage(unavailable.length ? `设置已保存。${unavailable.map(root => root.name).join("、")}不可用；请检查网络和目录权限，或重新选择本地目录。` : "通用设置已保存。", unavailable.length ? "error" : "success");
      } catch (err) {
        if (generation === settingsRequestGeneration) showSettingsMessage(filePathErrorMessage(err.message), "error");
      }
    }

    async function saveProvider() {
      const generation = ++settingsRequestGeneration;
      try {
        const name = document.getElementById("provider-name").value.trim();
        if (!name) throw new Error("请填写配置名称");
        const body = {
          expectedRevision: settingsState.revision,
          model: document.getElementById("provider-model").value.trim(),
          baseURL: document.getElementById("provider-base-url").value.trim(),
          providerType: document.getElementById("provider-type").value,
          codexTransport: document.getElementById("provider-codex-transport").value,
          proxy: document.getElementById("provider-proxy").value.trim(),
          stripImages: document.getElementById("provider-strip-images").checked,
          knowledgeMaxCount: Number(document.getElementById("provider-knowledge-max").value),
          contextWindowTokens: Number(document.getElementById("provider-context-window").value),
          outputReserveTokens: Number(document.getElementById("provider-output-reserve").value),
          personaProfileBindings: JSON.parse(document.getElementById("provider-persona-bindings").value || "{}"),
          apiKey: document.getElementById("provider-api-key").value.trim(),
        };
        const res = await fetch(`/api/settings/providers/${encodeURIComponent(name)}`, { method:"PUT", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body) });
        const data = await res.json();
        if (generation !== settingsRequestGeneration) return;
        if (!res.ok) {
          if (res.status === 409 && data.settings) settingsState = data.settings;
          throw new Error(data.error || "保存失败");
        }
        editingProviderName = name;
        settingsState = data.settings;
        settingsDirtyDomains.delete("profiles");
        renderSettingsPreservingDirty();
        await updateStatus();
        showSettingsMessage(`配置 ${name} 已保存，可以检测连接。`, "success");
      } catch (err) {
        if (generation === settingsRequestGeneration) showSettingsMessage(err.message, "error");
      }
    }

    async function switchCurrentProvider() {
      if (!editingProviderName) return;
      const generation = ++settingsRequestGeneration;
      try {
        const res = await fetch("/api/providers/switch", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({name:editingProviderName}) });
        const data = await res.json();
        if (generation !== settingsRequestGeneration) return;
        if (!res.ok) throw new Error(data.error || "切换失败");
        await refreshSettingsState();
        showSettingsMessage(`已切换到 ${editingProviderName}。`, "success");
      } catch (err) {
        if (generation === settingsRequestGeneration) showSettingsMessage(err.message, "error");
      }
    }

    async function testCurrentProvider() {
      const resultEl = document.getElementById("provider-test-result");
      if (!editingProviderName || settingsDirtyDomains.has("profiles")) { resultEl.textContent = "请先保存当前修改，再检测连接。"; return; }
      const generation = ++providerTestGeneration;
      const button = document.getElementById("provider-test-btn");
      button.disabled = true;
      resultEl.textContent = "正在检测连接…";
      resultEl.className = "";
      try {
        const response = await fetch("/api/providers/test", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: editingProviderName }), signal: AbortSignal.timeout(20_000) });
        const result = await response.json();
        if (generation !== providerTestGeneration) return;
        resultEl.textContent = result.message || result.error || "检测失败，请检查网络后重试。";
        resultEl.className = result.ok ? "success" : "error";
        resultEl.scrollIntoView({ block: "nearest" });
      } catch {
        if (generation === providerTestGeneration) { resultEl.textContent = "连接失败或超时，请检查网络后重试。"; resultEl.className = "error"; }
      } finally { if (generation === providerTestGeneration) button.disabled = false; }
    }

    async function deleteCurrentProvider() {
      if (!editingProviderName || !confirm(`确认删除 Provider ${editingProviderName}？`)) return;
      const generation = ++settingsRequestGeneration;
      try {
        const res = await fetch(`/api/settings/providers/${encodeURIComponent(editingProviderName)}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedRevision: settingsState.revision }),
        });
        const data = await res.json();
        if (generation !== settingsRequestGeneration) return;
        if (!res.ok) throw new Error(data.error || "删除失败");
        editingProviderName = null;
        settingsDirtyDomains.delete("profiles");
        await refreshSettingsState();
        showSettingsMessage("Provider 已删除。", "success");
      } catch (err) {
        if (generation === settingsRequestGeneration) showSettingsMessage(err.message, "error");
      }
    }

    function desktopSessionState(sessionId) {
      return desktopState.sessions.find(session => session.id === sessionId) || { unread: 0, status: "idle" };
    }

    function applyDesktopState(next, reconcileNotifications = false) {
      if (!next || next.schemaVersion !== 1 || !Array.isArray(next.sessions) || !Array.isArray(next.notifications)) return;
      const unseen = next.notifications.filter(notification => notification?.unread && typeof notification.id === "string" && !handledDesktopNotificationIds.has(notification.id));
      for (const notification of next.notifications) if (typeof notification?.id === "string") handledDesktopNotificationIds.add(notification.id);
      while (handledDesktopNotificationIds.size > 1000) handledDesktopNotificationIds.delete(handledDesktopNotificationIds.values().next().value);
      desktopState = next;
      document.title = next.unread > 0 ? `(${next.unread}) ${baseDocumentTitle}` : baseDocumentTitle;
      document.querySelectorAll(".session-item[data-session-id]").forEach(item => {
        const state = desktopSessionState(item.dataset.sessionId);
        const badge = item.querySelector(".session-badge");
        if (badge) { badge.textContent = String(state.unread || 0); badge.hidden = !state.unread; }
        const status = item.querySelector(".session-state");
        if (status) {
          status.textContent = state.status === "running" ? "运行中" : state.status === "error" ? "错误" : "";
          status.classList.toggle("error", state.status === "error");
        }
      });
      refreshRunControls();
      if (typeof window.electronAPI?.updateTrayState === "function") {
        void window.electronAPI.updateTrayState({
          unread: Number(next.unread) || 0,
          running: Number(next.running) || 0,
          errors: Number(next.errors) || 0,
          firstUnreadSessionId: typeof next.firstUnreadSessionId === "string" ? next.firstUnreadSessionId : null,
        }).catch(() => undefined);
      }
      if (reconcileNotifications) for (const notification of unseen.slice(0, 5)) showDesktopNotification(notification);
    }

    async function loadDesktopState() {
      const response = await fetch("/api/desktop/state");
      const state = await response.json();
      if (!response.ok) throw new Error(state.error || "桌面通知状态加载失败");
      applyDesktopState(state);
      return state;
    }

    async function markSessionNotificationsRead(sessionId) {
      const response = await fetch(`/api/desktop/sessions/${encodeURIComponent(sessionId)}/read`, {
        method: "POST",
        headers: sessionHeaders(sessionId),
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "通知确认失败");
    }

    function consumeDesktopNotification(notification) {
      if (!notification || typeof notification.id !== "string" || handledDesktopNotificationIds.has(notification.id)) return;
      handledDesktopNotificationIds.add(notification.id);
      showDesktopNotification(notification);
    }

    function showDesktopNotification(notification) {
      if (!notification || typeof notification.id !== "string" || typeof notification.sessionId !== "string") return;
      if (notification.sessionId === currentSessionId && !document.hidden && document.hasFocus()) {
        void markSessionNotificationsRead(notification.sessionId).catch(() => undefined);
        return;
      }
      if (typeof window.electronAPI?.notify !== "function") return;
      const plain = value => String(value || "").replace(/[\u0000-\u001f\u007f]+/gu, " ").trim();
      void window.electronAPI.notify({
        id: notification.id,
        title: plain(notification.title).slice(0, 80) || "RainyDays",
        body: plain(notification.body).slice(0, 240) || "有新的后台消息",
        sessionId: notification.sessionId,
        targetTab: ["session", "terminal", "file"].includes(notification.targetTab) ? notification.targetTab : "session",
      }).catch(() => undefined);
    }

    function queueDesktopNavigation(target) {
      if (!desktopNavigationReady) {
        pendingDesktopNavigationTargets.splice(0, pendingDesktopNavigationTargets.length, target);
        return;
      }
      void navigateDesktopTarget(target).catch(() => undefined);
    }

    function navigateDesktopTarget(target) {
      desktopNavigationQueue = desktopNavigationQueue.catch(() => undefined).then(async () => {
        if (!target || typeof target.sessionId !== "string") return;
        if (!knownSessions.some(session => session.id === target.sessionId)) await loadSessions();
        if (!knownSessions.some(session => session.id === target.sessionId)) return;
        await selectSession(target.sessionId);
        if (target.targetTab === "terminal") await toggleTerminal(true);
        else if (target.targetTab === "file") await toggleFileViewer(true);
      });
      return desktopNavigationQueue;
    }

    function connectDesktopEvents() {
      desktopEvents?.close();
      desktopEvents = new EventSource("/api/desktop/events");
      desktopEvents.onmessage = event => {
        try {
          const message = JSON.parse(event.data);
          if (message.type === "state") applyDesktopState(message.state, true);
          else if (message.type === "notification") consumeDesktopNotification(message.notification);
        } catch { /* malformed desktop event is ignored */ }
      };
    }

    async function init() {
      renderWelcomeState();
      const initialSelectionGeneration = sessionSelectionGeneration;
      if (typeof window.electronAPI?.onNotificationClicked === "function") {
        removeDesktopNotificationClick = window.electronAPI.onNotificationClicked(queueDesktopNavigation);
      }
      await loadPersonas();
      try { await loadSettingsRuntimeState(); }
      catch (error) { console.warn("Settings runtime state unavailable:", error); }
      await loadSessions();
      try { await loadDesktopState(); }
      catch (error) { console.warn("Desktop notification state unavailable:", error); }
      connectDesktopEvents();
      await loadWorkbenchLayout();
      const restoredSession = activeWorkbenchTab()?.kind === "session" ? activeWorkbenchTab().sessionId : null;
      const sessionToRestore = knownSessions.some(session => session.id === restoredSession) ? restoredSession : currentSessionId;
      if (sessionToRestore && sessionSelectionGeneration === initialSelectionGeneration && pendingDesktopNavigationTargets.length === 0) {
        await selectSession(sessionToRestore, true);
      }
      desktopNavigationReady = true;
      for (const target of pendingDesktopNavigationTargets.splice(0)) queueDesktopNavigation(target);
      await updateStatus();
      setInterval(updateStatus, 5000);
    }
    /* Built-in specialists. Personas the user adds stay in the everyday group. */
    const SPECIALIST_PERSONAS = new Set(["default", "architect", "debugger", "explorer", "overseer", "planner", "playbook", "prompt-designer", "quick-fix", "reviewer", "routine", "sentinel", "skill-crafter"]);
    async function loadPersonas() {
      const res = await fetch("/api/personas"); const data = await res.json();
      const option = p => `<option value="${escapeHtml(p.name)}">${escapeHtml(p.displayName)}</option>`;
      const everyday = data.personas.filter(p => !SPECIALIST_PERSONAS.has(p.name)).sort((a, b) => Number(b.name === "general") - Number(a.name === "general"));
      const specialist = data.personas.filter(p => SPECIALIST_PERSONAS.has(p.name));
      personaSelect.innerHTML = `<optgroup label="常用">${everyday.map(option).join("")}</optgroup>${specialist.length ? `<optgroup label="专门用途">${specialist.map(option).join("")}</optgroup>` : ""}`;
      if (data.current) { personaSelect.value = data.current; showPersonaInfo(data.personas.find(p => p.name === data.current)); }
    }
    function showPersonaInfo(p) {
      if (!p) { personaInfo.hidden = true; personaInfo.replaceChildren(); return; }
      document.getElementById("composer-persona").textContent = p.displayName;
      personaInfo.hidden = false;
      const mode = document.createTextNode("模式: ");
      const name = document.createElement("strong");
      name.textContent = p.displayName;
      const description = document.createTextNode(` · ${p.description} · 工具: `);
      const tools = document.createElement("span");
      tools.className = "tools";
      tools.textContent = `${p.tools.length}个`;
      personaInfo.replaceChildren(mode, name, description, tools);
    }
    async function switchPersona() {
      const name = personaSelect.value; if (!name) return;
      await fetch("/api/switch-persona", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
      await loadSessions(); updateStatus();
    }

    async function loadSessions() {
      const res = await fetch("/api/sessions"); const data = await res.json();
      knownSessions = data.sessions || [];
      currentSessionId = data.current;
      refreshRunControls();
      refreshQuestionForCurrentSession();
      sessionListEl.replaceChildren();
      if (!data.sessions || data.sessions.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-sessions";
        empty.append("还没有对话", document.createElement("br"), "点击上方开始");
        sessionListEl.appendChild(empty);
        return;
      }
      for (const session of data.sessions) {
        const wrapper = document.createElement("div");
        wrapper.className = "session-row";
        const item = document.createElement("button");
        item.type = "button";
        item.className = `session-item ${session.id === currentSessionId ? "active" : ""}`;
        item.dataset.action = "select-session";
        item.dataset.sessionId = session.id;
        const icon = document.createElement("span");
        icon.className = "icon";
        icon.appendChild(createUiIcon("chat"));
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = session.title;
        const sessionState = desktopSessionState(session.id);
        const status = document.createElement("span");
        status.className = `session-state ${sessionState.status === "error" ? "error" : ""}`;
        status.textContent = sessionState.status === "running" ? "运行中" : sessionState.status === "error" ? "错误" : "";
        const badge = document.createElement("span");
        badge.className = "session-badge";
        badge.textContent = String(sessionState.unread || 0);
        badge.hidden = !sessionState.unread;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "session-delete";
        remove.dataset.action = "delete-session";
        remove.dataset.sessionId = session.id;
        remove.setAttribute("aria-label", `删除对话 ${session.title}`);
        remove.appendChild(createUiIcon("trash"));
        item.append(icon, name, status, badge);
        wrapper.append(item, remove);
        sessionListEl.appendChild(wrapper);
      }
    }
    async function newChat() {
      sessionSelectionGeneration += 1;
      const res = await fetch("/api/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) }); const data = await res.json();
      if (data.session) {
        currentSessionId = data.session.id; currentTitleEl.textContent = data.session.title; messagesEl.innerHTML = ""; restoreDraft(data.session.id);
        renderDocumentOutputs([]);
        renderWelcomeState();
        taskPanel.open = false;
        renderTasks([]);
        subagentPanel.classList.remove("visible"); subagentListEl.replaceChildren(); stopSubagentPolling();
        refreshRunControls(); refreshQuestionForCurrentSession(); await loadSessions(); await loadPins(); await loadAttachmentDrafts(data.session.id);
        if (workbenchLayout) await ensureWorkbenchTab({ id: workbenchId("tab"), kind: "session", title: data.session.title, sessionId: data.session.id });
        inputEl.focus(); updateStatus();
      }
    }
    function selectSession(id, fromWorkbench = false) {
      const generation = ++sessionSelectionGeneration;
      sessionSelectionQueue = sessionSelectionQueue.catch(() => undefined).then(() => selectSessionNow(id, fromWorkbench, generation));
      return sessionSelectionQueue;
    }
    async function selectSessionNow(id, fromWorkbench, generation) {
      if (generation !== sessionSelectionGeneration) return;
      const res = await fetch(`/api/sessions/${id}/select`, { method: "POST" });
      const data = await res.json();
      if (generation !== sessionSelectionGeneration) return;
      if (!res.ok && data.code !== "SESSION_PERSONA_CHANGED") { addSystemMessage(data.error || "打开对话失败，请重试。"); return; }
      if (!data.session) return;
      if (data.code === "SESSION_PERSONA_CHANGED") unavailableSessionIds.add(id); else unavailableSessionIds.delete(id);
      if (typeof data.autoApprove === "boolean") sessionAutoApproveBySession.set(id, data.autoApprove);
      const sessionChanged = currentSessionId !== id;
      currentSessionId = id;
      if (sessionChanged) {
        taskPanel.open = false;
        renderTasks([]);
      }
      currentTitleEl.textContent = data.session.title; renderAutoApproveToggle(); refreshRunControls(); refreshQuestionForCurrentSession(); restoreDraft(id);
      renderDocumentOutputs([]);
      if (data.persona && personaSelect.value !== data.persona) {
        personaSelect.value = data.persona;
        const pres = await fetch("/api/personas"); const pdata = await pres.json();
        if (generation !== sessionSelectionGeneration) return;
        showPersonaInfo(pdata.personas.find(p => p.name === data.persona));
      }
      const mres = await fetch(`/api/sessions/${id}/messages`, { headers: sessionHeaders(id) }); const mdata = await mres.json();
      if (generation !== sessionSelectionGeneration) return;
      messagesEl.innerHTML = "";
      renderDocumentOutputs(mdata.outputs || [], "", mdata.research);
      renderCheckpointNotice(mdata.checkpoint);
      const savedToolCalls = new Map();
      for (const msg of mdata.messages) {
        if (msg.role === "user") addMessage("user", msg.content, msg.id, msg.attachments);
        else if (msg.role === "assistant") {
          savedToolCalls.clear();
          try { for (const call of (Array.isArray(msg.tool_calls) ? msg.tool_calls : JSON.parse(msg.tool_calls || "[]"))) savedToolCalls.set(call.id, call.function.name); } catch { /* Older malformed calls are not change receipts. */ }
          if (msg.content) addMessage("assistant", msg.content, msg.id);
        } else if (msg.role === "tool" && ["edit_files", "undo_edits"].includes(savedToolCalls.get(msg.tool_call_id))) {
          savedToolCalls.delete(msg.tool_call_id);
          try {
            const outcome = JSON.parse(msg.content), receipt = JSON.parse(outcome.content);
            if (!outcome.truncated && isCodeChanges(receipt)) renderCodeChanges(addMessage("assistant", "").querySelector(".bubble"), receipt);
          } catch { /* Other historical tool text stays in its original record. */ }
        }
      }
      const liveResponse = activeRunsBySession.get(id)?.messageEl;
      if (liveResponse) messagesEl.appendChild(liveResponse);
      renderWelcomeState();
      if (unavailableSessionIds.has(id)) {
        const notice = document.createElement("div"); notice.className = "session-upgrade-message";
        const text = document.createElement("p"); text.textContent = "助手能力已更新。旧对话保持只读，继续时会创建保留资料和对话的副本。";
        const button = document.createElement("button"); button.className = "msg-action-btn"; button.dataset.action = "continue-updated-session"; button.textContent = "使用新版助手继续";
        notice.append(text, button); messagesEl.appendChild(notice);
        attachmentDrafts = []; renderAttachmentDrafts(); pinArea.classList.remove("visible"); taskPanel.classList.remove("visible");
        subagentPanel.classList.remove("visible"); subagentListEl.replaceChildren(); stopSubagentPolling();
        if (!fromWorkbench && workbenchLayout) await ensureWorkbenchTab({ id: workbenchId("tab"), kind: "session", title: data.session.title, sessionId: id });
        return;
      }
      if (generation !== sessionSelectionGeneration || currentSessionId !== id) return;
      if (!document.hidden && document.hasFocus()) await markSessionNotificationsRead(id).catch(() => undefined);
      if (generation !== sessionSelectionGeneration || currentSessionId !== id) return;
      await loadSessions();
      if (generation !== sessionSelectionGeneration) return;
      await loadPins();
      if (generation !== sessionSelectionGeneration) return;
      await loadAttachmentDrafts(id);
      if (generation !== sessionSelectionGeneration) return;
      await loadSessionTasks(id);
      if (generation !== sessionSelectionGeneration) return;
      await loadSessionSubagents(id);
      if (generation !== sessionSelectionGeneration) return;
      updateStatus();
      if (!fromWorkbench && workbenchLayout) {
        await ensureWorkbenchTab({ id: workbenchId("tab"), kind: "session", title: data.session.title, sessionId: id });
      }
    }
    async function deleteSession(id) {
      const response = await fetch(`/api/sessions/${id}`, { method: "DELETE" });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        if (currentSessionId === id) addSystemMessage("⚠️ " + (error.error || "删除对话失败"));
        return;
      }
      activeRunsBySession.delete(id);
      runOutcomesBySession.delete(id);
      questionsBySession.delete(id);
      for (const upload of attachmentUploads.values()) if (upload.sessionId === id) upload.xhr.abort();
      knownSessions = knownSessions.filter(session => session.id !== id);
      if (currentSessionId === id) renderDocumentOutputs([]);
      if (currentSessionId === id) { currentSessionId = null; attachmentDrafts = []; renderAttachmentDrafts(); currentTitleEl.textContent = "未选择对话"; messagesEl.innerHTML = '<div class="msg msg-assistant"><div class="bubble">对话已删除。</div></div>'; subagentPanel.classList.remove("visible"); subagentListEl.replaceChildren(); stopSubagentPolling(); refreshRunControls(); refreshQuestionForCurrentSession(); }
      if (knownSessions.length === 0) {
        const created = await fetch("/api/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        if (!created.ok) throw new Error("删除最后 Session 后无法创建工作台回退会话");
        await loadSessions();
      }
      await removeSessionWorkbenchTabs(id);
      await loadSessions();
    }

    function isSessionRunning(sessionId = currentSessionId) {
      return Boolean(sessionId && (activeRunsBySession.has(sessionId) || desktopSessionState(sessionId).status === "running"));
    }
    function syncMission() {
      window.MissionPanel?.sync({
        sessionId: currentSessionId, running: isSessionRunning(), hold: questionsBySession.has(currentSessionId),
        outcome: runOutcomesBySession.get(currentSessionId) ?? (desktopSessionState(currentSessionId).status === "error" ? "failed" : null),
        tasks: missionTasks,
        rowState: id => questionsBySession.has(id) ? "hold" : isSessionRunning(id) ? "run" : null,
      });
    }
    function refreshRunControls() {
      const running = isSessionRunning();
      for (const button of messagesEl.querySelectorAll('[data-action="undo-code-change"]')) button.disabled = running || button.dataset.undone === "true" || unavailableSessionIds.has(currentSessionId);
      const cancel = document.getElementById("cancel-run");
      const localRun = activeRunsBySession.get(currentSessionId);
      // A14：本窗口的运行中可追加文字指令；其他窗口的运行仍只读。
      submitBtn.disabled = (running && !(localRun?.runId && !localRun.cancelling)) || unavailableSessionIds.has(currentSessionId);
      cancel.hidden = !localRun;
      cancel.disabled = Boolean(localRun?.cancelling);
      submitBtn.setAttribute("aria-label", localRun ? "追加指令" : "发送");
      submitBtn.title = localRun ? "追加到当前任务，下一步生效" : "";
      syncMission();
      statusDot.className = running ? "status-dot busy" : "status-dot";
      statusDot.classList.toggle("danger", !running && modelConfigured === false);
      refreshStatusText();
      refreshWorkbenchTabStatus();
    }
    function refreshStatusText() {
      const next = activeRunsBySession.get(currentSessionId)?.cancelling ? "正在停止..." : isSessionRunning() ? "思考中..." : unavailableSessionIds.has(currentSessionId) ? "旧对话只读" : modelConfigured === false ? "未连接模型" : desktopSessionState(currentSessionId).status === "error" ? "本次未完成" : "就绪";
      if (statusText.textContent !== next) statusText.textContent = next;
    }
    function beginSessionRun(sessionId) {
      // 幂等键：同一消息的双击或网络重放由服务端按 clientRequestId 去重（见 /api/chat）。
      const token = { controller: new AbortController(), runId: null, cancelling: false, bubble: null, clientRequestId: (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`) };
      runOutcomesBySession.delete(sessionId);
      activeRunsBySession.set(sessionId, token);
      refreshRunControls();
      return token;
    }
    function finishSessionRun(sessionId, token) {
      if (activeRunsBySession.get(sessionId) === token) {
        activeRunsBySession.delete(sessionId);
        runOutcomesBySession.set(sessionId, token.outcome || (token.cancelConfirmed ? "cancelled" : "unknown"));
      }
      refreshRunControls();
    }
    function showRunNotice(token, text) {
      if (!token?.bubble) return;
      token.bubble.querySelector(".typing")?.remove();
      let note = token.bubble.querySelector(".run-status-note");
      if (!note) { note = document.createElement("p"); note.className = "run-status-note"; }
      token.bubble.appendChild(note);
      note.textContent = text;
    }
    async function cancelSessionRun(sessionId = currentSessionId) {
      const token = sessionId ? activeRunsBySession.get(sessionId) : null;
      if (!token || token.cancelling) return false;
      token.cancelling = true;
      refreshRunControls();
      showRunNotice(token, "正在停止，已生成的内容和文件会保留。");
      try {
        if (token.runId) {
          const response = await fetch("/api/chat/cancel", {
            method: "POST",
            headers: sessionHeaders(sessionId, true),
            body: JSON.stringify({ sessionId, runId: token.runId }),
            signal: AbortSignal.timeout(6000),
          });
          token.cancelConfirmed = response.ok || token.outcome === "cancelled";
        }
      } catch {
        token.cancelConfirmed = token.outcome === "cancelled";
      } finally {
        showRunNotice(token, token.cancelConfirmed ? "已中断，已生成的内容和文件已保留。" : "连接已中断，停止结果尚未确认。请检查任务和成果。");
        token.controller.abort(new DOMException("Run cancelled by the local user", "AbortError"));
      }
      return true;
    }
    function sendMessage(text) { inputEl.value = text; formEl.requestSubmit(); }
    function sendSlashMessage(text) { if (!currentSessionId) newChat().then(() => sendMessage(text)); else sendMessage(text); }

    function attachmentSize(bytes) {
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
      return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
    }

    function attachmentContentUrl(sessionId, attachmentId) {
      return `/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}/content?sessionId=${encodeURIComponent(sessionId)}`;
    }

    function renderAttachmentDrafts() {
      attachmentDraftListEl.replaceChildren();
      const sessionId = currentSessionId;
      if (!sessionId) return;
      for (const attachment of attachmentDrafts) {
        const chip = document.createElement("div");
        chip.className = `attachment-chip ${attachment.state}`;
        if (attachment.kind === "image" && attachment.state === "ready") {
          const image = document.createElement("img");
          image.className = "attachment-thumb";
          image.alt = "";
          image.src = attachmentContentUrl(sessionId, attachment.id);
          chip.appendChild(image);
        } else {
          const icon = document.createElement("span");
          icon.className = "attachment-icon";
          icon.appendChild(createUiIcon(attachment.kind === "image" ? "image" : "file"));
          chip.appendChild(icon);
        }
        const copy = document.createElement("div");
        copy.className = "attachment-copy";
        const name = document.createElement("div");
        name.className = "attachment-name";
        name.title = attachment.name;
        name.textContent = attachment.name;
        const state = document.createElement("div");
        state.className = "attachment-state";
        const upload = attachmentUploads.get(attachment.id);
        const labels = {
          uploading: `上传中 ${upload?.progress ?? 0}%`,
          ready: `已就绪 · ${attachmentSize(attachment.size)}`,
          failed: `失败 · ${attachment.errorCode || "UPLOAD_FAILED"}`,
          cancelled: "已取消",
        };
        state.textContent = labels[attachment.state] || attachment.state;
        copy.append(name, state);
        if (attachment.state === "uploading") {
          const progress = document.createElement("progress");
          progress.className = "attachment-progress";
          progress.max = 100;
          progress.value = Math.max(0, Math.min(100, upload?.progress ?? 0));
          copy.appendChild(progress);
        }
        chip.appendChild(copy);
        const action = document.createElement("button");
        action.className = "attachment-action";
        action.type = "button";
        action.dataset.attachmentId = attachment.id;
        action.title = attachment.state === "uploading" ? "取消上传" : "移除附件";
        action.setAttribute("aria-label", action.title);
        action.appendChild(createUiIcon(attachment.state === "uploading" ? "stop" : "close"));
        chip.appendChild(action);
        attachmentDraftListEl.appendChild(chip);
      }
    }

    async function loadAttachmentDrafts(sessionId = currentSessionId) {
      const generation = ++attachmentLoadGeneration;
      if (!sessionId) { attachmentDrafts = []; renderAttachmentDrafts(); return; }
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/attachments`, { headers: sessionHeaders(sessionId) });
      if (!response.ok) throw new Error((await response.json()).error || "附件草稿加载失败");
      const data = await response.json();
      if (generation !== attachmentLoadGeneration || currentSessionId !== sessionId) return;
      attachmentDrafts = Array.isArray(data.attachments) ? data.attachments : [];
      renderAttachmentDrafts();
    }

    function uploadReservedAttachment(sessionId, attachment, file) {
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const record = { xhr, sessionId, progress: 0 };
        attachmentUploads.set(attachment.id, record);
        renderAttachmentDrafts();
        xhr.open("PUT", `/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachment.id)}/content`);
        xhr.setRequestHeader("X-RainyDays-Session", sessionId);
        xhr.setRequestHeader("Content-Type", "application/octet-stream");
        xhr.upload.addEventListener("progress", event => {
          if (!event.lengthComputable || attachmentUploads.get(attachment.id) !== record) return;
          record.progress = Math.round((event.loaded / event.total) * 100);
          if (currentSessionId === sessionId) renderAttachmentDrafts();
        });
        xhr.addEventListener("load", () => {
          attachmentUploads.delete(attachment.id);
          let data = {};
          try { data = JSON.parse(xhr.responseText || "{}"); } catch {}
          if (xhr.status >= 200 && xhr.status < 300) resolve(data.attachment);
          else reject(new Error(data.error || `附件上传失败 (${xhr.status})`));
        });
        xhr.addEventListener("error", () => { attachmentUploads.delete(attachment.id); reject(new Error("附件上传网络失败")); });
        xhr.addEventListener("abort", () => { attachmentUploads.delete(attachment.id); reject(new DOMException("附件上传已取消", "AbortError")); });
        xhr.send(file);
      });
    }

    async function queueAttachmentFile(file) {
      if (!(file instanceof File)) throw new TypeError("附件文件无效");
      if (!currentSessionId) await newChat();
      const sessionId = currentSessionId;
      if (!sessionId) throw new Error("无法创建附件 Session");
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/attachments`, {
        method: "POST",
        headers: sessionHeaders(sessionId, true),
        body: JSON.stringify({ name: file.name, mime: file.type || "", size: file.size }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "附件预留失败");
      if (currentSessionId === sessionId) {
        attachmentDrafts.push(data.attachment);
        renderAttachmentDrafts();
      }
      try { await uploadReservedAttachment(sessionId, data.attachment, file); }
      finally { if (currentSessionId === sessionId) await loadAttachmentDrafts(sessionId); }
    }

    async function queueAttachmentFiles(files) {
      if (unavailableSessionIds.has(currentSessionId)) { addSystemMessage("请先使用新版助手继续，再添加资料。"); return; }
      const candidates = [...files].filter(file => file instanceof File);
      if (candidates.length === 0) return;
      const settlements = await Promise.allSettled(candidates.map(queueAttachmentFile));
      for (const settlement of settlements) {
        if (settlement.status === "rejected" && settlement.reason?.name !== "AbortError") {
          addSystemMessage(`⚠️ ${settlement.reason instanceof Error ? settlement.reason.message : String(settlement.reason)}`);
        }
      }
    }

    async function cancelOrRemoveAttachment(attachmentId) {
      const attachment = attachmentDrafts.find(candidate => candidate.id === attachmentId);
      const sessionId = currentSessionId;
      if (!attachment || !sessionId) return;
      if (attachment.state === "uploading") {
        attachmentUploads.get(attachmentId)?.xhr.abort();
        const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}/cancel`, {
          method: "POST", headers: sessionHeaders(sessionId),
        });
        if (!response.ok && response.status !== 409) throw new Error((await response.json()).error || "取消附件失败");
      } else {
        const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/attachments/${encodeURIComponent(attachmentId)}`, {
          method: "DELETE", headers: sessionHeaders(sessionId),
        });
        if (!response.ok) throw new Error((await response.json()).error || "移除附件失败");
      }
      await loadAttachmentDrafts(sessionId);
    }

    attachmentFileInputEl.addEventListener("change", () => {
      const files = attachmentFileInputEl.files ? [...attachmentFileInputEl.files] : [];
      attachmentFileInputEl.value = "";
      void queueAttachmentFiles(files);
    });
    attachmentDraftListEl.addEventListener("click", event => {
      const button = event.target instanceof Element ? event.target.closest("button[data-attachment-id]") : null;
      if (!button) return;
      void cancelOrRemoveAttachment(button.dataset.attachmentId).catch(error => addSystemMessage(`⚠️ ${error.message}`));
    });
    inputEl.addEventListener("paste", event => {
      const clipboardFiles = [...(event.clipboardData?.files ?? [])];
      const images = clipboardFiles.filter(file => file.type === "image/png");
      if (images.length === 0) {
        if (clipboardFiles.some(file => file.type.startsWith("image/"))) addSystemMessage("⚠️ 当前附件安全策略仅支持静态 PNG 图片");
        return;
      }
      event.preventDefault();
      void queueAttachmentFiles(images);
    });

    function resizeMessageInput() {
      inputEl.rows = 1;
    }

    inputEl.addEventListener("input", () => {
      resizeMessageInput();
      const val = inputEl.value;
      historyNavIndex = -1;
      historyDraftBeforeNavigation = val;
      saveDraft(currentSessionId, val);
      if (val.startsWith("/")) showSlashMenu(val.split(/\\s/)[0]); else closeSlashMenu();
    });
    inputEl.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (slashMenu.classList.contains("visible")) {
        if (e.key === "ArrowDown") { e.preventDefault(); slashSelectedIdx = Math.min(slashSelectedIdx + 1, slashMenu.children.length - 1); updateSlashSelection(); }
        else if (e.key === "ArrowUp") { e.preventDefault(); slashSelectedIdx = Math.max(slashSelectedIdx - 1, 0); updateSlashSelection(); }
        else if (e.key === "Tab" || (e.key === "Enter" && slashMenu.children.length > 0)) { const item = slashMenu.children[slashSelectedIdx]; if (item) { e.preventDefault(); inputEl.value = item.dataset.cmd + " "; closeSlashMenu(); inputEl.focus(); } }
        else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeSlashMenu(); }
      }
      if (e.key === "Enter" && !e.shiftKey && !slashMenu.classList.contains("visible")) { e.preventDefault(); formEl.requestSubmit(); }
    });
    inputEl.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (slashMenu.classList.contains("visible")) return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      if (!currentSessionId) return;
      const history = sessionHistory(currentSessionId);
      if (history.length === 0) return;
      const atStart = inputEl.selectionStart === 0 && inputEl.selectionEnd === 0;
      if (e.key === "ArrowUp" && atStart) {
        if (historyNavIndex === -1) {
          historyNavIndex = history.length;
          historyDraftBeforeNavigation = inputEl.value;
        }
        if (historyNavIndex > 0) { historyNavIndex -= 1; inputEl.value = history[historyNavIndex]; e.preventDefault(); resizeMessageInput(); }
      } else if (e.key === "ArrowDown" && historyNavIndex !== -1) {
        if (historyNavIndex < history.length - 1) { historyNavIndex += 1; inputEl.value = history[historyNavIndex]; }
        else { historyNavIndex = -1; inputEl.value = historyDraftBeforeNavigation; }
        e.preventDefault(); resizeMessageInput();
      }
    });
    function updateSlashSelection() {
      slashMenu.querySelectorAll(".slash-item").forEach((el, i) => {
        const selected = i === slashSelectedIdx;
        el.classList.toggle("selected", selected);
        el.setAttribute("aria-selected", String(selected));
      });
      inputEl.setAttribute("aria-activedescendant", `slash-option-${slashSelectedIdx}`);
    }

    function showSteerNote(token, text, state) {
      if (!token?.bubble) return null;
      const note = document.createElement("p");
      note.className = "run-steer-note";
      note.dataset.state = state;
      note.textContent = `${state === "applied" ? "已加入对话" : "已追加，下一步处理"}：${text}`;
      token.bubble.appendChild(note);
      return note;
    }
    async function steerSessionRun(sessionId, token, text) {
      try {
        const response = await fetch("/api/chat/steer", {
          method: "POST",
          headers: sessionHeaders(sessionId, true),
          body: JSON.stringify({ sessionId, runId: token.runId, message: text }),
          signal: AbortSignal.timeout(6000),
        });
        if (!response.ok) { addSystemMessage("当前任务已结束或正在停止，追加内容未送达，请重新发送。"); return false; }
        (token.steerNotes ??= []).push(showSteerNote(token, text, "queued"));
        return true;
      } catch { addSystemMessage("追加内容未送达，请重新发送。"); return false; }
    }

    formEl.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = inputEl.value.trim();
      const readyAttachments = attachmentDrafts.filter(attachment => attachment.state === "ready");
      const steerToken = currentSessionId ? activeRunsBySession.get(currentSessionId) : null;
      if (steerToken) {
        if (!steerToken.runId || steerToken.cancelling || !text) return;
        if (readyAttachments.length > 0 || text.startsWith("/")) { addSystemMessage("任务运行中只能追加文字指令；附件和命令请在任务结束后发送。"); return; }
        const steerSessionId = currentSessionId;
        if (await steerSessionRun(steerSessionId, steerToken, text)) {
          if (currentSessionId === steerSessionId) { inputEl.value = ""; inputEl.rows = 1; saveDraft(steerSessionId, ""); }
          pushSessionHistory(steerSessionId, text);
        }
        return;
      }
      if ((!text && readyAttachments.length === 0) || isSessionRunning()) return;
      if (unavailableSessionIds.has(currentSessionId)) { addSystemMessage("请点击“使用新版助手继续”，在保留资料的副本中开始任务。"); return; }
      if (attachmentDrafts.some(attachment => attachment.state === "uploading")) { addSystemMessage("⚠️ 请等待附件上传完成或取消上传"); return; }
      if (text.startsWith("/") && readyAttachments.length === 0) { const handled = handleSlashCommand(text); if (handled) { inputEl.value = ""; inputEl.rows = 1; closeSlashMenu(); return; } }
      // Keep the text in the composer and go straight to setup instead of sending a request that cannot run.
      if (modelConfigured !== true) {
        const composerSessionId = currentSessionId;
        await updateStatus();
        // The user switched conversation or edited the text while we waited; both drafts stay as they are.
        if (currentSessionId !== composerSessionId || inputEl.value.trim() !== text) return;
        if (modelConfigured === false) { await openModelSettings("先填写密钥并保存，你刚才输入的内容还在。"); return; }
      }
      if (!currentSessionId) await newChat();
      const chatSessionId = currentSessionId;
      if (!chatSessionId || isSessionRunning(chatSessionId)) return;
      // A pending initial restore must not replace the live response created below.
      sessionSelectionGeneration += 1;
      const runToken = beginSessionRun(chatSessionId);
      addMessage("user", text, null, readyAttachments); inputEl.value = ""; inputEl.rows = 1; closeSlashMenu();
      historyNavIndex = -1; historyDraftBeforeNavigation = ""; saveDraft(chatSessionId, ""); pushSessionHistory(chatSessionId, text);
      const assistantEl = addMessage("assistant", ""); const bubbleEl = assistantEl.querySelector(".bubble");
      runToken.bubble = bubbleEl;
      runToken.messageEl = assistantEl;
      let answerEl = document.createElement("div");
      answerEl.className = "run-text-segment";
      let segmentText = "";
      let activeToolGroup = null;
      const renderRunText = text => {
        bubbleEl.querySelector(".typing")?.remove();
        if (answerEl.parentNode !== bubbleEl) bubbleEl.appendChild(answerEl);
        answerEl.innerHTML = renderMarkdown(text);
      };
      const sealCurrentTextSegment = () => {
        if (!segmentText.trim()) return;
        enhanceLocalFileLinks(answerEl, segmentText);
        segmentText = "";
        answerEl = document.createElement("div");
        answerEl.className = "run-text-segment";
      };
      bubbleEl.setAttribute("aria-live", "off");
      bubbleEl.setAttribute("aria-busy", "true");
      responseAnnouncerEl.textContent = "";
      let responseAnnouncementCompleted = false;
      const completeAccessibleResponse = text => {
        if (currentSessionId !== chatSessionId) return;
        if (responseAnnouncementCompleted) return;
        responseAnnouncementCompleted = true;
        bubbleEl.setAttribute("aria-busy", "false");
        queueMicrotask(() => { responseAnnouncerEl.textContent = text || "回复完成"; });
      };
      bubbleEl.innerHTML = '<div class="typing"><span></span><span></span><span></span></div>';
      let streamingStarted = false; let fullText = "";
      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: sessionHeaders(chatSessionId, true),
          body: JSON.stringify({
            sessionId: chatSessionId,
            message: text,
            attachmentIds: readyAttachments.map(attachment => attachment.id),
            clientRequestId: runToken.clientRequestId,
            ...(sessionAutoApproveBySession.has(chatSessionId) ? { autoApprove: sessionAutoApproveBySession.get(chatSessionId) } : {}),
          }),
          signal: runToken.controller.signal,
        });
        if (!response.ok) { const err = await response.json();
          if (err.code === "MODEL_NOT_CONFIGURED") {
            if (currentSessionId !== chatSessionId) saveDraft(chatSessionId, text);
            else if (!inputEl.value.trim()) { inputEl.value = text; saveDraft(chatSessionId, text); }
            void updateStatus();
          }
          bubbleEl.innerHTML = ""; bubbleEl.textContent = err.error || "请求失败"; completeAccessibleResponse(bubbleEl.textContent); return; }
        const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
        while (true) {
          const { done, value } = await reader.read(); if (done) break;
          buffer += decoder.decode(value); const lines = buffer.split("\n"); buffer = lines.pop();
          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const step = JSON.parse(line.slice(6));
            if (step.type === "run_started") {
              if (activeRunsBySession.get(chatSessionId) === runToken && step.sessionId === chatSessionId && typeof step.runId === "string") { runToken.runId = step.runId; refreshRunControls(); }
              continue;
            }
            if (step.type === "ask_user") {
              if (rememberAskQuestion(step, chatSessionId) && currentSessionId === chatSessionId) refreshQuestionForCurrentSession();
              continue;
            }
            if (step.type === "notification") {
              if (currentSessionId !== chatSessionId) continue;
              if (typeof window.electronAPI?.notify === "function") {
                void window.electronAPI.notify({
                  id: `run-${step.runId}`, title: step.title, body: step.body,
                  sessionId: chatSessionId, targetTab: "session",
                }).catch(() => undefined);
              }
              continue;
            }
            if (step.type === "answer_chunk") {
              if (activeToolGroup) activeToolGroup = null;
              streamingStarted = true;
              fullText += step.content;
              segmentText += step.content;
              renderRunText(segmentText);
              if (currentSessionId === chatSessionId) messagesEl.scrollTop = messagesEl.scrollHeight;
            }
            else if (step.type === "answer_retry") {
              // 模型连接中断：撤回本轮已显示的半截文字，同一轮会重新请求，界面不留重复或残缺正文。
              const drop = Math.min(Math.max(0, Number(step.retractChars) || 0), segmentText.length);
              segmentText = segmentText.slice(0, segmentText.length - drop);
              fullText = fullText.slice(0, Math.max(0, fullText.length - drop));
              if (segmentText) renderRunText(segmentText); else answerEl.remove();
              runToken.retried = true;
              showRunNotice(runToken, step.content);
            }
            else if (step.type === "tool_call") {
              bubbleEl.querySelector(".typing")?.remove();
              sealCurrentTextSegment();
              activeToolGroup = addToolCard(bubbleEl, step, activeToolGroup);
              if (currentSessionId === chatSessionId) messagesEl.scrollTop = messagesEl.scrollHeight;
            }
            else if (step.type === "tool_result") {
              updateLastToolCard(bubbleEl, step);
              if (step.toolName === "shell_start" && currentSessionId === chatSessionId && activeTerminalOwnerSessionId === chatSessionId) void loadTerminals();
              if (["create_docx", "create_xlsx"].includes(step.toolName)) void refreshDocumentOutputs(chatSessionId);
              if (step.toolName === "fetch_markdown") void refreshDocumentOutputs(chatSessionId);
            }
            else if (step.type === "steer") {
              const note = runToken.steerNotes?.shift();
              if (note) { note.dataset.state = "applied"; note.textContent = `已加入对话：${step.content}`; } else showSteerNote(runToken, step.content, "applied");
            }
            else if (step.type === "task_created" || step.type === "task_update") { if (currentSessionId === chatSessionId && step.tasks?.length > 0) renderTasks(step.tasks); }
            else if (step.type === "answer_done") {
              if (step.content) {
                if (activeToolGroup) activeToolGroup = null;
                fullText += (fullText ? "\n\n" : "") + step.content;
                segmentText = step.content;
                renderRunText(segmentText);
              }
              if (segmentText) {
                if (currentSessionId === chatSessionId) speakText(segmentText.slice(0, 200));
                enhanceLocalFileLinks(answerEl, segmentText);
              }
              completeAccessibleResponse(fullText || bubbleEl.textContent);
            }
            else if (step.type === "context_notice") {
              if (typeof step.autoApprove === "boolean") { sessionAutoApproveBySession.set(chatSessionId, step.autoApprove); renderAutoApproveToggle(); }
              addSystemMessage(step.content);
            }
            else if (step.type === "run_cancelled") { runToken.outcome = "cancelled"; showRunNotice(runToken, "已中断，已生成的内容和文件已保留。"); completeAccessibleResponse(bubbleEl.textContent); }
            else if (step.type === "run_finished") {
              runToken.outcome = step.outcome;
              if (step.outcome === "partial") showRunNotice(runToken, "部分步骤未完成，请检查工具记录和成果。");
              else if (step.outcome === "incomplete") showRunNotice(runToken, "任务尚未完成，已保存的文件会保留。输入“继续”可校验检查点后续接。");
              else if (step.outcome === "interrupted") showRunNotice(runToken, "已中断，已完成的步骤和文件已保留；是否继续由你决定。");
              else if (step.outcome === "completed" && runToken.retried) showRunNotice(runToken, "模型连接曾中断，已自动重新请求并完成。");
            }
            else if (step.type === "error") { runToken.outcome = "failed"; renderRunText((segmentText ? segmentText + "\n\n" : "") + (step.interrupted ? "" : "执行失败：") + step.content); completeAccessibleResponse(bubbleEl.textContent); }
          }
        }
        if (!runToken.outcome) showRunNotice(runToken, "连接已结束，任务结果尚未确认。请检查已生成的内容和成果。");
      } catch (err) {
        if (runToken.controller.signal.aborted || err?.name === "AbortError") showRunNotice(runToken, runToken.cancelConfirmed || runToken.outcome === "cancelled" ? "已中断，已生成的内容和文件已保留。" : "连接已中断，停止结果尚未确认。请检查任务和成果。");
        else { runToken.outcome = "failed"; showRunNotice(runToken, "连接错误: " + err.message); }
        completeAccessibleResponse(bubbleEl.textContent);
      }
      finally { completeAccessibleResponse(bubbleEl.textContent); finishSessionRun(chatSessionId, runToken); if (currentSessionId === chatSessionId) inputEl.focus(); }
      void refreshDocumentOutputs(chatSessionId);
      await loadSessions(); refreshWorkbenchTabStatus(); await loadPins(); await loadPersonas(); if (currentSessionId === chatSessionId) { await loadAttachmentDrafts(chatSessionId); await loadSessionSubagents(chatSessionId); }
      if (currentSessionId) { const sres = await fetch(`/api/sessions/${currentSessionId}/messages`, { headers: sessionHeaders(currentSessionId) }); const sdata = await sres.json(); if (sdata.session) currentTitleEl.textContent = sdata.session.title; }
      messagesEl.scrollTop = messagesEl.scrollHeight; updateStatus();
    });

    function addMessage(role, content, messageId, attachments = []) {
      messagesEl.querySelector(".welcome-state")?.remove();
      const el = document.createElement("div");
      el.className = `msg msg-${role} message-relative`;
      const bubble = document.createElement("div");
      bubble.className = "bubble";
      if (role === "user") bubble.textContent = content;
      else if (content) bubble.innerHTML = renderMarkdown(content);
      if (Array.isArray(attachments) && attachments.length > 0 && currentSessionId) {
        const list = document.createElement("div");
        list.className = "message-attachments";
        for (const attachment of attachments) {
          const item = document.createElement("div");
          item.className = "message-attachment";
          if (attachment.kind === "image") {
            const image = document.createElement("img");
            image.alt = attachment.name;
            image.src = attachmentContentUrl(currentSessionId, attachment.id);
            item.appendChild(image);
          } else item.appendChild(createUiIcon("file"));
          const label = document.createElement("span");
          label.textContent = `${attachment.name} · ${attachmentSize(attachment.size)}`;
          item.appendChild(label);
          list.appendChild(item);
        }
        bubble.appendChild(list);
      }
      el.appendChild(bubble);
      if (messageId) {
        const actions = document.createElement("div");
        actions.className = "msg-actions";
        const fork = document.createElement("button");
        fork.className = "msg-action-btn";
        fork.dataset.action = "fork-message";
        fork.dataset.messageId = String(messageId);
        fork.append(createUiIcon("fork"), "分支对话");
        actions.appendChild(fork);
        el.appendChild(actions);
      }
      messagesEl.insertBefore(el, documentOutputsEl.parentNode === messagesEl ? documentOutputsEl : null);
      messagesEl.scrollTop = messagesEl.scrollHeight;
      if (content) setTimeout(() => enhanceLocalFileLinks(bubble, content), 0);
      return el;
    }
    function addSystemMessage(text) {
      messagesEl.querySelector(".welcome-state")?.remove();
      const el = document.createElement("div");
      el.className = "msg msg-assistant";
      const bubble = document.createElement("div");
      bubble.className = "bubble system-message";
      bubble.append(createUiIcon(text.startsWith("⚠") ? "alert" : "chat"), text.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D]+\s*/u, ""));
      el.appendChild(bubble);
      messagesEl.insertBefore(el, documentOutputsEl.parentNode === messagesEl ? documentOutputsEl : null);
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
    function addToolCard(parent, step, preferredGroup = null) {
      const group = ensureToolGroup(parent, preferredGroup);
      const container = group.querySelector(".tool-group-list") || group;
      const card = document.createElement("details");
      card.className = "tool-card";
      card.dataset.status = "running";
      card.dataset.toolName = step.toolName;
      if (step.toolCallId) card.dataset.toolCallId = step.toolCallId;
      const summary = document.createElement("summary");
      const icon = document.createElement("span");
      icon.className = "icon";
      icon.appendChild(createUiIcon("loader"));
      const body = document.createElement("div");
      body.className = "tool-card-body";
      const label = document.createElement("span");
      label.className = "label";
      const toolLabels = {
        read_file:"读取文件", read:"读取文件", write_file:"写入文件", write:"写入文件",
        edit_file:"修改文件", edit:"修改文件", replace:"替换内容", edit_files:"修改代码",
        list_directory:"浏览目录", glob:"查找文件", search_files:"搜索文件", grep:"检索代码",
        execute_command:"运行命令", bash:"运行命令", shell_start:"启动终端", shell_input:"终端输入", shell_output:"读取终端",
        create_docx:"生成 Word 文档", create_xlsx:"生成 Excel 工作簿",
        web_search:"搜索资料", web_fetch:"阅读网页", fetch_markdown:"阅读网页",
        browser_open:"打开浏览器", browser_click:"点击页面元素", browser_fill:"填写网页表单", browser_screenshot:"网页截图",
        computer_use:"桌面辅助操作", task_create:"创建任务计划", task_update:"更新任务状态",
      };
      label.textContent = `${step.toolSource ? `${step.toolSource} · ` : ""}${toolLabels[step.toolName] || step.toolName}`;
      label.title = step.toolName;
      const argHintText = summarizeToolCallArg(step.toolName, step.toolArgs);
      const argSpan = document.createElement("span");
      argSpan.className = "tool-card-arg";
      if (argHintText) argSpan.textContent = argHintText;
      const status = document.createElement("span");
      status.className = "tool-card-status";
      status.textContent = "执行中";
      const chevron = createUiIcon("chevron"); chevron.classList.add("disclosure-icon");
      summary.append(icon, label, ...(argHintText ? [argSpan] : []), status, chevron);
      if (step.toolArgs) {
        const args = document.createElement("pre");
        args.textContent = Object.entries(step.toolArgs).map(([key, value]) => `  ${key}: ${value}`).join("\n");
        body.appendChild(args);
      }
      card.append(summary, body);
      container.appendChild(card);
      refreshToolGroupSummary(group);
      return group;
    }
    function summarizeToolCallArg(toolName, toolArgs) {
      if (!toolArgs || typeof toolArgs !== "object") return "";
      const primary = toolArgs.file_path ?? toolArgs.path ?? toolArgs.command ?? toolArgs.pattern ?? toolArgs.keyword ?? toolArgs.query ?? toolArgs.url ?? toolArgs.subject ?? toolArgs.action;
      if (typeof primary === "string" && primary.trim()) {
        const clean = primary.trim().replace(/\s+/gu, " ");
        return clean.length > 48 ? clean.slice(0, 48) + "…" : clean;
      }
      return "";
    }
    function ensureToolGroup(parent, preferredGroup) {
      if (preferredGroup && preferredGroup.parentNode === parent) return preferredGroup;
      const lastEl = parent.lastElementChild;
      if (lastEl && lastEl.classList?.contains("tool-group")) return lastEl;
      const group = document.createElement("details");
      group.className = "tool-group";
      group.dataset.status = "running";
      const summary = document.createElement("summary");
      summary.className = "tool-group-summary";
      const icon = document.createElement("span");
      icon.className = "tool-group-icon";
      icon.appendChild(createUiIcon("loader"));
      const label = document.createElement("span");
      label.className = "tool-group-title";
      label.textContent = "正在执行步骤…";
      const meta = document.createElement("span");
      meta.className = "tool-group-meta";
      meta.textContent = "展开详情";
      const chevron = createUiIcon("chevron");
      chevron.classList.add("disclosure-icon");
      summary.append(icon, label, meta, chevron);
      const items = document.createElement("div");
      items.className = "tool-group-list";
      group.append(summary, items);
      parent.appendChild(group);
      return group;
    }
    function refreshToolGroupSummary(group) {
      if (!group) return;
      const cards = [...group.querySelectorAll(".tool-card")];
      if (cards.length === 0) return;
      const running = cards.filter(c => c.dataset.status === "running");
      const failed = cards.filter(c => c.dataset.status === "error");
      const iconEl = group.querySelector(".tool-group-icon");
      const labelEl = group.querySelector(".tool-group-title");
      const metaEl = group.querySelector(".tool-group-meta");
      const names = [...new Set(cards.map(c => c.querySelector(".label")?.textContent || c.dataset.toolName))].slice(0, 3).join("、");
      if (running.length > 0) {
        group.dataset.status = "running";
        const currentCard = running.at(-1);
        const currentLabel = currentCard.querySelector(".label")?.textContent || currentCard.dataset.toolName;
        const currentArg = currentCard.querySelector(".tool-card-arg")?.textContent || "";
        iconEl?.replaceChildren(createUiIcon("loader"));
        if (labelEl) labelEl.textContent = `正在执行：${currentLabel}${currentArg ? ` (${currentArg})` : ""} · 已调用 ${cards.length} 项工具`;
        if (metaEl) metaEl.textContent = `进行中 (${cards.length - running.length}/${cards.length})`;
      } else if (failed.length > 0) {
        group.dataset.status = "error";
        iconEl?.replaceChildren(createUiIcon("alert"));
        if (labelEl) labelEl.textContent = `已执行 ${cards.length} 项工具操作（${names}）`;
        if (metaEl) metaEl.textContent = `${failed.length} 项未完成 · 点击展开`;
      } else {
        group.dataset.status = "done";
        iconEl?.replaceChildren(createUiIcon("check"));
        if (labelEl) labelEl.textContent = `已完成 ${cards.length} 项工具调用（${names}）`;
        if (metaEl) metaEl.textContent = "全部完成 · 点击展开";
      }
    }
    function isCodeChanges(receipt) {
      return receipt?.type === "code_changes" && /^[a-f0-9-]{36}$/.test(receipt.changeId) && Array.isArray(receipt.changes) && receipt.changes.length <= 8
        && receipt.changes.every(change => typeof change.path === "string" && typeof change.diff === "string");
    }
    function renderCodeChanges(parent, receipt) {
      const section = document.createElement("details"); section.className = "code-changes"; section.dataset.changeId = receipt.changeId;
      const heading = document.createElement("summary");
      const labels = { complete: "已完成", partial: "部分完成", blocked: "未保存", cancelled: "已停止" };
      heading.textContent = `${receipt.undoOf ? "撤回修改" : "代码修改"} · ${receipt.changes.length} 个文件 · ${labels[receipt.status] || "请检查"}`;
      section.appendChild(heading);
      const states = { written: "已保存", conflict: "有冲突", failed: "未完成", not_started: "未执行" };
      for (const change of receipt.changes) {
        const item = document.createElement("details"); item.className = "code-change-file"; item.dataset.status = change.status;
        const title = document.createElement("summary"); title.textContent = `${states[change.status] || "请检查"} · ${change.path}`; item.appendChild(title);
        if (change.message) { const message = document.createElement("p"); message.textContent = change.message; item.appendChild(message); }
        if (change.diff) {
          const label = document.createElement("p"); label.textContent = change.status === "written" ? "本次保存的片段差异" : "计划差异（尚未保存）"; item.appendChild(label);
          const pre = document.createElement("pre"); pre.className = "code-change-diff"; pre.textContent = change.diff; item.appendChild(pre);
        }
        section.appendChild(item);
      }
      if (receipt.changes.some(change => change.status === "written")) {
        const undo = document.createElement("button"); undo.className = "msg-action-btn"; undo.dataset.action = "undo-code-change"; undo.dataset.changeId = receipt.changeId;
        undo.append(createUiIcon("undo"), "撤回这组修改"); undo.disabled = isSessionRunning() || unavailableSessionIds.has(currentSessionId); section.appendChild(undo);
      }
      parent.appendChild(section);
      if (receipt.status === "complete" && /^[a-f0-9-]{36}$/.test(receipt.undoOf || "")) {
        for (const button of messagesEl.querySelectorAll(`[data-action="undo-code-change"][data-change-id="${receipt.undoOf}"]`)) { button.dataset.undone = "true"; button.disabled = true; button.textContent = "已撤回"; }
      }
    }
    function updateLastToolCard(parent, step) {
      const cards = [...parent.querySelectorAll(".tool-card")];
      const last = step.toolCallId ? cards.findLast(card => card.dataset.toolCallId === step.toolCallId && card.dataset.status === "running") || cards.findLast(card => card.dataset.toolCallId === step.toolCallId)
        : cards.find(card => card.dataset.toolName === step.toolName && card.dataset.status === "running") || cards.at(-1);
      if (!last) return;
      if (step.wordRecovery?.state === "pending") last.dataset.wordRecovery = step.wordRecovery.key;
      if (step.wordRecovery?.state === "registered") {
        for (const card of cards.filter(card => card.dataset.wordRecovery === step.wordRecovery.key)) {
          card.dataset.status = "success";
          card.querySelector(".tool-card-status").textContent = "已核对原件";
          card.querySelector(".icon").replaceChildren(createUiIcon("check"));
          refreshToolGroupSummary(card.closest(".tool-group"));
        }
      }
      const succeeded = !step.toolStatus || step.toolStatus === "success";
      last.dataset.status = succeeded ? "success" : "error";
      const s = last.querySelector(".tool-card-status"); if (s) s.textContent = succeeded ? "完成" : "未完成";
      last.querySelector(".icon").replaceChildren(createUiIcon(succeeded ? "check" : "alert"));
      refreshToolGroupSummary(last.closest?.(".tool-group") || parent.querySelector(".tool-group"));
      let displayContent = String(step.content || "");
      if (["edit_files", "undo_edits"].includes(step.toolName)) {
        try { const receipt = JSON.parse(step.content); if (isCodeChanges(receipt)) { renderCodeChanges(last.querySelector(".tool-card-body"), receipt); return; } } catch { /* Failed calls keep their original message. */ }
      }
      if (["create_docx", "create_xlsx"].includes(step.toolName)) {
        try { const receipt = JSON.parse(step.content); if (receipt.type === "document_output") displayContent = receipt.message + "\n" + receipt.path; } catch { /* Historical plain-text response. */ }
      }
      const preview = displayContent.length > 300 ? displayContent.slice(0, 300) + "..." : displayContent;
      const pre = document.createElement("pre"); pre.textContent = preview; last.querySelector(".tool-card-body").appendChild(pre);
      setTimeout(() => enhanceLocalFileLinks(pre, step.content), 0);
    }
    async function clearChat() {
      const sessionId = currentSessionId;
      if (!sessionId) return;
      const response = await fetch("/api/clear", { method: "POST", headers: sessionHeaders(sessionId, true), body: JSON.stringify({ sessionId }) });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        if (currentSessionId === sessionId) addSystemMessage("⚠️ " + (error.error || "清空对话失败"));
        return;
      }
      if (currentSessionId !== sessionId) return;
      void refreshDocumentOutputs(sessionId);
      const all = messagesEl.querySelectorAll(".msg");
      for (let i = 1; i < all.length; i++) all[i].remove();
      addSystemMessage("🧹 对话记忆已清空");
    }
    function renderTasks(tasks) {
      missionTasks = tasks || [];
      syncMission();
      if (!missionTasks.length) {
        taskPanel.classList.remove("visible");
        taskListEl.textContent = "";
        return;
      }
      taskPanel.classList.add("visible");
      taskListEl.innerHTML = tasks.map(t => {
        const icon = t.status === "pending" && t.blocked ? "alert" : ({ pending: "circle", in_progress: "loader", completed: "check" }[t.status] || "circle");
        const indicators = [t.blocked ? "[B]" : "", t.owner ? `[O:${escapeHtml(t.owner)}]` : ""].filter(Boolean).join(" ");
        const blockers = t.blockedBy && t.blockedBy.length > 0 ? ` blocked by ${t.blockedBy.map(escapeHtml).join(", ")}` : "";
        const detail = [indicators, t.activeForm ? escapeHtml(t.activeForm) : "", blockers].filter(Boolean).join(" · ");
        return `<div class="task-item"><span class="t-icon">${iconMarkup(icon)}</span><span class="t-id">${escapeHtml(t.id)}</span><span class="t-subject">${escapeHtml(t.subject)}${detail ? ` <span class="t-active">${detail}</span>` : ""}</span></div>`;
      }).join("");
    }
    async function loadSessionTasks(sessionId) {
      const tasksAtRequest = missionTasks;
      try {
        const res = await fetch(`/api/sessions/${sessionId}/tasks`);
        const data = await res.json();
        if (res.ok && currentSessionId === sessionId && missionTasks === tasksAtRequest) renderTasks(data.tasks || []);
      } catch {}
    }
    function stopSubagentPolling() {
      if (subagentPollTimer !== null) clearTimeout(subagentPollTimer);
      subagentPollTimer = null;
    }
    function scheduleSubagentPolling(sessionId) {
      stopSubagentPolling();
      if (currentSessionId !== sessionId) return;
      subagentPollTimer = setTimeout(() => { void loadSessionSubagents(sessionId); }, 1000);
    }
    function renderSubagents(subagents, sessionId) {
      if (currentSessionId !== sessionId) return;
      subagentListEl.replaceChildren();
      if (!Array.isArray(subagents) || subagents.length === 0) {
        subagentPanel.classList.remove("visible");
        subagentProgressText.textContent = "";
        stopSubagentPolling();
        return;
      }
      const icons = { running: "loader", completed: "check", failed: "alert", aborted: "stop" };
      for (const child of subagents) {
        const item = document.createElement("div");
        item.className = "subagent-item";
        const icon = document.createElement("span");
        icon.className = "sa-icon";
        icon.appendChild(createUiIcon(icons[child.status] || "circle"));
        // A12: users see the goal, the state and the result; internal task ids stay internal.
        const description = document.createElement("span");
        description.className = "sa-description";
        description.textContent = child.description;
        const state = document.createElement("span");
        state.className = "sa-state";
        state.textContent = { running: "进行中", completed: "已完成", failed: "失败", aborted: "已停止" }[child.status] || child.status;
        item.append(icon, description, state);
        const outcome = child.result || child.error;
        if (outcome) {
          const details = document.createElement("details");
          details.className = "sa-result";
          const summary = document.createElement("summary");
          summary.textContent = child.result ? "查看结果（建议，待主任务核对）" : "查看原因";
          const body = document.createElement("p");
          body.textContent = String(outcome).slice(0, 2000);
          details.append(summary, body);
          item.appendChild(details);
        }
        subagentListEl.appendChild(item);
      }
      const running = subagents.filter(child => child.status === "running").length;
      subagentProgressText.textContent = running > 0 ? `${running} 运行中 · ${subagents.length} 总计` : `${subagents.length} 已结束`;
      subagentPanel.classList.add("visible");
      if (running > 0) scheduleSubagentPolling(sessionId);
      else stopSubagentPolling();
    }
    async function loadSessionSubagents(sessionId) {
      stopSubagentPolling();
      if (!sessionId || currentSessionId !== sessionId) return;
      try {
        const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/subagents`);
        if (!response.ok) throw new Error("Subagent status unavailable");
        const data = await response.json();
        renderSubagents(data.subagents, sessionId);
      } catch {
        if (currentSessionId === sessionId) scheduleSubagentPolling(sessionId);
      }
    }
    async function updateStatus() {
      try {
        const res = await fetch("/api/status");
        const data = await res.json();
        statusTokens.textContent = `≈${data.tokens} tokens · ${data.messageCount} msgs`;
        window.MissionPanel?.updateContext(data);
        statusModel.textContent = `${data.profile || "--"} · ${data.model}`;
        const composerModel = document.getElementById("composer-model");
        composerModel.textContent = data.configured && data.model ? data.model : "连接模型";
        composerModel.title = `${data.profile || "默认配置"} · ${data.model || "尚未配置模型"}\n点击打开模型配置`;
        statusPersona.textContent = data.persona || "未选择";
        const scope = document.getElementById("composer-scope");
        if (scope && data.paths) {
          const basename = value => String(value || "").split(/[\\/]/).filter(Boolean).at(-1) || value;
          scope.textContent = `资料 ${basename(data.paths.workspaceRoot)} · 成果 ${basename(data.paths.outputDir)}`;
          scope.title = `工作目录：${data.paths.workspaceRoot}\n成果目录：${data.paths.outputDir}\n部门资料：${data.paths.departmentEnabled ? data.paths.departmentDataRoot : "未启用"}\n点击更改工作范围`;
        }
        const version = data.version;
        let versionMismatch = false;
        if (version) {
          const shortBuild = String(version.buildId || "").split(".").at(-1).slice(0, 8);
          appVersionEl.textContent = `v${version.appVersion}${shortBuild ? ` · ${shortBuild}` : ""}`;
          appVersionEl.title = `RainyDays ${version.appVersion}\nBuild ID: ${version.buildId}\n点击下载诊断信息`;
          document.title = `RainyDays ${version.appVersion} (${version.buildId})`;
          const electron = window.electronAPI;
          versionMismatch = Boolean(electron?.isElectron && (electron.appVersion !== version.appVersion || electron.buildId !== version.buildId));
        }
        modelConfigured = Boolean(data.configured);
        document.body.dataset.modelConfigured = String(modelConfigured);
        refreshStatusText();
        statusDot.classList.toggle("danger", versionMismatch || modelConfigured === false);
        if (versionMismatch) statusText.textContent = "版本不一致";
        return data;
      } catch { return null; }
    }

    async function downloadDiagnostics() {
      try {
        const res = await fetch("/api/diagnostics");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const disposition = res.headers.get("Content-Disposition") || "";
        const match = /filename="([^"]+)"/.exec(disposition);
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = match?.[1] || "rainydays-diagnostics.json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      } catch (error) {
        statusText.textContent = `诊断下载失败: ${error.message}`;
      }
    }
    // ========== TTS / ASR 即时 Settings adapters ==========
    let ttsEnabled = false;
    let ttsUtterance = null;
    let ttsPreferences = { voice: "", language: "zh-CN", rate: 1 };
    let asrPreferences = { provider: "browser", language: "zh-CN", endpoint: "" };

    function applyImmediateSettings(domains) {
      if (!domains) return;
      const nextTtsEnabled = Boolean(domains.tts?.enabled);
      if (ttsEnabled && !nextTtsEnabled && window.speechSynthesis) window.speechSynthesis.cancel();
      ttsEnabled = nextTtsEnabled;
      ttsPreferences = { voice: domains.tts?.voice || "", language: domains.tts?.language || "zh-CN", rate: Number(domains.tts?.rate) || 1 };
      const nextAsr = { provider: domains.asr?.provider || "browser", language: domains.asr?.language || "zh-CN", endpoint: domains.asr?.endpoint || "" };
      if (asrActive && JSON.stringify(nextAsr) !== JSON.stringify(asrPreferences)) {
        asrRecognition?.stop();
        asrActive = false;
        document.getElementById("mic-btn")?.classList.remove("recording");
      }
      asrPreferences = nextAsr;
      renderTtsToggleState();
    }

    function renderTtsToggleState() {
      const button = document.getElementById("tts-toggle");
      if (!button) return;
      button.querySelector("use")?.setAttribute("href", `#i-volume-${ttsEnabled ? "on" : "off"}`);
      const state = button.querySelector(".utility-menu-state");
      if (state) state.textContent = ttsEnabled ? "开启" : "关闭";
      button.title = ttsEnabled ? "语音播报已开启" : "语音播报已关闭";
      button.setAttribute("aria-label", ttsEnabled ? "关闭语音播报" : "开启语音播报");
      button.setAttribute("aria-pressed", String(ttsEnabled));
    }

    function toggleTTS() {
      ttsEnabled = !ttsEnabled;
      renderTtsToggleState();
      if (!ttsEnabled && window.speechSynthesis) window.speechSynthesis.cancel();
    }

    function speakText(text) {
      if (!ttsEnabled || !window.speechSynthesis) return;
      window.speechSynthesis.cancel();
      ttsUtterance = new SpeechSynthesisUtterance(text);
      ttsUtterance.lang = ttsPreferences.language;
      ttsUtterance.rate = ttsPreferences.rate;
      if (ttsPreferences.voice) ttsUtterance.voice = Array.from(window.speechSynthesis.getVoices()).find(voice => voice.name === ttsPreferences.voice) || null;
      window.speechSynthesis.speak(ttsUtterance);
    }

    // ========== ASR 语音输入 ==========
    let asrRecognition = null;
    let asrActive = false;

    function toggleASR() {
      const btn = document.getElementById("mic-btn");
      if (asrActive) {
        if (asrRecognition) asrRecognition.stop();
        asrActive = false;
        btn.classList.remove("recording");
        btn.title = "语音输入";
        return;
      }

      if (asrPreferences.provider !== "browser") {
        addSystemMessage("⚠️ 当前 ASR provider 需要后续 adapter，Settings 已保留配置");
        return;
      }
      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRecognition) {
        addSystemMessage("⚠️ 当前浏览器不支持语音输入");
        return;
      }

      asrRecognition = new SpeechRecognition();
      asrRecognition.lang = asrPreferences.language;
      asrRecognition.continuous = false;
      asrRecognition.interimResults = true;

      asrRecognition.onresult = (event) => {
        let transcript = "";
        for (let i = 0; i < event.results.length; i++) {
          transcript += event.results[i][0].transcript;
        }
        inputEl.value = transcript;
        resizeMessageInput();
      };

      asrRecognition.onerror = (event) => {
        addSystemMessage("⚠️ 语音识别错误: " + event.error);
      };

      asrRecognition.onend = () => {
        asrActive = false;
        btn.classList.remove("recording");
        btn.title = "语音输入";
      };

      asrRecognition.start();
      asrActive = true;
      btn.classList.add("recording");
      btn.title = "正在录音... 点击停止";
    }

    function escapeHtml(str) { const div = document.createElement("div"); div.textContent = str || ""; return div.innerHTML; }

    function rememberAskQuestion(event, expectedSessionId) {
      if (!event || event.sessionId !== expectedSessionId
        || typeof event.runId !== "string" || !event.runId
        || typeof event.questionId !== "string" || !event.questionId
        || typeof event.question !== "string" || !event.question) return false;
      const options = Array.isArray(event.options) && event.options.every(option => typeof option === "string")
        ? Object.freeze([...event.options])
        : Object.freeze([]);
      questionsBySession.set(expectedSessionId, Object.freeze({
        sessionId: expectedSessionId,
        runId: event.runId,
        questionId: event.questionId,
        question: event.question,
        options,
      }));
      return true;
    }
    function refreshQuestionForCurrentSession() {
      syncMission();
      const modal = document.getElementById("ask-modal");
      const optsEl = document.getElementById("ask-options");
      const custom = document.getElementById("ask-custom");
      const question = currentSessionId ? questionsBySession.get(currentSessionId) : null;
      if (!question) {
        hideAccessibleDialog(modal);
        document.getElementById("ask-question-text").textContent = "";
        document.getElementById("ask-input").value = "";
        optsEl.replaceChildren();
        return;
      }
      document.getElementById("ask-question-text").textContent = question.question;
      optsEl.replaceChildren();
      const autoLabel = "本会话自动批准（Auto 模式）";
      const taskOptions = ["本次任务允许运行命令", "本次任务允许新建文档", "本次任务允许此服务器"];
      const isApproval = question.options.some(option => option === "确认执行" || option === autoLabel || taskOptions.includes(option));
      modal.toggleAttribute("data-approval", isApproval);
      document.getElementById("ask-title-text").textContent = isApproval ? "需要你批准" : "RainyDays 需要你的回答";
      custom.open = !isApproval;
      const renderedOptions = isApproval && !question.options.includes(autoLabel)
        ? [...question.options, autoLabel]
        : question.options;
      const immediate = document.createElement("div");
      immediate.className = "ask-immediate";
      const broader = document.createElement("div");
      broader.className = "ask-broader";
      for (const option of renderedOptions) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ask-option";
        btn.value = option;
        btn.textContent = option;
        btn.addEventListener("click", () => { document.getElementById("ask-input").value = btn.value; void submitAskAnswer(); });
        if (!isApproval) {
          optsEl.appendChild(btn);
        } else if (option === autoLabel || taskOptions.includes(option)) {
          const scope = document.createElement("span");
          scope.className = "ask-scope";
          const sessionScope = option === autoLabel;
          scope.id = `ask-scope-${renderedOptions.indexOf(option)}`;
          scope.textContent = sessionScope
            ? "本会话后续的例行操作自动批准。删除、推送和对外发送仍需确认。"
            : "有效期至当前任务结束，仅适用于此项所列操作。";
          btn.setAttribute("aria-describedby", scope.id);
          if (!sessionScope) btn.classList.add("ask-option-task");
          broader.append(btn, scope);
        } else {
          if (option === "确认执行" || option === "仅这一次") {
            btn.classList.add("ask-option-once");
            btn.textContent = "仅允许这一次";
          } else if (option === "拒绝执行" || option === "拒绝") {
            btn.classList.add("ask-option-reject");
            btn.textContent = "拒绝";
          }
          immediate.appendChild(btn);
        }
      }
      if (isApproval) {
        const label = document.createElement("div");
        label.className = "ask-scope-heading";
        label.textContent = "允许更多操作";
        broader.prepend(label);
        optsEl.append(immediate, broader);
      }
      document.getElementById("ask-input").value = "";
      showAccessibleDialog(modal, isApproval ? ".ask-option-reject" : "#ask-input");
    }
    async function submitAskAnswer(overrideBody = null) {
      const answerSessionId = currentSessionId;
      if (!answerSessionId) return;
      let payload;
      let question = null;
      if (overrideBody) {
        payload = { sessionId: answerSessionId, ...overrideBody };
      } else {
        const answer = document.getElementById("ask-input").value.trim();
        question = questionsBySession.get(answerSessionId) || null;
        if (!answer || !question || question.sessionId !== answerSessionId) return;
        if (answer === "本会话自动批准（Auto 模式）" || answer === "本会话自动批准") {
          sessionAutoApproveBySession.set(answerSessionId, true);
          renderAutoApproveToggle();
        }
        hideAccessibleDialog(document.getElementById("ask-modal"));
        payload = {
          sessionId: question.sessionId,
          runId: question.runId,
          questionId: question.questionId,
          answer,
          ...(sessionAutoApproveBySession.get(answerSessionId) === true ? { autoApprove: true } : {}),
        };
      }
      const response = await fetch("/api/ask-user/answer", {
        method: "POST",
        headers: sessionHeaders(answerSessionId, true),
        body: JSON.stringify(payload),
      });
      if (!overrideBody) {
        if (response.ok && questionsBySession.get(answerSessionId) === question) questionsBySession.delete(answerSessionId);
        refreshQuestionForCurrentSession();
      }
    }
    const actionHandlers = Object.freeze({
      "toggle-auto-approve": () => {
        if (!currentSessionId) return;
        const next = !(sessionAutoApproveBySession.get(currentSessionId) === true);
        sessionAutoApproveBySession.set(currentSessionId, next);
        renderAutoApproveToggle();
        const pending = questionsBySession.get(currentSessionId);
        if (next && pending) {
          document.getElementById("ask-input").value = "本会话自动批准（Auto 模式）";
          void submitAskAnswer();
        } else {
          void submitAskAnswer({ autoApprove: next });
        }
      },
      "toggle-sidebar": () => {
        const open = sidebarMedia.matches ? document.body.classList.contains("sidebar-visible") : !document.body.classList.contains("sidebar-collapsed");
        setSidebarOpen(!open);
      },
      "compose-example": (_event, target) => {
        inputEl.value = target.dataset.prompt || "";
        inputEl.dispatchEvent(new Event("input")); inputEl.focus();
      },
      "cancel-run": () => cancelSessionRun(),
      "open-model-settings": () => openModelSettings(),
      "select-model-preset": selectModelPreset,
      "change-model-thinking": changeModelThinking,
      "add-gcable-models": addGcableModels,
      "show-document-outputs": async () => {
        if (documentOutputsEl.hidden) return;
        if (!documentOutputsEl.closest(".workbench-pane-content") && currentSessionId) await selectSession(currentSessionId);
        documentOutputsEl.open = true;
        documentOutputsEl.scrollIntoView({ block:"nearest", behavior:"smooth" });
      },
      "download-diagnostics": () => downloadDiagnostics(),
      "new-chat": () => newChat(),
      "toggle-file-viewer": () => toggleFileViewer(),
      "close-file-viewer": () => toggleFileViewer(false),
      "toggle-terminal": () => toggleTerminal(),
      "select-workbench-tab": (_event, target) => target.dataset.tabId && target.dataset.paneId
        ? selectWorkbenchTab(target.dataset.tabId, target.dataset.paneId) : undefined,
      "close-workbench-tab": (event, target) => {
        event.stopPropagation();
        if (target.dataset.tabId) return closeWorkbenchTab(target.dataset.tabId);
      },
      "split-workbench-pane": (_event, target) => target.dataset.paneId && target.dataset.direction
        ? splitWorkbenchPane(target.dataset.paneId, target.dataset.direction) : undefined,
      "restore-workbench-tab": (_event, target) => target.dataset.paneId
        ? restoreWorkbenchTab(target.dataset.paneId) : undefined,
      "open-settings": () => openSettings(),
      "test-provider": () => testCurrentProvider(),
      "continue-updated-session": () => forkCurrentSession(null),
      "close-settings": () => closeSettings(),
      "select-settings-domain": (_event, target) => target.dataset.domainId ? switchSettingsDomain(target.dataset.domainId) : undefined,
      "save-settings-domain": (_event, target) => target.dataset.domainId ? saveSettingsDomain(target.dataset.domainId) : undefined,
      "choose-settings-directory": (_event, target) => target.dataset.pathTarget ? chooseSettingsDirectory(target.dataset.pathTarget) : undefined,
      "export-settings": () => exportSettingsBundle(),
      "choose-settings-import": () => document.getElementById("settings-import-file").click(),
      "import-settings": event => importSettingsBundle(event),
      "toggle-developer-mode": (_event, target) => saveDeveloperMode(target),
      "export-session": () => exportCurrentSession(),
      "choose-import": () => document.getElementById("import-file").click(),
      "choose-attachments": () => attachmentFileInputEl.click(),
      "toggle-asr": () => toggleASR(),
      "create-terminal": () => createTerminal(),
      "clear-terminal": () => clearActiveTerminal(),
      "kill-terminal": () => killActiveTerminal(),
      "close-terminal": () => closeActiveTerminal(),
      "toggle-tts": () => toggleTTS(),
      "refresh-files": () => refreshFileDirectory(),
      "load-more-files": () => loadMoreFiles(),
      "show-file-source": () => showFileSource(),
      "show-file-preview": () => showFileRenderedPreview(),
      "edit-file": () => editSelectedFile(),
      "save-file": () => saveSelectedFile(),
      "reload-file": () => reloadSelectedFile(),
      "copy-file-path": () => copySelectedFilePath(),
      "reveal-file": () => revealSelectedFile(),
      "use-file": () => useSelectedFileWithAgent(),
      "previous-file-page": () => pageFilePreview(-1),
      "next-file-page": () => pageFilePreview(1),
      "new-provider": () => newProviderEditor(),
      "save-general-settings": () => saveGeneralSettings(),
      "delete-provider": () => deleteCurrentProvider(),
      "switch-provider": () => switchCurrentProvider(),
      "save-provider": () => saveProvider(),
      "submit-ask-answer": () => submitAskAnswer(),
      "switch-persona": () => switchPersona(),
      "change-file-root": () => changeFileRoot(),
      "return-file-session": (_event, target) => target.dataset.sessionId ? selectSession(target.dataset.sessionId) : undefined,
      "filter-files": () => renderFileEntries(),
      "import-session": event => importSession(event),
      "remove-pin": (_event, target) => {
        const index = Number(target.dataset.pinIndex);
        if (Number.isSafeInteger(index) && index > 0) return removePin(index);
      },
      "select-terminal": (_event, target) => target.dataset.terminalId ? selectTerminal(target.dataset.terminalId) : undefined,
      "select-provider": (_event, target) => target.dataset.providerName ? selectProviderEditor(target.dataset.providerName) : undefined,
      "select-session": (_event, target) => target.dataset.sessionId ? selectSession(target.dataset.sessionId) : undefined,
      "delete-session": (event, target) => {
        event.stopPropagation();
        if (target.dataset.sessionId) return deleteSession(target.dataset.sessionId);
      },
      "fork-message": (_event, target) => {
        const messageId = Number(target.dataset.messageId);
        if (Number.isSafeInteger(messageId) && messageId > 0) return forkCurrentSession(messageId);
      },
      "undo-code-change": (_event, target) => {
        if (!isSessionRunning() && /^[a-f0-9-]{36}$/.test(target.dataset.changeId || "")) sendMessage(`请撤回这组代码修改，保留任何后续外部改动。修改记录：${target.dataset.changeId}`);
      },
    });

    function dispatchAction(event) {
      const target = event.target instanceof Element ? event.target.closest("[data-action]") : null;
      if (!target) return;
      const expectedEvent = target.dataset.event || "click";
      if (expectedEvent !== event.type) return;
      const handler = actionHandlers[target.dataset.action];
      if (typeof handler !== "function") return;
      if (event.type === "click") {
        target.closest(".utility-menu")?.removeAttribute("open");
        if (["new-chat", "select-session"].includes(target.dataset.action) && sidebarMedia.matches) setSidebarOpen(false);
      }
      Promise.resolve(handler(event, target)).catch(error => addSystemMessage(`⚠️ 操作失败: ${error instanceof Error ? error.message : String(error)}`));
    }

    document.addEventListener("click", dispatchAction);
    document.addEventListener("click", event => {
      if (!event.target.closest(".utility-menu")) document.querySelector(".utility-menu")?.removeAttribute("open");
      if (dialogStack.at(-1) === sidebarEl && !event.target.closest("#sidebar, .sidebar-open")) setSidebarOpen(false);
    });
    document.addEventListener("change", dispatchAction);
    document.addEventListener("input", dispatchAction);
    document.addEventListener("dragstart", event => {
      const tab = event.target instanceof Element ? event.target.closest(".workbench-tab[data-tab-id][data-pane-id]") : null;
      if (!tab || !event.dataTransfer) return;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("application/x-rainydays-workbench-tab", JSON.stringify({
        schemaVersion: 1, tabId: tab.dataset.tabId, sourcePaneId: tab.dataset.paneId,
      }));
    });
    document.addEventListener("dragover", event => {
      const chat = event.target instanceof Element ? event.target.closest("#chat-view") : null;
      if (chat && event.dataTransfer?.types.includes("Files")) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        chat.classList.add("attachment-drag-active");
        return;
      }
      const target = event.target instanceof Element ? event.target.closest(".workbench-tab[data-pane-id], [data-workbench-drop-pane]") : null;
      if (!target || !event.dataTransfer?.types.includes("application/x-rainydays-workbench-tab")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
    });
    document.addEventListener("dragleave", event => {
      const chat = document.getElementById("chat-view");
      if (!chat.contains(event.relatedTarget instanceof Node ? event.relatedTarget : null)) chat.classList.remove("attachment-drag-active");
    });
    document.addEventListener("drop", event => {
      const chat = event.target instanceof Element ? event.target.closest("#chat-view") : null;
      if (chat && event.dataTransfer?.files?.length) {
        event.preventDefault();
        chat.classList.remove("attachment-drag-active");
        void queueAttachmentFiles(event.dataTransfer.files);
        return;
      }
      const target = event.target instanceof Element ? event.target.closest(".workbench-tab[data-pane-id], [data-workbench-drop-pane]") : null;
      if (!target || !event.dataTransfer) return;
      event.preventDefault();
      try {
        const payload = parseWorkbenchDrop(event.dataTransfer.getData("application/x-rainydays-workbench-tab"));
        const paneId = target.dataset.paneId || target.dataset.workbenchDropPane;
        const pane = findWorkbenchPane(paneId);
        const targetIndex = target.classList.contains("workbench-tab")
          ? pane.tabs.findIndex(tab => tab.id === target.dataset.tabId)
          : pane.tabs.length;
        Promise.resolve(moveWorkbenchTabFromDrop(payload, paneId, targetIndex)).catch(error => addSystemMessage(`⚠️ ${error.message}`));
      } catch (error) { addSystemMessage(`⚠️ ${error instanceof Error ? error.message : String(error)}`); }
    });
    const settingsModal = document.getElementById("settings-modal");
    settingsModal.addEventListener("click", event => { if (event.target === event.currentTarget) closeSettings(); });
    const markSettingsDirty = event => {
      const domainId = settingsControlDomain(event.target);
      if (domainId) settingsDirtyDomains.add(domainId);
      if (event.target.id === "provider-model") renderModelPresetControls();
    };
    settingsModal.addEventListener("input", markSettingsDirty);
    settingsModal.addEventListener("change", markSettingsDirty);
    document.getElementById("ask-input").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submitAskAnswer(); } });

    const keyboardManager = window.RainyDaysKeyboard;
    if (!keyboardManager) throw new Error("Keyboard shortcut manager is unavailable");
    let shortcutBindings = keyboardManager.loadBindings();
    window.rainyDaysShortcutSettings = Object.freeze({
      get: () => ({ schemaVersion: 1, bindings: { ...shortcutBindings } }),
      set: bindings => {
        shortcutBindings = keyboardManager.saveBindings(bindings);
        return { schemaVersion: 1, bindings: { ...shortcutBindings } };
      },
      reset: () => {
        localStorage.removeItem(keyboardManager.storageKey);
        shortcutBindings = keyboardManager.loadBindings();
        return { schemaVersion: 1, bindings: { ...shortcutBindings } };
      },
    });

    function shortcutTargetElement(event) {
      return event.target instanceof Element ? event.target : document.activeElement instanceof Element ? document.activeElement : null;
    }
    function isTextEditingTarget(target) {
      return Boolean(target?.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']"));
    }
    function isTerminalShortcutTarget(target) {
      return Boolean(target?.closest("#terminal-screen .xterm"));
    }
    async function selectRelativeWorkbenchTab(delta) {
      const pane = focusedWorkbenchPane();
      const active = activeWorkbenchTab(pane);
      if (!pane || !active || pane.tabs.length < 2) return;
      const currentIndex = pane.tabs.findIndex(tab => tab.id === active.id);
      const target = pane.tabs[(currentIndex + delta + pane.tabs.length) % pane.tabs.length];
      await selectWorkbenchTab(target.id, pane.id);
    }
    async function runShortcutAction(action) {
      const pane = focusedWorkbenchPane();
      const active = activeWorkbenchTab(pane);
      if (action === "newSession") await newChat();
      else if (action === "openFile") await toggleFileViewer(true);
      else if (action === "openTerminal") await toggleTerminal(true);
      else if (action === "openSettings") openSettings();
      else if (action === "closeTab" && active) await closeWorkbenchTab(active.id);
      else if (action === "previousTab") await selectRelativeWorkbenchTab(-1);
      else if (action === "nextTab") await selectRelativeWorkbenchTab(1);
      else if (action === "splitHorizontal" && pane) await splitWorkbenchPane(pane.id, "horizontal");
      else if (action === "splitVertical" && pane) await splitWorkbenchPane(pane.id, "vertical");
    }
    function handleGlobalShortcut(event) {
      if (trapActiveDialogFocus(event)) return;
      const target = shortcutTargetElement(event);
      const settingsModal = document.getElementById("settings-modal");
      const settingsVisible = settingsModal.classList.contains("visible");
      if (event.key === "Escape" && dialogStack.at(-1) === settingsModal) {
        event.preventDefault();
        closeSettings();
        return;
      }
      if (event.key === "Escape" && document.querySelector(".utility-menu[open]")) {
        event.preventDefault();
        document.querySelector(".utility-menu").removeAttribute("open");
        document.querySelector(".utility-menu > summary").focus();
        return;
      }
      if (event.key === "Escape" && dialogStack.at(-1) === sidebarEl) {
        event.preventDefault(); setSidebarOpen(false); return;
      }
      if ((event.key === "Enter" || event.key === " ") && document.activeElement?.dataset?.action && document.activeElement.tagName !== "BUTTON") {
        event.preventDefault();
        document.activeElement.click();
        return;
      }
      const terminalTarget = isTerminalShortcutTarget(target);
      if (terminalTarget) return;
      const action = keyboardManager.actionForEvent(event, shortcutBindings, window.electronAPI?.platform || navigator.platform);
      if (action === "cancelRun") {
        if (!isSessionRunning()) return;
        event.preventDefault();
        void cancelSessionRun().catch(() => undefined);
        return;
      }
      if (action === "attachFile") {
        if (settingsVisible || target?.closest(".file-editor") || activeWorkbenchTab()?.kind !== "session") return;
        event.preventDefault();
        attachmentFileInputEl.click();
        return;
      }
      if (isTextEditingTarget(target) || settingsVisible) return;
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && /^[1-9]$/u.test(event.key)) {
        const pane = focusedWorkbenchPane();
        const tab = pane?.tabs[Number(event.key) - 1];
        if (tab) {
          event.preventDefault();
          void selectWorkbenchTab(tab.id, pane.id).catch(error => addSystemMessage(`⚠️ ${error.message}`));
        }
        return;
      }
      if (!action || action === "attachFile") return;
      event.preventDefault();
      void runShortcutAction(action).catch(error => addSystemMessage(`⚠️ ${error.message}`));
    }
    document.addEventListener("keydown", handleGlobalShortcut);
    window.addEventListener("beforeunload", () => {
      desktopEvents?.close();
      removeDesktopNotificationClick?.();
    }, { once: true });

    installAccessibleNames();
    syncSidebarPresentation();
    init();
