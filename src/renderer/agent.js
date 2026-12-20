// AgentBlock — omp drawn natively, spoken to over ACP (Agent Client Protocol, JSON-RPC 2.0 on stdio).
//
// The omp process lives in the MAGI_SYS daemon, which also records every message both ways.
// A window that reattaches replays that record through the same handlers to rebuild the pane,
// so everything drawn here is derived from protocol traffic (plus a few recorded "notes").
//
// What omp's terminal UI offers, and where it lives here:
//   steering while omp works (Enter) ........ `_session/steering`, omp's own extension
//   follow-up queue (Ctrl+Enter), dequeue ... kept here, sent when the turn ends
//   model / thinking / mode pickers ......... ACP config options; Ctrl+P, Shift+Tab, Ctrl+T, Alt+M
//   context, cost, plan limits .............. `usage_update` and `_omp/usage`
//   resume / fork past sessions ............. `session/list`, `_omp/sessions/listAll`, `session/load`, `session/fork`
//   images and files, @mentions ............. image and embedded-resource prompt blocks
//   !cmd / !!cmd ............................ run on `omp bash`; `!` output goes into the next message
//   omp's questions (ask tool, plan approval)  `elicitation/create` forms
//   history, Ctrl+R, F5 retry, Ctrl+O, Alt+/ search, Alt+PgUp/PgDn ... below, in _keys()
(function () {
  const md = window.MagiMarkdown;
  const esc = md.escape;
  const clients = new Map();
  window.__magiAgents = clients; // for debugging from devtools
  const shellRuns = new Map(); // runId -> AgentBlock

  window.magi.acp.onMessage((id, line, seq) => { const c = clients.get(id); if (c) c._event('msg', line, seq); });
  window.magi.acp.onStderr((id, text, seq) => { const c = clients.get(id); if (c) c._event('stderr', text, seq); });
  window.magi.acp.onExit((id, code, seq) => { const c = clients.get(id); if (c) c._event('exit', code, seq); });
  // Push-to-talk: one recording at a time, owned by the pane that started it.
  let dictOwner = null;
  let dictWarmed = false;
  const HOLD_MS = 300; // a Space held longer than this records instead of typing a space
  window.magi.dictation.onEvent((m) => { if (dictOwner) dictOwner._dictEvent(m); });
  window.addEventListener('blur', () => { if (dictOwner && dictOwner.dict && dictOwner.dict.mode === 'hold') dictOwner.stopDictation(); });
  window.magi.shell.onData((runId, data) => { const c = shellRuns.get(runId); if (c) c._bangData(runId, data); });
  window.magi.shell.onExit((runId, code) => { const c = shellRuns.get(runId); if (c) c._bangExit(runId, code); });

  let seq = 0;
  const HISTORY_KEY = 'magi.agent.history';
  const TOOLVIEW_KEY = 'magi.agent.toolView';
  const LABELS_KEY = 'magi.agent.sessionLabels'; // sessionId -> first message, for sessions omp left untitled
  const labels = (() => { try { return JSON.parse(localStorage.getItem(LABELS_KEY)) || {}; } catch { return {}; } })();
  const rememberLabel = (sessionId, text) => {
    if (!sessionId || !text || labels[sessionId]) return;
    labels[sessionId] = text.replace(/\s+/g, ' ').trim().slice(0, 120);
    const ids = Object.keys(labels);
    if (ids.length > 2000) ids.slice(0, ids.length - 2000).forEach((id) => delete labels[id]);
    try { localStorage.setItem(LABELS_KEY, JSON.stringify(labels)); } catch {}
  };
  const TOOL_VIEWS = ['concise', 'detailed', 'hidden'];

  const KIND_GLYPH = {
    read: '◇', edit: '✎', delete: '✕', move: '⇄', search: '⌕', execute: '$',
    think: '∴', fetch: '↓', switch_mode: '⇋', other: '·',
  };
  // Commands omp's terminal UI handles itself; over ACP omp doesn't offer them, so this pane does.
  const LOCAL_COMMANDS = [
    { name: 'resume', description: 'Pick up a past session (add an id or words to jump straight to it)', hint: '[session id or search]' },
    { name: 'new', description: 'Start a new session' },
    { name: 'fork', description: 'Copy this conversation into a new session' },
    { name: 'copy', description: "Copy omp's last answer" },
    { name: 'hotkeys', description: 'Show keyboard shortcuts' },
  ];
  const HOTKEYS = [
    ['Enter', 'send; while omp works, add your message to the turn it is running'], ['Ctrl+Enter', 'queue a follow-up (approves a pending permission when the box is empty)'],
    ['Alt+Up', 'take the last queued message back'], ['Esc', 'stop the turn'], ['Shift+Enter / Ctrl+J', 'newline'],
    ['Up / Down', 'message history'], ['Ctrl+R', 'search history'], ['F5 / Alt+R', 'retry the last message'],
    ['Ctrl+P / Alt+M', 'next model / model list'], ['Shift+Tab / Ctrl+T', 'next thinking level / thinking on-off'],
    ['Ctrl+O', 'expand or collapse tool output'], ['Alt+/', 'find in transcript'], ['Alt+PgUp / Alt+PgDn', 'jump between your messages'],
    ['Ctrl+Home / Ctrl+End', 'top / bottom'], ['Ctrl+U / Ctrl+K / Ctrl+Y', 'delete to line start / end, paste it back'],
    ['hold Space', 'talk: omp transcribes your voice into the message box (Esc cancels)'],
    ['Alt+Shift+C', 'copy the message box'], ['/', 'commands'], ['@', 'attach a file from the folder'], ['!cmd / !!cmd', 'run a shell command, with / without sharing the output'],
  ];
  const STATUS_TEXT = { pending: 'queued', in_progress: 'running', completed: 'done', failed: 'failed' };

  const loadHistory = () => { try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch { return []; } };
  const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));
  const ago = (iso) => {
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (!isFinite(s)) return '';
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  };
  const shortPath = (p) => {
    if (!p) return '';
    const home = p.match(/^[A-Za-z]:\\Users\\[^\\]+/);
    return home ? '~' + p.slice(home[0].length).replace(/\\/g, '/') : p.replace(/\\/g, '/');
  };
  // omp's session ids start with a timestamp, so the random tail is what tells them apart.
  const shortId = (id) => String(id || '').replace(/-/g, '').slice(-8);
  const nameOfUri = (u) => decodeURIComponent(String(u || '').replace(/^[a-z]+:\/+/i, '').split(/[\\/]/).pop() || u);

  class AgentBlock {
    constructor(host, opts) {
      this.id = opts.sessionId || `acp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}-${seq++}`;
      this.opts = opts; // { sessionId?, cwd, onTitle, onState, onCwd }
      this.queue = null;      // daemon events held back while reattaching
      this.lastSeq = 0;
      this.rpcId = 1;
      this.pending = new Map();
      this.tools = new Map();
      this.commands = [];
      this.stderrTail = '';
      this.busy = false;
      this.current = null;    // streaming block: { kind: 'assistant'|'thought'|'user', el, text }
      this.followUps = [];    // messages queued to send after the current turn
      this.attachments = [];  // pending for the next message
      this.history = loadHistory();
      this.histPos = -1;
      this.killRing = '';
      this.toolView = localStorage.getItem(TOOLVIEW_KEY) || 'concise';
      this.usage = null;
      this.limits = null;
      this.lastPrompt = null;
      this.bangs = new Map();
      this._build(host);
      clients.set(this.id, this);
      if (opts.sessionId) this.attach(); else this.start();
      if (!dictWarmed) { dictWarmed = true; window.magi.dictation.warm(); }
    }

    // =====================================================================================
    // DOM
    // =====================================================================================
    _build(host) {
      const el = document.createElement('div');
      el.className = `agent tools-${this.toolView}`;
      el.innerHTML = `
        <div class="agent-bar">
          <span class="dot"></span>
          <span class="a-status">starting omp…</span>
          <span class="a-opts"></span>
          <span class="spacer"></span>
          <button class="a-btn a-tools" title="Tool activity: concise, detailed or hidden (Ctrl+O expands all)"></button>
          <button class="a-btn a-sessions" title="Browse and resume past omp sessions">sessions</button>
          <button class="a-btn a-fork" title="Fork this conversation into a new session">fork</button>
          <button class="a-btn a-new" title="Start a fresh omp session">new</button>
        </div>
        <div class="agent-find hidden">
          <input placeholder="Find in transcript" spellcheck="false" />
          <span class="f-count"></span>
          <button class="a-btn f-prev" title="Previous (Shift+Enter)">↑</button>
          <button class="a-btn f-next" title="Next (Enter)">↓</button>
          <button class="a-btn f-close" title="Close (Esc)">×</button>
        </div>
        <div class="agent-log" tabindex="-1">
          <div class="empty-agent"><div class="big">π</div>omp is waking up in <span class="a-cwd"></span></div>
        </div>
        <div class="agent-plan hidden"></div>
        <div class="agent-queue hidden"></div>
        <form class="agent-composer">
          <div class="slash-menu hidden"><div class="m-title"></div><ul></ul></div>
          <div class="attach-row hidden"></div>
          <div class="composer-box">
            <textarea rows="1" placeholder="Ask omp anything   ·   / commands   ·   @ files   ·   ! shell" spellcheck="false"></textarea>
            <div class="composer-row">
              <button type="button" class="a-btn a-attach" title="Attach files or images (or paste / drop them)">+ attach</button>
              <button type="button" class="a-btn a-mic" title="Talk: hold Space in the message box, or click to start and stop">mic</button>
              <span class="dict-status"></span>
              <span class="c-hint"></span>
              <span class="spacer"></span>
              <button type="submit" class="send-btn" disabled>send</button>
            </div>
          </div>
        </form>
        <div class="agent-status"></div>
        <div class="sessions-panel hidden">
          <div class="sp-head">
            <span class="sp-title">omp sessions</span>
            <button class="a-btn sp-scope" data-scope="cwd">this folder</button>
            <button class="a-btn sp-scope" data-scope="all">all folders</button>
            <span class="spacer"></span>
            <button class="a-btn sp-close" title="Close (Esc)">×</button>
          </div>
          <input class="sp-filter" placeholder="Filter by title or folder" spellcheck="false" />
          <ul class="sp-list"></ul>
        </div>`;
      host.appendChild(el);
      this.el = el;
      this.$ = (s) => el.querySelector(s);
      this.log = this.$('.agent-log');
      this.input = this.$('textarea');
      this.sendBtn = this.$('.send-btn');
      this.$('.a-cwd').textContent = this.opts.cwd;

      this.$('form').addEventListener('submit', (e) => { e.preventDefault(); this._primary(); });
      this.input.addEventListener('input', () => { this.histPos = -1; this._autogrow(); this._popupForInput(); this._syncSend(); });
      this.input.addEventListener('paste', (e) => this._paste(e));
      this.input.addEventListener('blur', () => setTimeout(() => { if (!this.el.contains(document.activeElement)) this._closeMenu(); }, 150));
      el.addEventListener('keydown', (e) => this._keys(e));
      el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); el.classList.add('dropping'); } });
      el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('dropping'); });
      el.addEventListener('drop', (e) => this._drop(e));
      this.$('.a-new').addEventListener('click', () => this.newSession());
      this.$('.a-fork').addEventListener('click', () => this.fork());
      this.$('.a-sessions').addEventListener('click', () => this.openSessions());
      this.$('.a-tools').addEventListener('click', () => this.setToolView(TOOL_VIEWS[(TOOL_VIEWS.indexOf(this.toolView) + 1) % TOOL_VIEWS.length]));
      this.$('.a-attach').addEventListener('click', () => this.pickFiles());
      const mic = this.$('.a-mic');
      mic.addEventListener('mousedown', (e) => e.preventDefault()); // keep the caret in the message box
      mic.addEventListener('click', () => { if (this.dict) this.stopDictation(); else this.startDictation('toggle'); });
      this.input.addEventListener('keyup', (e) => this._spaceUp(e));
      this.$('.sp-close').addEventListener('click', () => this.closeSessions());
      this.el.querySelectorAll('.sp-scope').forEach((b) => b.addEventListener('click', () => this.openSessions(b.dataset.scope)));
      this.$('.sp-filter').addEventListener('input', () => this._drawSessions());
      this.$('.sp-filter').addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const first = this._matchingSessions()[0];
        if (first && first.sessionId !== this.sessionId) this.loadSession(first);
      });
      const find = this.$('.agent-find input');
      find.addEventListener('input', () => this._find(0));
      find.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); this._find(e.shiftKey ? -1 : 1); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.closeFind(); }
      });
      this.$('.f-next').addEventListener('click', () => this._find(1));
      this.$('.f-prev').addEventListener('click', () => this._find(-1));
      this.$('.f-close').addEventListener('click', () => this.closeFind());
      this.setToolView(this.toolView);
      this._drawStatus();
      this._hint();
    }

    _setStatus(text, state) {
      this.$('.a-status').textContent = text;
      this.$('.dot').className = `dot ${state || ''}`;
      this.opts.onState && this.opts.onState(state === 'busy' ? 'busy' : state === 'dead' ? 'dead' : 'live');
    }

    _atBottom() { return this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 80; }
    _append(node) {
      const stick = this._atBottom();
      this.log.querySelector('.empty-agent')?.remove();
      this.log.appendChild(node);
      if (stick) this.log.scrollTop = this.log.scrollHeight;
      return node;
    }
    _sys(text, cls = '') {
      const d = document.createElement('div');
      d.className = `msg system ${cls}`;
      d.textContent = text;
      return this._append(d);
    }

    _autogrow() {
      this.input.style.height = 'auto';
      this.input.style.height = Math.min(240, this.input.scrollHeight) + 'px';
    }

    _syncSend() {
      const text = this.input.value.trim();
      const has = !!text || this.attachments.length > 0;
      let label = 'send';
      if (this.busy) label = has ? (text.startsWith('!') ? 'run' : 'add') : 'stop';
      else if (text.startsWith('!')) label = 'run';
      this.sendBtn.textContent = label;
      this.sendBtn.classList.toggle('stop', label === 'stop');
      this.sendBtn.disabled = label !== 'stop' && (!has || (!this.sessionId && !text.startsWith('!')));
      this._hint();
    }

    _hint() {
      const h = this.$('.c-hint');
      if (!h) return;
      h.textContent = this.busy
        ? 'omp is working · Enter adds to this turn · Ctrl+Enter waits until it is done · Esc stop'
        : 'Enter send · hold Space to talk · Ctrl+R history · F5 retry';
    }

    // =====================================================================================
    // JSON-RPC plumbing (identical for live traffic and daemon replay)
    // =====================================================================================
    _send(obj) { window.magi.acp.send(this.id, JSON.stringify(obj)); }
    request(method, params) {
      const id = this.rpcId++;
      const msg = { jsonrpc: '2.0', id, method, params };
      this._sent(msg);
      this._send(msg);
      return new Promise((resolve, reject) => Object.assign(this.pending.get(id) || {}, { resolve, reject }));
    }
    notify(method, params) { const m = { jsonrpc: '2.0', method, params }; this._sent(m); this._send(m); }
    respond(id, result) { const m = { jsonrpc: '2.0', id, result }; this._sent(m); this._send(m); }
    respondError(id, code, message) { this._send({ jsonrpc: '2.0', id, error: { code, message } }); }
    note(obj) { this._noted(obj); window.magi.acp.note(this.id, JSON.stringify(obj)); }

    _event(type, payload, seq) {
      if (this.queue) { this.queue.push([type, payload, seq]); return; }
      if (seq !== undefined) { if (seq <= this.lastSeq) return; this.lastSeq = seq; }
      if (type === 'msg') this._line(payload);
      else if (type === 'stderr') this._stderr(payload);
      else this._exit(payload);
    }

    // Something this pane sent to omp.
    _sent(msg) {
      if (msg.method && msg.id !== undefined) {
        this.pending.set(msg.id, { method: msg.method, params: msg.params });
        if (msg.id >= this.rpcId) this.rpcId = msg.id + 1;
        const p = msg.params || {};
        switch (msg.method) {
          case 'session/prompt': return this._promptSent(p, null);
          case '_session/steering': {
            // Remember the bubble: if omp has no running turn to add it to, it is removed again.
            const el = this._promptSent(p, 'steered');
            (this.steerEls || (this.steerEls = new Map())).set(msg.id, el);
            return el;
          }
          case 'session/new': return this._setStatus('opening session…', 'busy');
          case 'session/load': return this._loadStarted(p);
          case 'session/fork': return this._setStatus('forking…', 'busy');
          default: return undefined;
        }
      }
      if (!msg.method && msg.id !== undefined && msg.result) this._answered(msg.id, msg.result);
    }

    // Something omp sent.
    _line(line) {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined) && !msg.method) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        this._result(p.method, p.params || {}, msg.result, msg.error, msg.id);
        if (msg.error) { if (p.reject) p.reject(Object.assign(new Error(msg.error.message || 'error'), { data: msg.error })); }
        else if (p.resolve) p.resolve(msg.result);
        return;
      }
      if (msg.method && msg.id !== undefined) return this._onRequest(msg);
      if (msg.method === 'session/update') return this._onUpdate(msg.params && msg.params.update);
      if (msg.method === '$/cancel_request') return this._requestWithdrawn(msg.params && msg.params.requestId);
      if (msg.method === 'elicitation/complete') return this._closeForms('done');
      if (msg.method && msg.method.startsWith('_omp/')) return this._ompNotice(msg.method, msg.params || {});
    }

    _result(method, params, result, error, id) {
      const errText = error && (error.message || JSON.stringify(error));
      switch (method) {
        case 'initialize':
          if (error) { this._sys(`handshake failed: ${errText}`, 'err'); this._setStatus('handshake failed', 'dead'); }
          else this.agentInfo = (result && result.agentInfo) || {};
          return;
        case 'session/new':
          if (error) { this._sys(`could not open a session: ${errText}`, 'err'); this._setStatus('no session', 'dead'); }
          else this._sessionOpened(result, { fresh: true });
          return;
        case 'session/load':
          return this._loadEnded(params, result, errText);
        case 'session/fork':
          if (error) { this._sys(`could not fork: ${errText}`, 'err'); this._setStatus('ready', 'live'); return; }
          this.sessionId = result.sessionId;
          if (result.configOptions) this._renderOptions(result.configOptions);
          this._sys(`forked into a new session ${shortId(result.sessionId)}: everything above is shared history, new messages go to the fork`);
          this._setStatus('ready', 'live');
          return this._syncSend();
        case 'session/prompt':
          return this._turnEnded(result, errText);
        case '_session/steering': {
          const el = this.steerEls && this.steerEls.get(id);
          if (this.steerEls) this.steerEls.delete(id);
          if (error || (result && result.outcome === 'failed')) {
            this._sys(`could not add that to omp's turn: ${errText || result.reason}`, 'err');
          } else if (result && result.outcome === 'promptRequired') {
            // omp had no turn running to add it to: it goes as a normal message instead, which
            // draws its own bubble, so this one goes. (When replaying, the record has that message.)
            if (el) el.remove();
            if (!this.replaying) this.request('session/prompt', { sessionId: this.sessionId, prompt: params.prompt }).catch(() => {});
          }
          return;
        }
        case '_omp/usage':
          if (!error && result) { this.limits = result.reports || []; this._drawStatus(); }
          return;
        case 'session/set_config_option':
        case 'session/set_model':
        case 'session/set_mode':
          if (error) {
            if (method !== 'session/set_config_option') this._sys(`could not change setting: ${errText}`, 'err');
            return;
          }
          if (result && result.configOptions) this._renderOptions(result.configOptions);
          return this._optionChanged(method, params);
        default:
          return undefined;
      }
    }

    _stderr(text) { this.stderrTail = (this.stderrTail + text).slice(-4000); }

    _exit(code) {
      if (!this.alive && this.exitShown) return;
      this.alive = false;
      this.exitShown = true;
      this.busy = false;
      this.sessionId = null;
      for (const p of this.pending.values()) if (p.reject) p.reject(new Error('omp exited'));
      this.pending.clear();
      this._closePrompts();
      this._setStatus(`omp exited (${code})`, 'dead');
      if (this.disposed) return;
      const d = this._sys(`omp exited (${code}). `, 'err');
      if (this.stderrTail.trim()) {
        const pre = document.createElement('div');
        pre.textContent = this.stderrTail.trim().split('\n').slice(-12).join('\n');
        d.appendChild(pre);
      }
      const b = document.createElement('button');
      b.textContent = 'restart';
      b.addEventListener('click', () => this.start());
      d.appendChild(b);
      this._syncSend();
    }

    lost() { if (this.alive) this._exit('daemon stopped'); }

    // =====================================================================================
    // Lifecycle
    // =====================================================================================
    async start() {
      this._setStatus('starting omp…', 'busy');
      this.stderrTail = '';
      this.lastSeq = 0;
      this.pending.clear();
      this.rpcId = 1;
      this.sessionId = null;
      this.exitShown = false;
      const r = await window.magi.acp.start({ id: this.id, cwd: this.opts.cwd, meta: { kind: 'agent' } });
      if (!r.ok) { this._sys(`could not start omp: ${r.error}`, 'err'); this._setStatus('omp failed to start', 'dead'); return; }
      this.alive = true;
      try {
        await this.request('initialize', {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
            elicitation: { form: {} },
          },
          clientInfo: { name: 'magi-sys', title: 'MAGI_SYS', version: '0.3.0' },
        });
        await this.request('session/new', { cwd: this.opts.cwd, mcpServers: [] });
      } catch { /* _result already said what went wrong */ }
    }

    async attach() {
      this.queue = [];
      this._setStatus('reattaching…', 'busy');
      const r = await window.magi.session.attach(this.id);
      const queued = this.queue;
      this.queue = null;
      if (!r || r.kind !== 'acp') { this.start(); return; }
      this.log.innerHTML = '';
      this.replaying = true;
      this.alive = r.alive;
      if (r.trimmed) this._sys(`${r.trimmed} older streamed updates were trimmed to save memory`);
      for (const e of r.log) {
        try {
          if (e.d === 'o') this._sent(JSON.parse(e.l));
          else if (e.d === 'i') this._line(e.l);
          else if (e.d === 'e') this._stderr(e.l);
          else if (e.d === 'x') this._exit(e.l);
          else if (e.d === 'n') this._noted(JSON.parse(e.l));
        } catch (err) { console.error('replay', err); }
      }
      this.replaying = false;
      this.lastSeq = r.seq;
      for (const [type, payload, s] of queued) this._event(type, payload, s);
      if (this.alive) this._setStatus(this.busy ? 'working…' : this.sessionId ? 'ready' : 'starting omp…', this.busy ? 'busy' : 'live');
      this._syncSend();
      requestAnimationFrame(() => { this.log.scrollTop = this.log.scrollHeight; });
    }

    newSession() {
      if (!this.alive) return this.start();
      if (this.busy) this.cancel();
      this.followUps = [];
      this._drawQueue();
      return this.request('session/new', { cwd: this.opts.cwd, mcpServers: [] }).catch(() => {});
    }

    fork() {
      if (!this.sessionId) return;
      if (this.busy) { this._sys('wait for omp to finish (or press Esc) before forking'); return; }
      this.request('session/fork', { sessionId: this.sessionId, cwd: this.opts.cwd, mcpServers: [] }).catch(() => {});
    }

    loadSession(s) {
      if (!this.alive) return;
      if (this.busy) this.cancel();
      this.followUps = [];
      this._drawQueue();
      this.closeSessions();
      this.request('session/load', { sessionId: s.sessionId, cwd: s.cwd || this.opts.cwd, mcpServers: [] }).catch(() => {});
    }

    _loadStarted(p) {
      this.log.innerHTML = '';
      this.tools.clear();
      this.current = null;
      this.loading = true;
      this.sessionId = null;
      this.$('.agent-plan').classList.add('hidden');
      if (p.cwd && p.cwd !== this.opts.cwd) {
        this.opts.cwd = p.cwd;
        this.opts.onCwd && this.opts.onCwd(p.cwd);
      }
      this._setStatus('loading session…', 'busy');
    }

    _loadEnded(params, result, errText) {
      this.loading = false;
      this.current = null;
      if (errText) {
        this._sys(`could not open that session: ${errText}`, 'err');
        this._setStatus('no session', 'dead');
        return;
      }
      this.sessionId = params.sessionId;
      if (result && result.configOptions) this._renderOptions(result.configOptions);
      this._sys(`resumed session ${shortId(params.sessionId)} · ${shortPath(params.cwd)}`);
      this._setStatus('ready', 'live');
      this._syncSend();
      this._refreshLimits();
      if (!this.replaying) { this.log.scrollTop = this.log.scrollHeight; this.input.focus(); }
    }

    _sessionOpened(s) {
      if (this.sessionId) this.log.innerHTML = ''; // a fresh session replaces the old transcript
      this.sessionId = s.sessionId;
      this.tools.clear();
      this.current = null;
      this.usage = null;
      this.$('.agent-plan').classList.add('hidden');
      this._renderOptions(s.configOptions || []);
      const v = this.agentInfo && this.agentInfo.version ? ` v${this.agentInfo.version}` : '';
      this.log.querySelector('.empty-agent')?.remove();
      this._sys(`omp${v} · session ${shortId(s.sessionId)} · ${this.opts.cwd}`);
      this._setStatus('ready', 'live');
      this.opts.onTitle && this.opts.onTitle('omp');
      this._syncSend();
      this._drawStatus();
      this._refreshLimits();
      if (!this.replaying) this.input.focus();
    }

    // =====================================================================================
    // Settings: model, thinking, mode (and anything else omp offers as a config option)
    // =====================================================================================
    _renderOptions(options) {
      this.configOptions = options;
      const box = this.$('.a-opts');
      const order = { model: 0, thought_level: 1, mode: 2 };
      const sorted = [...options].filter((o) => o.type === 'select')
        .sort((a, b) => (order[a.category] ?? 9) - (order[b.category] ?? 9));
      box.innerHTML = '';
      for (const opt of sorted) {
        const wrap = document.createElement('label');
        wrap.className = `a-opt a-opt-${opt.category || opt.id}`;
        if (opt.category === 'thought_level') wrap.innerHTML = '<span class="o-label">think</span>';
        const sel = document.createElement('select');
        sel.dataset.configId = opt.id;
        sel.dataset.category = opt.category || opt.id;
        sel.title = `${opt.name || opt.id}\n` + (opt.options || []).map((o) => `${o.name}: ${o.description || o.value}`).join('\n');
        for (const o of opt.options || []) {
          const e = document.createElement('option');
          e.value = o.value; e.textContent = o.name; e.title = o.description || '';
          sel.appendChild(e);
        }
        sel.value = opt.currentValue;
        sel.addEventListener('change', () => this.setOption(opt.id, sel.value));
        wrap.appendChild(sel);
        box.appendChild(wrap);
      }
      this._drawStatus();
    }

    _select(category) { return this.el.querySelector(`.a-opts select[data-category="${category}"]`); }

    async setOption(configId, value) {
      if (!this.sessionId) return;
      try {
        await this.request('session/set_config_option', { sessionId: this.sessionId, configId, value });
      } catch {
        const fallback = configId === 'model' ? ['session/set_model', { sessionId: this.sessionId, modelId: value }]
          : configId === 'mode' ? ['session/set_mode', { sessionId: this.sessionId, modeId: value }] : null;
        if (fallback) await this.request(...fallback).catch(() => {});
      }
    }

    _optionChanged(method, params) {
      const configId = method === 'session/set_model' ? 'model' : method === 'session/set_mode' ? 'mode' : params.configId;
      const value = params.value ?? params.modelId ?? params.modeId;
      const sel = this.el.querySelector(`.a-opts select[data-config-id="${configId}"]`);
      let name = value;
      if (sel) {
        sel.value = value;
        if (sel.selectedOptions[0]) name = sel.selectedOptions[0].textContent;
      }
      const label = sel && sel.dataset.category === 'thought_level' ? 'thinking' : configId;
      const d = this._sys('');
      d.innerHTML = `${esc(label)} <span class="s-arrow">→</span> <span class="s-val">${esc(name)}</span>`;
      this._drawStatus();
    }

    // Step through a picker's options, like omp's Ctrl+P (model) and Shift+Tab (thinking).
    cycle(category, dir = 1) {
      const sel = this._select(category);
      if (!sel || !sel.options.length) return;
      const i = (sel.selectedIndex + dir + sel.options.length) % sel.options.length;
      this.setOption(sel.dataset.configId, sel.options[i].value);
    }

    toggleThinking() {
      const sel = this._select('thought_level');
      if (!sel) return;
      if (sel.value !== 'off') { this.lastThinking = sel.value; this.setOption(sel.dataset.configId, 'off'); }
      else this.setOption(sel.dataset.configId, this.lastThinking || 'high');
    }

    // =====================================================================================
    // Sending: prompts, steering, follow-ups, retry
    // =====================================================================================
    _primary() {
      const text = this.input.value.trim();
      if (this.busy && !text && !this.attachments.length) return this.cancel();
      if (text.startsWith('!')) return this._takeInput() && this.runBang(text);
      const local = text.match(/^\/(\S+)\s*([\s\S]*)$/);
      if (local && LOCAL_COMMANDS.some((c) => c.name === local[1]) && !this.attachments.length) {
        this._takeInput();
        return this.runLocal(local[1], local[2].trim());
      }
      if (this.busy) return this.steer();
      return this.submit();
    }

    runLocal(name, arg) {
      switch (name) {
        case 'resume': return this.openSessions(undefined, arg);
        case 'new': return this.newSession();
        case 'fork': return this.fork();
        case 'copy': {
          const last = [...this.log.querySelectorAll('.msg.assistant')].pop();
          const text = this.current && this.current.kind === 'assistant' ? this.current.text : last ? last.innerText : '';
          if (!text) return this._sys('nothing to copy yet');
          navigator.clipboard.writeText(text);
          return this._sys("copied omp's last answer");
        }
        case 'hotkeys': {
          const d = this._sys('');
          d.classList.add('hotkeys');
          d.innerHTML = HOTKEYS.map(([k, v]) => `<div><kbd>${esc(k)}</kbd><span>${esc(v)}</span></div>`).join('');
          this.log.scrollTop = this.log.scrollHeight;
          return d;
        }
        default: return undefined;
      }
    }

    // Take the editor's text and attachments, clearing the editor.
    _takeInput() {
      const text = this.input.value.trim();
      const atts = this.attachments;
      if (!text && !atts.length) return null;
      this.input.value = '';
      this.attachments = [];
      this._drawAttachments();
      this._autogrow();
      this._closeMenu();
      this.histPos = -1;
      if (text) {
        this.history = this.history.filter((h) => h !== text);
        this.history.push(text);
        if (this.history.length > 500) this.history.splice(0, this.history.length - 500);
        try { localStorage.setItem(HISTORY_KEY, JSON.stringify(this.history)); } catch {}
      }
      this._syncSend();
      return { text, atts };
    }

    async _blocks({ text, atts }) {
      // @mentions of files in the working folder travel as their contents, like in omp's terminal.
      const mentioned = [...text.matchAll(/(^|\s)@([^\s@]+)/g)].map((m) => m[2].replace(/[),.;:]+$/, ''));
      const have = new Set(atts.map((a) => a.mention));
      for (const m of mentioned) {
        if (have.has(m) || m.endsWith('/')) continue;
        const r = await window.magi.files.read(this.opts.cwd, m);
        if (r && r.ok) atts.push({ ...r, mention: m });
      }
      const blocks = [];
      if (text) blocks.push({ type: 'text', text });
      for (const a of atts) {
        if (a.kind === 'image') blocks.push({ type: 'image', data: a.data, mimeType: a.mimeType, uri: a.uri });
        else blocks.push({ type: 'resource', resource: { uri: a.uri, mimeType: a.mimeType || 'text/plain', text: a.text } });
      }
      return blocks;
    }

    async submit(taken) {
      const input = taken || this._takeInput();
      if (!input || !this.sessionId) return;
      // Busy from this moment, so a message typed while files are read is steered, not sent twice.
      this.busy = true;
      this._syncSend();
      const prompt = await this._blocks(input);
      if (!prompt.length) { this.busy = false; this._syncSend(); return; }
      this.request('session/prompt', { sessionId: this.sessionId, prompt }).catch(() => {});
    }

    // Enter while omp works: inject the message into the running turn (omp's steering).
    async steer() {
      const input = this._takeInput();
      if (!input || !this.sessionId) return;
      const prompt = await this._blocks(input);
      this.request('_session/steering', { sessionId: this.sessionId, prompt, _meta: { steering: { queue: 'steering' } } }).catch(() => {});
    }

    // Ctrl+Enter: hold the message until omp finishes, then send it.
    queueFollowUp() {
      const input = this._takeInput();
      if (!input) return;
      if (!this.busy) { this.submit(input); return; }
      this.followUps.push(input);
      this._drawQueue();
    }

    // Alt+Up: pull the last queued message back into the editor.
    dequeue() {
      const item = this.followUps.pop();
      if (!item) return false;
      this.input.value = item.text;
      this.attachments = item.atts;
      this._drawAttachments();
      this._drawQueue();
      this._autogrow();
      this._syncSend();
      this.input.focus();
      return true;
    }

    _drawQueue() {
      const box = this.$('.agent-queue');
      if (!this.followUps.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
      box.classList.remove('hidden');
      box.innerHTML = `<div class="q-title">queued, sent when omp finishes · Alt+Up to edit</div>` +
        this.followUps.map((f, i) => `<div class="q-row"><span class="q-text">${esc(f.text || '(attachments)')}</span>${f.atts.length ? `<span class="q-att">+${f.atts.length}</span>` : ''}<button class="a-btn q-x" data-i="${i}" title="Remove">×</button></div>`).join('');
      box.querySelectorAll('.q-x').forEach((b) => b.addEventListener('click', () => { this.followUps.splice(+b.dataset.i, 1); this._drawQueue(); }));
    }

    // F5 / Alt+R: send the last message again (stopping the current turn first if needed).
    retry() {
      if (!this.lastPrompt || !this.sessionId) return;
      if (this.busy) { this.retryAfterCancel = this.lastPrompt; this.cancel(); return; }
      this.request('session/prompt', { sessionId: this.sessionId, prompt: this.lastPrompt }).catch(() => {});
    }

    cancel() {
      if (!this.sessionId) return;
      this.notify('session/cancel', { sessionId: this.sessionId });
      this._closePrompts(true);
    }

    _promptSent(params, tag) {
      const prompt = (params && params.prompt) || [];
      if (!tag) this.lastPrompt = prompt;
      rememberLabel(params && params.sessionId, prompt.filter((c) => c.type === 'text').map((c) => c.text).join(' '));
      const el = this._userMsg(prompt, tag);
      this.current = null;
      if (!tag) {
        this.busy = true;
        this._syncSend();
        this._setStatus('working…', 'busy');
      }
      return el;
    }

    _turnEnded(result, errText) {
      const reason = result && result.stopReason;
      if (reason && reason !== 'end_turn') this._sys(`stopped: ${reason.replace(/_/g, ' ')}`);
      if (errText && this.alive) this._sys(`error: ${errText}`, 'err');
      if (result && result.usage) this.lastTurnUsage = result.usage;
      this.busy = false;
      this.current = null;
      this._closePrompts();
      if (this.alive) this._setStatus('ready', 'live');
      this._syncSend();
      this._drawStatus();
      if (this.replaying) return;
      this._refreshLimits();
      if (this.retryAfterCancel) {
        const p = this.retryAfterCancel;
        this.retryAfterCancel = null;
        setTimeout(() => this.request('session/prompt', { sessionId: this.sessionId, prompt: p }).catch(() => {}));
      } else if (this.followUps.length) {
        const next = this.followUps.shift();
        this._drawQueue();
        setTimeout(() => this.submit(next));
      }
    }

    _refreshLimits() {
      if (this.replaying || !this.alive) return;
      if (this.limitsAt && Date.now() - this.limitsAt < 60000) return;
      this.limitsAt = Date.now();
      this.request('_omp/usage', {}).catch(() => {});
    }

    // =====================================================================================
    // !commands, run through `omp bash` like the terminal UI. `!cmd` adds the output to the
    // next message; `!!cmd` only shows it.
    // =====================================================================================
    async runBang(text) {
      const keep = !text.startsWith('!!');
      const command = text.replace(/^!!?/, '').trim();
      if (!command) return;
      const runId = `${this.id}-sh-${Date.now().toString(36)}`;
      const card = this._bangCard(command, keep);
      this.bangs.set(runId, { card, command, keep, out: '' });
      shellRuns.set(runId, this);
      const r = await window.magi.shell.run({ runId, command, cwd: this.opts.cwd });
      if (!r.ok) this._bangExit(runId, r.error);
    }

    _bangCard(command, keep) {
      const el = document.createElement('div');
      el.className = 'tool bang in_progress';
      el.innerHTML = `<div class="tool-head"><span class="t-kind">!</span><span class="t-title"></span><span class="t-status">running</span></div><div class="tool-body"><pre></pre></div>`;
      el.querySelector('.t-title').textContent = `${command}${keep ? '' : '   (not shared with omp)'}`;
      el.querySelector('.tool-head').addEventListener('click', () => el.classList.toggle('collapsed'));
      this._append(el);
      return el;
    }

    _bangData(runId, data) {
      const b = this.bangs.get(runId);
      if (!b) return;
      b.out = (b.out + data).slice(-256 * 1024);
      const stick = this._atBottom();
      b.card.querySelector('pre').textContent = b.out;
      if (stick) this.log.scrollTop = this.log.scrollHeight;
    }

    _bangExit(runId, code) {
      const b = this.bangs.get(runId);
      if (!b) return;
      this.bangs.delete(runId);
      shellRuns.delete(runId);
      b.card.remove();
      const out = b.out.slice(-64 * 1024);
      this.note({ type: 'bang', command: b.command, output: out, code, keep: b.keep });
      if (b.keep) {
        this.attachments.push({
          kind: 'shell', name: b.command, uri: `magi://shell/${encodeURIComponent(b.command)}`, mimeType: 'text/plain',
          text: `$ ${b.command}\n${out}${out.endsWith('\n') ? '' : '\n'}(exit ${code})`,
        });
        this._drawAttachments();
        this._syncSend();
      }
    }

    // Notes recorded in the daemon (for replay), drawn the same way live.
    _noted(n) {
      if (!n || n.type !== 'bang') return;
      const el = this._bangCard(n.command, n.keep);
      el.classList.remove('in_progress');
      el.classList.add(n.code === 0 ? 'completed' : 'failed');
      if (this.toolView !== 'detailed' && (n.output || '').length > 1200) el.classList.add('collapsed');
      el.querySelector('pre').textContent = n.output || '(no output)';
      el.querySelector('.t-status').textContent = n.code === 0 ? 'done' : `exit ${n.code}`;
    }

    // =====================================================================================
    // Attachments: paste, drop, pick, @mention
    // =====================================================================================
    async addPath(full) {
      const r = await window.magi.files.read(this.opts.cwd, full);
      if (!r || !r.ok) { this._sys(`could not attach ${full}: ${r ? r.error : 'unknown error'}`, 'err'); return; }
      this.attachments.push(r);
      this._drawAttachments();
      this._syncSend();
    }

    async pickFiles() {
      const files = await window.magi.files.pick(this.opts.cwd);
      for (const f of files) await this.addPath(f);
      this.input.focus();
    }

    _readImageFile(file) {
      return new Promise((resolve) => {
        const fr = new FileReader();
        fr.onload = () => {
          const [, mimeType, data] = String(fr.result).match(/^data:([^;]+);base64,(.*)$/) || [];
          resolve(data ? { kind: 'image', name: file.name || 'pasted image', mimeType, data, uri: `magi://paste/${Date.now()}` } : null);
        };
        fr.onerror = () => resolve(null);
        fr.readAsDataURL(file);
      });
    }

    async _paste(e) {
      const files = [...(e.clipboardData && e.clipboardData.files || [])];
      const images = files.filter((f) => f.type.startsWith('image/'));
      if (!images.length) return;
      e.preventDefault();
      for (const f of images) {
        const a = await this._readImageFile(f);
        if (a) this.attachments.push(a);
      }
      this._drawAttachments();
      this._syncSend();
    }

    async _drop(e) {
      e.preventDefault();
      this.el.classList.remove('dropping');
      for (const f of [...e.dataTransfer.files]) {
        const p = window.magi.files.pathOf(f);
        if (p) await this.addPath(p);
        else if (f.type.startsWith('image/')) { const a = await this._readImageFile(f); if (a) this.attachments.push(a); }
      }
      this._drawAttachments();
      this._syncSend();
      this.input.focus();
    }

    _drawAttachments() {
      const row = this.$('.attach-row');
      if (!this.attachments.length) { row.classList.add('hidden'); row.innerHTML = ''; return; }
      row.classList.remove('hidden');
      row.innerHTML = this.attachments.map((a, i) => {
        const thumb = a.kind === 'image' ? `<img src="data:${a.mimeType};base64,${a.data}" alt="" />` : `<span class="c-glyph">${a.kind === 'shell' ? '!' : '◇'}</span>`;
        return `<span class="chip" title="${esc(a.path || a.name)}">${thumb}<span class="c-name">${esc(a.name)}</span>${a.truncated ? '<span class="c-warn">truncated</span>' : ''}<button type="button" class="c-x" data-i="${i}" title="Remove">×</button></span>`;
      }).join('');
      row.querySelectorAll('.c-x').forEach((b) => b.addEventListener('click', () => {
        this.attachments.splice(+b.dataset.i, 1);
        this._drawAttachments();
        this._syncSend();
      }));
    }

    // =====================================================================================
    // Popup menu: slash commands, @files, history search
    // =====================================================================================
    _openMenu(kind, title, items, onPick) {
      if (!items.length) { this._closeMenu(); return; }
      this.menu = { kind, items, onPick, sel: 0 };
      this.$('.slash-menu .m-title').textContent = title;
      this._drawMenu();
      this.$('.slash-menu').classList.remove('hidden');
    }
    _drawMenu() {
      const m = this.menu;
      const ul = this.$('.slash-menu ul');
      ul.innerHTML = m.items.map((it, i) =>
        `<li data-i="${i}" class="${i === m.sel ? 'sel' : ''}"><span class="s-name">${esc(it.label)}</span><span class="s-desc">${esc(it.desc || '')}</span></li>`).join('');
      ul.querySelectorAll('li').forEach((li) => li.addEventListener('mousedown', (e) => { e.preventDefault(); this._pickMenu(+li.dataset.i); }));
      ul.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
    }
    _pickMenu(i) {
      const m = this.menu;
      if (!m || !m.items[i]) return;
      this._closeMenu();
      m.onPick(m.items[i]);
      this._autogrow();
      this._syncSend();
      this.input.focus();
    }
    _closeMenu() { this.menu = null; this.$('.slash-menu').classList.add('hidden'); }

    _popupForInput() {
      const v = this.input.value;
      const caret = this.input.selectionStart;
      const before = v.slice(0, caret);
      const slash = v.match(/^\/(\S*)$/);
      if (slash) {
        const q = slash[1].toLowerCase();
        const local = new Set(LOCAL_COMMANDS.map((c) => c.name));
        const all = [...LOCAL_COMMANDS, ...this.commands.filter((c) => !local.has(c.name))];
        // Commands that start with what was typed come first.
        const matches = all.filter((c) => c.name.toLowerCase().includes(q))
          .sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)));
        const items = matches.slice(0, 40)
          .map((c) => ({ label: `/${c.name}`, desc: c.description || c.hint || (c.input && c.input.hint) || '', value: c.name }));
        return this._openMenu('slash', 'commands', items, (it) => { this.input.value = `/${it.value} `; });
      }
      const at = before.match(/(^|\s)@([^\s@]*)$/);
      if (at) {
        const q = at[2];
        clearTimeout(this.atTimer);
        this.atTimer = setTimeout(async () => {
          const files = await window.magi.files.list(this.opts.cwd, q);
          if (this.input.value.slice(0, this.input.selectionStart) !== before) return;
          this._openMenu('files', `files in ${this.opts.cwd.split(/[\\/]/).filter(Boolean).pop()}`, files.slice(0, 40).map((f) => ({ label: f, value: f })), (it) => {
            const start = caret - q.length;
            const insert = it.value + (it.value.endsWith('/') ? '' : ' ');
            this.input.value = v.slice(0, start) + insert + v.slice(caret);
            const pos = start + insert.length;
            this.input.setSelectionRange(pos, pos);
            if (it.value.endsWith('/')) this._popupForInput();
          });
        }, 60);
        return undefined;
      }
      if (this.menu && this.menu.kind !== 'history') this._closeMenu();
      return undefined;
    }

    historySearch() {
      const q = this.input.value.trim().toLowerCase();
      const items = [...this.history].reverse().filter((h) => !q || h.toLowerCase().includes(q)).slice(0, 50)
        .map((h) => ({ label: h.replace(/\s+/g, ' ').slice(0, 140), value: h }));
      if (!items.length) { this._sys(q ? 'no earlier messages match' : 'no message history yet'); return; }
      this._openMenu('history', 'history · type to filter, Enter to use', items, (it) => { this.input.value = it.value; });
    }

    _historyStep(dir) {
      if (!this.history.length) return false;
      if (this.histPos === -1) { if (dir > 0) return false; this.draft = this.input.value; this.histPos = this.history.length; }
      const next = this.histPos + dir;
      if (next < 0) return true;
      if (next >= this.history.length) { this.histPos = -1; this.input.value = this.draft || ''; }
      else { this.histPos = next; this.input.value = this.history[next]; }
      this._autogrow();
      this._syncSend();
      const end = this.input.value.length;
      this.input.setSelectionRange(end, end);
      return true;
    }

    // =====================================================================================
    // Keys (omp's terminal hotkeys, where they make sense in a window)
    // =====================================================================================
    _keys(e) {
      const inInput = e.target === this.input;
      const k = e.key;
      const ctrl = e.ctrlKey || e.metaKey;
      const menu = this.menu;

      if (!this.$('.sessions-panel').classList.contains('hidden') && k === 'Escape') { e.preventDefault(); this.closeSessions(); return; }
      if (inInput && this._spaceDown(e)) return;

      if (menu && inInput) {
        if (k === 'ArrowDown' || k === 'ArrowUp') {
          e.preventDefault();
          menu.sel = (menu.sel + (k === 'ArrowDown' ? 1 : -1) + menu.items.length) % menu.items.length;
          this._drawMenu();
          return;
        }
        // Enter on a command that is already typed out in full runs it instead of completing it again.
        const typedInFull = menu.kind === 'slash' && k === 'Enter' && menu.items[menu.sel] &&
          this.input.value.trim() === `/${menu.items[menu.sel].value}`;
        if (typedInFull) this._closeMenu();
        else if (k === 'Tab' || (k === 'Enter' && !e.shiftKey && !ctrl)) { e.preventDefault(); this._pickMenu(menu.sel); return; }
        if (k === 'Escape' && this.menu) { e.preventDefault(); this._closeMenu(); return; }
      }

      const act = (fn) => { e.preventDefault(); e.stopPropagation(); fn(); };

      // Approve a pending permission (omp: Ctrl+Enter / Ctrl+Q) when the editor is empty.
      const pendingPerm = this.log.querySelector('.perm:not(.done)');
      if (ctrl && (k === 'Enter' || k.toLowerCase() === 'q') && pendingPerm && !this.input.value.trim()) {
        return act(() => pendingPerm.querySelector('button.primary, button')?.click());
      }

      if (inInput) {
        if (k === 'Enter' && !e.shiftKey && !ctrl && !e.altKey && !e.isComposing) return act(() => this._primary());
        if (ctrl && (k === 'Enter' || k.toLowerCase() === 'q')) return act(() => this.queueFollowUp());
        if (ctrl && k.toLowerCase() === 'j') return act(() => this._insert('\n'));
        if (ctrl && !e.shiftKey && k.toLowerCase() === 'u') return act(() => this._kill('start'));
        if (ctrl && !e.shiftKey && k.toLowerCase() === 'k') return act(() => this._kill('end'));
        if (ctrl && !e.shiftKey && k.toLowerCase() === 'y') return act(() => this._insert(this.killRing));
        if (k === 'ArrowUp' && !ctrl && !e.altKey && !e.shiftKey && !this.input.value.slice(0, this.input.selectionStart).includes('\n')) {
          if (this._historyStep(-1)) { e.preventDefault(); return; }
        }
        if (k === 'ArrowDown' && !ctrl && !e.altKey && !e.shiftKey && this.histPos !== -1 && !this.input.value.slice(this.input.selectionEnd).includes('\n')) {
          if (this._historyStep(1)) { e.preventDefault(); return; }
        }
        if (e.shiftKey && k === 'ArrowUp' && !this.input.value && this.followUps.length) return act(() => this.dequeue());
      }

      if (k === 'Escape') {
        if (this.bangs.size) return act(() => { for (const id of this.bangs.keys()) window.magi.shell.kill(id); });
        if (this.busy) return act(() => this.cancel());
        return undefined;
      }
      if (e.altKey && k === 'ArrowUp') return act(() => this.dequeue());
      const inField = !inInput && /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(e.target.tagName);
      if (e.shiftKey && !ctrl && k === 'Tab' && !inField) return act(() => this.cycle('thought_level', 1));
      if (ctrl && !e.shiftKey && k.toLowerCase() === 't') return act(() => this.toggleThinking());
      if (ctrl && !e.shiftKey && k.toLowerCase() === 'p') return act(() => this.cycle('model', 1));
      if (e.altKey && k.toLowerCase() === 'm') return act(() => { const s = this._select('model'); if (s) { s.focus(); try { s.showPicker(); } catch {} } });
      if (ctrl && !e.shiftKey && k.toLowerCase() === 'o') return act(() => this.setToolView(this.toolView === 'detailed' ? 'concise' : 'detailed'));
      if (ctrl && !e.shiftKey && k.toLowerCase() === 'r') return act(() => this.historySearch());
      if (k === 'F5' || (e.altKey && k.toLowerCase() === 'r')) return act(() => this.retry());
      if (e.altKey && k === '/') return act(() => this.openFind());
      if (e.altKey && k === 'PageUp') return act(() => this._jumpPrompt(-1));
      if (e.altKey && k === 'PageDown') return act(() => this._jumpPrompt(1));
      if (k === 'PageUp' && !e.altKey) return act(() => { this.log.scrollTop -= this.log.clientHeight * 0.9; });
      if (k === 'PageDown' && !e.altKey) return act(() => { this.log.scrollTop += this.log.clientHeight * 0.9; });
      if (ctrl && k === 'ArrowUp') return act(() => { this.log.scrollTop -= 40; });
      if (ctrl && k === 'ArrowDown') return act(() => { this.log.scrollTop += 40; });
      if (ctrl && k === 'Home' && (!inInput || !this.input.value)) return act(() => { this.log.scrollTop = 0; });
      if (ctrl && k === 'End' && (!inInput || !this.input.value)) return act(() => { this.log.scrollTop = this.log.scrollHeight; });
      if (e.altKey && e.shiftKey && k.toLowerCase() === 'c') return act(() => navigator.clipboard.writeText(this.input.value));
      if (e.altKey && e.shiftKey && k.toLowerCase() === 'l') return act(() => {
        const v = this.input.value; const s = v.lastIndexOf('\n', this.input.selectionStart - 1) + 1;
        const end = v.indexOf('\n', this.input.selectionStart);
        navigator.clipboard.writeText(v.slice(s, end < 0 ? v.length : end));
      });
      return undefined;
    }

    // =====================================================================================
    // Push-to-talk (omp's speech-to-text, like holding Space in its terminal)
    // =====================================================================================
    // Returns true when the key was handled here.
    _spaceDown(e) {
      const k = e.key;
      if (this.dict) {
        e.preventDefault();
        if (k === 'Escape') this.stopDictation(true);
        else if (k === 'Enter' && this.dict.mode === 'toggle') this.stopDictation();
        return true; // other keys wait until the recording is finished
      }
      const plainSpace = k === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.isComposing;
      if (plainSpace) {
        e.preventDefault();
        if (!e.repeat && !this.spaceTimer) {
          this.spaceTimer = setTimeout(() => { this.spaceTimer = null; this.startDictation('hold'); }, HOLD_MS);
        }
        return true;
      }
      // Another key while Space is down and undecided (fast typing): it was an ordinary space.
      if (this.spaceTimer) this._typeSpace();
      return false;
    }

    _spaceUp(e) {
      if (e.key !== ' ') return;
      if (this.spaceTimer) this._typeSpace();
      else if (this.dict && this.dict.mode === 'hold') this.stopDictation();
    }

    _typeSpace() {
      clearTimeout(this.spaceTimer);
      this.spaceTimer = null;
      const { selectionStart: a, selectionEnd: b } = this.input;
      this.input.setRangeText(' ', a, b, 'end');
      this.input.dispatchEvent(new Event('input'));
    }

    async startDictation(mode) {
      if (this.dict || dictOwner) return;
      const v = this.input.value;
      const captureId = `${this.id}-mic-${Date.now().toString(36)}`;
      this.dict = {
        mode, captureId, state: 'starting', text: '',
        pre: v.slice(0, this.input.selectionStart), post: v.slice(this.input.selectionEnd),
      };
      dictOwner = this;
      this.input.readOnly = true;
      this._closeMenu();
      this._drawDict();
      const r = await window.magi.dictation.start(captureId);
      const d = this.dict;
      if (!d || d.captureId !== captureId || r.ok) return;
      // Released before the microphone opened: the stop already handled it.
      if (d.stopping && /cancel/i.test(r.error || '')) return;
      this._endDict();
      this._sys(`speech-to-text: ${r.error}`, 'err');
    }

    async stopDictation(discard) {
      const d = this.dict;
      if (!d || d.stopping) return;
      d.stopping = true;
      d.discard = !!discard;
      d.state = discard ? 'cancelled' : 'transcribing';
      this._drawDict();
      const r = await window.magi.dictation.stop();
      if (this.dict !== d) return;
      if (d.discard) this._placeDict('');
      else if (r.ok) this._placeDict(r.text ?? d.text);
      else { this._placeDict(d.text); this._sys(`speech-to-text: ${r.error}`, 'err'); }
      this._endDict();
    }

    _dictEvent(m) {
      const d = this.dict;
      if (!d) return;
      if (m.captureId && m.captureId !== d.captureId) return;
      if (m.type === 'dictation_state') { d.state = m.state; this._drawDict(); return; }
      if (m.type === 'dictation_transcript') { d.text = m.text || ''; if (!d.discard) this._placeDict(d.text); return; }
      if (m.type === 'dictation_end') {
        d.text = m.text || d.text;
        if (d.stopping) return; // stopDictation() finishes up
        // omp ended the recording by itself (or its helper went away).
        this._placeDict(d.text);
        this._endDict();
        if (m.error) this._sys(`speech-to-text: ${m.error}`, 'err');
      }
    }

    // Show the transcript where the caret was, with spaces around it as needed.
    _placeDict(text) {
      const d = this.dict;
      const t = (text || '').trim();
      const left = t && d.pre && !/\s$/.test(d.pre) ? ' ' : '';
      const right = t && d.post && !/^\s/.test(d.post) ? ' ' : '';
      this.input.value = d.pre + left + t + right + d.post;
      const caret = (d.pre + left + t).length;
      this.input.setSelectionRange(caret, caret);
      this._autogrow();
      this._syncSend();
    }

    _endDict() {
      this.dict = null;
      if (dictOwner === this) dictOwner = null;
      this.input.readOnly = false;
      this._drawDict();
      this.input.focus();
    }

    _drawDict() {
      const d = this.dict;
      const form = this.$('.agent-composer');
      form.classList.toggle('dictating', !!d);
      this.$('.a-mic').classList.toggle('on', !!d);
      const label = !d ? ''
        : d.state === 'starting' ? 'starting the microphone…'
        : d.state === 'transcribing' ? 'transcribing…'
        : d.state === 'cancelled' ? 'cancelled'
        : d.mode === 'hold' ? 'listening · release Space to finish · Esc cancels'
        : 'listening · click mic or press Enter to finish · Esc cancels';
      const st = this.$('.dict-status');
      st.textContent = label;
      st.className = `dict-status ${d ? d.state : ''}`;
    }

    _insert(text) {
      if (!text) return;
      const { selectionStart: s, selectionEnd: e } = this.input;
      this.input.setRangeText(text, s, e, 'end');
      this._autogrow();
      this._syncSend();
    }

    _kill(dir) {
      const v = this.input.value;
      const c = this.input.selectionStart;
      if (dir === 'start') {
        const s = v.lastIndexOf('\n', c - 1) + 1;
        this.killRing = v.slice(s, c);
        this.input.setRangeText('', s, c, 'end');
      } else {
        let e = v.indexOf('\n', c);
        if (e < 0) e = v.length;
        if (e === c && e < v.length) e++;
        this.killRing = v.slice(c, e);
        this.input.setRangeText('', c, e, 'end');
      }
      this._autogrow();
      this._syncSend();
    }

    _jumpPrompt(dir) {
      const prompts = [...this.log.querySelectorAll('.msg.user')];
      if (!prompts.length) return;
      const top = this.log.scrollTop + 4;
      let target;
      if (dir < 0) target = [...prompts].reverse().find((p) => p.offsetTop < top - 8) || prompts[0];
      else target = prompts.find((p) => p.offsetTop > top + 8);
      if (target) this.log.scrollTop = target.offsetTop - 8;
      else this.log.scrollTop = this.log.scrollHeight;
    }

    setToolView(v) {
      this.toolView = v;
      try { localStorage.setItem(TOOLVIEW_KEY, v); } catch {}
      this.el.classList.remove(...TOOL_VIEWS.map((t) => `tools-${t}`));
      this.el.classList.add(`tools-${v}`);
      this.$('.a-tools').textContent = `tools: ${v}`;
      if (v === 'detailed') this.log.querySelectorAll('.tool.collapsed').forEach((t) => t.classList.remove('collapsed'));
      if (v === 'concise') this.log.querySelectorAll('.tool').forEach((t) => { if (!t.querySelector('.diff')) t.classList.add('collapsed'); });
    }

    // ---------- find in transcript (Alt+/) ----------
    openFind() {
      const bar = this.$('.agent-find');
      bar.classList.remove('hidden');
      const input = bar.querySelector('input');
      input.focus();
      input.select();
      this._find(0);
    }
    closeFind() {
      this.$('.agent-find').classList.add('hidden');
      if (window.CSS && CSS.highlights) { CSS.highlights.delete('magi-find'); CSS.highlights.delete('magi-find-current'); }
      this.input.focus();
    }
    _find(step) {
      const q = this.$('.agent-find input').value.toLowerCase();
      const count = this.$('.f-count');
      if (!window.CSS || !CSS.highlights) { count.textContent = ''; return; }
      if (step === 0 || !this.findRanges || this.findQuery !== q) {
        this.findQuery = q;
        this.findRanges = [];
        this.findIndex = -1;
        if (q) {
          const walker = document.createTreeWalker(this.log, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const t = n.nodeValue.toLowerCase();
            let i = t.indexOf(q);
            while (i >= 0) {
              const r = new Range();
              r.setStart(n, i); r.setEnd(n, i + q.length);
              this.findRanges.push(r);
              i = t.indexOf(q, i + q.length);
            }
          }
        }
        CSS.highlights.set('magi-find', new Highlight(...this.findRanges));
        if (step === 0) step = 1;
      }
      const n = this.findRanges.length;
      if (!n) { count.textContent = q ? 'no matches' : ''; CSS.highlights.delete('magi-find-current'); return; }
      this.findIndex = (this.findIndex + step + n) % n;
      const r = this.findRanges[this.findIndex];
      CSS.highlights.set('magi-find-current', new Highlight(r));
      count.textContent = `${this.findIndex + 1} / ${n}`;
      const el = r.startContainer.parentElement;
      const det = el && el.closest('details');
      if (det) det.open = true;
      const tool = el && el.closest('.tool.collapsed');
      if (tool) tool.classList.remove('collapsed');
      if (el) el.scrollIntoView({ block: 'center' });
    }

    // =====================================================================================
    // Session browser
    // =====================================================================================
    // `search` (from `/resume <words>`) prefills the filter; a single match opens straight away.
    async openSessions(scope, search) {
      if (!this.alive) return;
      this.sessionScope = scope || (search ? 'cwd' : this.sessionScope) || 'cwd';
      if (search !== undefined) this.$('.sp-filter').value = search;
      const panel = this.$('.sessions-panel');
      panel.classList.remove('hidden');
      this.el.querySelectorAll('.sp-scope').forEach((b) => b.classList.toggle('on', b.dataset.scope === this.sessionScope));
      this.$('.sp-list').innerHTML = '<li class="sp-empty">loading…</li>';
      this.$('.sp-filter').focus();
      try {
        const r = this.sessionScope === 'all'
          ? await this.request('_omp/sessions/listAll', { limit: 500 })
          : await this.request('session/list', { cwd: this.opts.cwd });
        this.sessionList = ((r && r.sessions) || []).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      } catch (err) {
        this.sessionList = [];
        this.$('.sp-list').innerHTML = `<li class="sp-empty">could not list sessions: ${esc(err.message)}</li>`;
        return;
      }
      const list = this._drawSessions();
      if (search) {
        if (list.length === 1 && list[0].sessionId !== this.sessionId) return this.loadSession(list[0]);
        if (!list.length && this.sessionScope === 'cwd') return this.openSessions('all', search);
      }
      return undefined;
    }

    _matchingSessions() {
      const q = this.$('.sp-filter').value.trim().toLowerCase();
      return (this.sessionList || []).filter((s) => !q || s.sessionId.toLowerCase().includes(q) ||
        `${s.title || ''} ${labels[s.sessionId] || ''} ${s.cwd || ''}`.toLowerCase().includes(q));
    }

    _drawSessions() {
      const list = this._matchingSessions();
      const ul = this.$('.sp-list');
      if (!list.length) {
        ul.innerHTML = `<li class="sp-empty">${this.sessionList && this.sessionList.length ? 'nothing matches' : 'no sessions here yet'}${this.sessionScope === 'cwd' ? ' · try all folders' : ''}</li>`;
        return list;
      }
      ul.innerHTML = list.slice(0, 300).map((s, i) => `
        <li data-i="${i}" class="${s.sessionId === this.sessionId ? 'current' : ''}">
          <span class="sp-name">${esc(s.title || labels[s.sessionId] || 'untitled session')}</span>
          <span class="sp-meta">${s.sessionId === this.sessionId ? 'open here · ' : ''}${esc(ago(s.updatedAt))}${s._meta && s._meta.messageCount ? ` · ${s._meta.messageCount} messages` : ''} · ${esc(shortId(s.sessionId))}${this.sessionScope === 'all' ? ' · ' + esc(shortPath(s.cwd)) : ''}</span>
        </li>`).join('');
      ul.querySelectorAll('li[data-i]').forEach((li) => li.addEventListener('click', () => {
        const s = list[+li.dataset.i];
        if (s.sessionId === this.sessionId) { this.closeSessions(); return; }
        this.loadSession(s);
      }));
      return list;
    }

    closeSessions() { this.$('.sessions-panel').classList.add('hidden'); this.input.focus(); }

    // =====================================================================================
    // Status line: model · thinking · context · cost · plan limits · folder
    // =====================================================================================
    _drawStatus() {
      const el = this.$('.agent-status');
      if (!el) return;
      const parts = [];
      const model = this._select('model');
      const think = this._select('thought_level');
      if (model && model.selectedOptions[0]) parts.push(`<span class="st-model">${esc(model.selectedOptions[0].textContent)}</span>`);
      if (think) parts.push(`<span title="thinking level (Shift+Tab cycles, Ctrl+T toggles)">think ${esc(think.value)}</span>`);
      if (this.usage && this.usage.size) {
        const pct = Math.min(100, (this.usage.used / this.usage.size) * 100);
        const cells = 10;
        const filled = Math.round((pct / 100) * cells);
        parts.push(`<span class="st-ctx" title="context: ${this.usage.used.toLocaleString()} of ${this.usage.size.toLocaleString()} tokens"><span class="st-bar">${'▮'.repeat(filled)}${'▯'.repeat(cells - filled)}</span> ${pct < 10 ? pct.toFixed(1) : Math.round(pct)}% of ${fmtTokens(this.usage.size)}</span>`);
      }
      if (this.usage && this.usage.cost && this.usage.cost.amount) parts.push(`<span class="st-cost" title="spent in this session">$${this.usage.cost.amount.toFixed(this.usage.cost.amount < 1 ? 3 : 2)}</span>`);
      const reports = (this.limits || []).filter((r) => (r.limits || []).some((l) => l.amount && typeof l.amount.usedFraction === 'number'));
      for (const rep of reports) {
        let first = true;
        for (const l of rep.limits || []) {
          if (!l.amount || typeof l.amount.usedFraction !== 'number') continue;
          // With more than one account signed in, name the provider so limits are not mixed up.
          const provider = String(l.id || rep.provider || '').split(':')[0].replace(/^openai-/, '').replace(/^anthropic$/, 'claude');
          const label = (reports.length > 1 && first ? provider + ' ' : '') + ((l.window && l.window.id) || l.label);
          first = false;
          const resets = l.window && l.window.resetsAt ? `, resets ${new Date(l.window.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : '';
          const pct = Math.round(l.amount.usedFraction * 100);
          parts.push(`<span class="st-limit ${pct >= 80 ? 'warn' : ''}" title="${esc(l.label || label)}: ${pct}% used${esc(resets)}">${esc(label)} ${pct}%</span>`);
        }
      }
      if (this.followUps && this.followUps.length) parts.push(`<span>${this.followUps.length} queued</span>`);
      parts.push(`<span class="st-cwd" title="${esc(this.opts.cwd)}">${esc(shortPath(this.opts.cwd))}</span>`);
      if (this.title) parts.push(`<span class="st-title">${esc(this.title)}</span>`);
      el.innerHTML = parts.join('<span class="st-sep">·</span>');
    }

    // =====================================================================================
    // Transcript rendering
    // =====================================================================================
    _userMsg(prompt, tag) {
      const d = document.createElement('div');
      d.className = `msg user${tag ? ' ' + tag : ''}`;
      const text = prompt.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      if (tag) {
        const t = document.createElement('span');
        t.className = 'u-tag';
        t.textContent = tag === 'steered' ? 'added mid-turn' : tag;
        if (tag === 'steered') t.title = 'Sent while omp was working: it reads this at its next step instead of starting a new turn';
        d.appendChild(t);
      }
      const body = document.createElement('div');
      body.className = 'u-text';
      body.textContent = text;
      d.appendChild(body);
      const atts = prompt.filter((c) => c.type !== 'text');
      if (atts.length) {
        const row = document.createElement('div');
        row.className = 'u-atts';
        row.innerHTML = atts.map((c) => {
          if (c.type === 'image') return `<span class="chip"><img src="data:${esc(c.mimeType)};base64,${c.data}" alt="" /><span class="c-name">image</span></span>`;
          const uri = c.resource ? c.resource.uri : c.uri;
          const shell = String(uri).startsWith('magi://shell/');
          const name = shell ? decodeURIComponent(String(uri).slice('magi://shell/'.length)) : nameOfUri(uri);
          return `<span class="chip"><span class="c-glyph">${shell ? '!' : '◇'}</span><span class="c-name">${esc(name)}</span></span>`;
        }).join('');
        d.appendChild(row);
      }
      this._append(d);
      if (!this.replaying) this.log.scrollTop = this.log.scrollHeight;
      return d;
    }

    _stream(kind, text) {
      if (!this.current || this.current.kind !== kind) {
        let el;
        if (kind === 'thought') {
          el = document.createElement('details');
          el.className = 'msg thought';
          el.innerHTML = '<summary>thinking</summary><div class="thought-body"></div>';
        } else if (kind === 'user') {
          el = document.createElement('div');
          el.className = 'msg user';
          el.innerHTML = '<div class="u-text"></div>';
        } else {
          el = document.createElement('div');
          el.className = 'msg assistant';
        }
        this._append(el);
        this.current = { kind, el, text: '' };
      }
      this.current.text += text;
      const cur = this.current;
      if (cur.raf) return;
      cur.raf = requestAnimationFrame(() => {
        cur.raf = 0;
        const stick = this._atBottom();
        if (cur.kind === 'thought') cur.el.querySelector('.thought-body').textContent = cur.text;
        else if (cur.kind === 'user') cur.el.querySelector('.u-text').textContent = cur.text;
        else cur.el.innerHTML = md.render(cur.text);
        if (stick) this.log.scrollTop = this.log.scrollHeight;
      });
    }

    _onUpdate(u) {
      if (!u) return;
      const textOf = (c) => (c && c.type === 'text' ? c.text : '');
      switch (u.sessionUpdate) {
        case 'agent_message_chunk': return this._stream('assistant', textOf(u.content));
        case 'agent_thought_chunk': return this._stream('thought', textOf(u.content));
        // Only a resumed session replays the user's side; live prompts are drawn when sent.
        case 'user_message_chunk': return this.loading ? this._stream('user', textOf(u.content)) : undefined;
        case 'tool_call': this.current = null; return this._tool(u);
        case 'tool_call_update': return this._tool(u);
        case 'plan': return this._plan(u.entries || []);
        case 'available_commands_update': this.commands = u.availableCommands || []; return undefined;
        case 'current_mode_update': {
          const s = this._select('mode');
          if (s) s.value = u.currentModeId;
          return this._drawStatus();
        }
        case 'config_option_update': return this._renderOptions(u.configOptions || []);
        case 'usage_update': this.usage = { used: u.used, size: u.size, cost: u.cost }; return this._drawStatus();
        case 'session_info_update':
          if (u.title) { this.title = u.title; this.opts.onTitle && this.opts.onTitle(u.title); this._drawStatus(); }
          return undefined;
        default: return undefined;
      }
    }

    // omp's own notices: automatic context compaction and request retries.
    _ompNotice(method, p) {
      if (method === '_omp/compaction/start') { this._setStatus('compacting context…', 'busy'); this._sys(`compacting context${p.reason ? ` (${p.reason})` : ''}…`); }
      else if (method === '_omp/compaction/end') {
        if (p.errorMessage) this._sys(`compaction failed: ${p.errorMessage}`, 'err');
        else if (!p.skipped && !p.aborted) this._sys(`context compacted${p.tokensBefore ? ` (was ${fmtTokens(p.tokensBefore)} tokens)` : ''}`);
        if (this.busy) this._setStatus('working…', 'busy');
      } else if (method === '_omp/retry/start') {
        this._sys(`retrying${p.attempt ? ` (${p.attempt}${p.maxAttempts ? `/${p.maxAttempts}` : ''})` : ''}${p.errorMessage ? `: ${p.errorMessage}` : ''}`);
        this._setStatus('retrying…', 'busy');
      } else if (method === '_omp/retry/end') {
        if (this.busy) this._setStatus('working…', 'busy');
      }
    }

    _tool(u) {
      let t = this.tools.get(u.toolCallId);
      if (!t) {
        const el = document.createElement('div');
        el.className = 'tool collapsed';
        el.innerHTML = '<div class="tool-head"><span class="t-kind"></span><span class="t-title"></span><span class="t-status"></span></div><div class="tool-body"></div>';
        t = { el, data: {} };
        el.querySelector('.tool-head').addEventListener('click', () => { el.classList.toggle('collapsed'); t.userToggled = true; });
        this.tools.set(u.toolCallId, t);
        this._append(el);
      }
      for (const k of Object.keys(u)) if (u[k] !== undefined && u[k] !== null) t.data[k] = u[k];
      const d = t.data;
      const status = d.status || 'pending';
      const collapsed = t.el.classList.contains('collapsed');
      t.el.className = `tool ${status}${collapsed ? ' collapsed' : ''}`;
      t.el.querySelector('.t-kind').textContent = KIND_GLYPH[d.kind] || '·';
      t.el.querySelector('.t-title').textContent = d.title || d.kind || 'tool';
      t.el.querySelector('.t-status').textContent = STATUS_TEXT[status] || status;
      const body = t.el.querySelector('.tool-body');
      body.innerHTML = '';
      if (d.locations && d.locations.length) {
        const loc = document.createElement('div');
        loc.className = 'tool-loc';
        loc.textContent = d.locations.map((l) => l.path + (l.line ? `:${l.line}` : '')).join('  ');
        body.appendChild(loc);
      }
      for (const c of d.content || []) body.appendChild(this._toolContent(c));
      if (!(d.content || []).length && d.rawInput) {
        const pre = document.createElement('pre');
        pre.textContent = typeof d.rawInput === 'string' ? d.rawInput : JSON.stringify(d.rawInput, null, 2);
        body.appendChild(pre);
      }
      if (!t.userToggled && (this.toolView === 'detailed' || (d.content || []).some((c) => c.type === 'diff'))) t.el.classList.remove('collapsed');
      if (this._atBottom()) this.log.scrollTop = this.log.scrollHeight;
    }

    _toolContent(c) {
      if (c.type === 'diff') return this._diff(c);
      if (c.type === 'content' && c.content && c.content.type === 'image') {
        const img = document.createElement('img');
        img.className = 'tool-img';
        img.src = `data:${c.content.mimeType};base64,${c.content.data}`;
        return img;
      }
      const pre = document.createElement('pre');
      if (c.type === 'content' && c.content) {
        pre.textContent = c.content.type === 'text' ? c.content.text
          : c.content.type === 'resource' ? (c.content.resource && c.content.resource.text) || ''
          : `[${c.content.type}]`;
      } else if (c.type === 'terminal') {
        pre.textContent = `[terminal ${c.terminalId}]`;
      } else {
        pre.textContent = JSON.stringify(c, null, 2);
      }
      return pre;
    }

    _diff(c) {
      const wrap = document.createElement('div');
      wrap.className = 'diff';
      const oldL = (c.oldText || '').split('\n');
      const newL = (c.newText || '').split('\n');
      let pre = 0;
      while (pre < oldL.length && pre < newL.length && oldL[pre] === newL[pre]) pre++;
      let suf = 0;
      while (suf < oldL.length - pre && suf < newL.length - pre &&
        oldL[oldL.length - 1 - suf] === newL[newL.length - 1 - suf]) suf++;
      const ctx = 3;
      const lines = [];
      for (let i = Math.max(0, pre - ctx); i < pre; i++) lines.push(['ctx', oldL[i]]);
      for (let i = pre; i < oldL.length - suf; i++) lines.push(['del', oldL[i]]);
      for (let i = pre; i < newL.length - suf; i++) lines.push(['add', newL[i]]);
      for (let i = newL.length - suf; i < Math.min(newL.length, newL.length - suf + ctx); i++) lines.push(['ctx', newL[i]]);
      const shown = lines.slice(0, 400);
      wrap.innerHTML = `<div class="d-path">${esc(c.path || '')}${c.oldText == null ? '  (new file)' : ''}</div>` +
        shown.map(([k, l]) => `<div class="d-line d-${k}">${k === 'add' ? '+' : k === 'del' ? '-' : ' '} ${esc(l)}</div>`).join('') +
        (lines.length > shown.length ? `<div class="d-line d-ctx">… ${lines.length - shown.length} more lines</div>` : '');
      return wrap;
    }

    _plan(entries) {
      const el = this.$('.agent-plan');
      if (!entries.length) { el.classList.add('hidden'); return; }
      const mark = { pending: '○', in_progress: '◐', completed: '●' };
      el.innerHTML = entries.map((e) =>
        `<div class="pl-row ${e.status}"><span>${mark[e.status] || '○'}</span><span>${esc(e.content)}</span></div>`).join('');
      el.classList.remove('hidden');
    }

    // =====================================================================================
    // Requests from omp: permission prompts and question forms
    // =====================================================================================
    _onRequest(msg) {
      if (msg.method === 'session/request_permission') return this._permission(msg);
      if (msg.method === 'elicitation/create') return this._form(msg);
      if (!this.replaying) this.respondError(msg.id, -32601, `MAGI_SYS does not implement ${msg.method}`);
      return undefined;
    }

    _permission(msg) {
      const p = msg.params || {};
      const tc = p.toolCall || {};
      if (tc.toolCallId) this._tool(tc);
      const card = document.createElement('div');
      card.className = 'perm';
      card.dataset.rpc = msg.id;
      card._options = p.options || [];
      const title = document.createElement('div');
      title.className = 'perm-title';
      title.textContent = `omp wants to: ${tc.title || 'run a tool'}`;
      card.appendChild(title);
      const opts = document.createElement('div');
      opts.className = 'perm-opts';
      for (const o of p.options || []) {
        const b = document.createElement('button');
        b.textContent = o.name;
        if (o.kind === 'allow_once') { b.classList.add('primary'); b.title = 'Ctrl+Enter'; }
        b.addEventListener('click', () => {
          this.respond(msg.id, { outcome: { outcome: 'selected', optionId: o.optionId } });
          this.input.focus();
        });
        opts.appendChild(b);
      }
      card.appendChild(opts);
      this._append(card);
      this.log.scrollTop = this.log.scrollHeight;
      this._setStatus('waiting for you', 'busy');
      if (this.replaying) return;
      const first = opts.querySelector('button.primary') || opts.querySelector('button');
      if (first) first.focus();
    }

    // omp's questions (its ask tool, plan approval and similar), sent as a JSON-schema form.
    _form(msg) {
      const p = msg.params || {};
      const schema = p.requestedSchema || {};
      const props = schema.properties || {};
      const required = new Set(schema.required || []);
      const card = document.createElement('form');
      card.className = 'perm form-card';
      card.dataset.rpc = msg.id;
      card.dataset.kind = 'form';
      card.innerHTML = `<div class="perm-title"></div><div class="f-fields"></div><div class="perm-opts"><button type="submit" class="primary">submit</button><button type="button" class="f-decline">skip</button></div>`;
      card.querySelector('.perm-title').textContent = p.message || 'omp has a question';
      const fields = card.querySelector('.f-fields');
      const readers = {};
      const choicesOf = (s) => (s.oneOf || s.anyOf || (s.enum || []).map((v, i) => ({ const: v, title: (s.enumNames || [])[i] || String(v) })))
        .filter((o) => o && o.const !== undefined);
      let n = 0;
      for (const [name, s] of Object.entries(props)) {
        const id = `f-${msg.id}-${n++}`;
        const row = document.createElement('div');
        row.className = 'f-row';
        const label = document.createElement('div');
        label.className = 'f-label';
        label.textContent = (s.title || name) + (required.has(name) ? '' : ' (optional)');
        row.appendChild(label);
        if (s.description) { const h = document.createElement('div'); h.className = 'f-desc'; h.textContent = s.description; row.appendChild(h); }
        const single = s.type === 'string' && choicesOf(s).length;
        const multi = s.type === 'array' && s.items && choicesOf(s.items).length;
        if (single || multi) {
          const opts = choicesOf(multi ? s.items : s);
          const box = document.createElement('div');
          box.className = 'f-choices';
          opts.forEach((o, i) => {
            const l = document.createElement('label');
            l.innerHTML = `<input type="${multi ? 'checkbox' : 'radio'}" name="${id}" value="${i}" /> <span></span>`;
            l.querySelector('span').textContent = o.title || String(o.const);
            if ((multi && (s.default || []).includes(o.const)) || (!multi && s.default === o.const)) l.querySelector('input').checked = true;
            box.appendChild(l);
          });
          row.appendChild(box);
          readers[name] = () => {
            const picked = [...box.querySelectorAll('input:checked')].map((x) => opts[+x.value].const);
            return multi ? picked : picked[0];
          };
        } else if (s.type === 'boolean') {
          const l = document.createElement('label');
          l.innerHTML = '<input type="checkbox" /> <span>yes</span>';
          if (s.default) l.querySelector('input').checked = true;
          row.appendChild(l);
          readers[name] = () => l.querySelector('input').checked;
        } else if (s.type === 'number' || s.type === 'integer') {
          const i = document.createElement('input');
          i.type = 'number';
          if (s.minimum !== undefined) i.min = s.minimum;
          if (s.maximum !== undefined) i.max = s.maximum;
          if (s.type === 'integer') i.step = '1';
          if (s.default !== undefined) i.value = s.default;
          row.appendChild(i);
          readers[name] = () => (i.value === '' ? undefined : Number(i.value));
        } else {
          const long = (s.maxLength || 0) > 200 || /note|answer|detail|feedback|description|message/i.test(name + (s.title || ''));
          const i = document.createElement(long ? 'textarea' : 'input');
          if (!long) i.type = 'text';
          i.placeholder = s.placeholder || '';
          if (s.default !== undefined) i.value = s.default;
          row.appendChild(i);
          readers[name] = () => (i.value.trim() === '' ? undefined : i.value);
        }
        fields.appendChild(row);
      }
      card._readers = readers;
      card.addEventListener('submit', (e) => {
        e.preventDefault();
        const content = {};
        for (const [name, read] of Object.entries(readers)) {
          const v = read();
          if (v !== undefined && !(Array.isArray(v) && !v.length)) content[name] = v;
        }
        const missing = [...required].filter((r) => content[r] === undefined);
        if (missing.length) { card.querySelector('.perm-title').dataset.err = 'answer the required questions first'; card.classList.add('invalid'); return; }
        this.respond(msg.id, { action: 'accept', content });
        this.input.focus();
      });
      card.querySelector('.f-decline').addEventListener('click', () => { this.respond(msg.id, { action: 'decline' }); this.input.focus(); });
      this._append(card);
      this.log.scrollTop = this.log.scrollHeight;
      this._setStatus('omp is asking you something', 'busy');
      if (!this.replaying) card.querySelector('input, textarea, button')?.focus();
    }

    // A response this pane sent to one of omp's requests (live or replayed).
    _answered(id, result) {
      const card = [...this.log.querySelectorAll('.perm')].find((c) => +c.dataset.rpc === +id);
      if (!card || card.classList.contains('done')) return;
      let summary;
      if (card.dataset.kind === 'form') {
        if (result.action !== 'accept') summary = result.action === 'decline' ? 'skipped' : 'cancelled';
        else {
          summary = Object.values(result.content || {}).map((v) => (Array.isArray(v) ? v.join(', ') : String(v))).join(' · ') || 'submitted';
          // Reflect the answers in the (now read-only) form when replaying.
          card.querySelectorAll('input, textarea, button').forEach((x) => { x.disabled = true; });
        }
      } else {
        const o = result && result.outcome;
        summary = o && o.outcome === 'selected' ? (card._options.find((x) => x.optionId === o.optionId) || {}).name || o.optionId : 'cancelled';
      }
      this._markDone(card, summary);
    }

    _markDone(card, summary) {
      card.classList.add('done');
      card.classList.remove('invalid');
      const t = card.querySelector('.perm-title');
      t.textContent += `  →  ${summary}`;
      card.querySelector('.perm-opts')?.remove();
      card.querySelector('.f-fields')?.remove();
      if (this.busy) this._setStatus('working…', 'busy');
    }

    _requestWithdrawn(requestId) {
      const card = [...this.log.querySelectorAll('.perm:not(.done)')].find((c) => +c.dataset.rpc === +requestId);
      if (card) this._markDone(card, 'no longer needed');
    }

    _closeForms(summary) {
      this.log.querySelectorAll('.form-card:not(.done)').forEach((c) => this._markDone(c, summary));
    }

    _closePrompts(cancelled) {
      this.log.querySelectorAll('.perm:not(.done)').forEach((card) => {
        if (cancelled && !this.replaying) {
          if (card.dataset.kind === 'form') this.respond(+card.dataset.rpc, { action: 'cancel' });
          else this.respond(+card.dataset.rpc, { outcome: { outcome: 'cancelled' } });
        }
        if (!card.classList.contains('done')) this._markDone(card, 'cancelled');
      });
    }

    layout() {}
    setFontSize() {}
    focus() { this.input.focus(); }

    dispose() {
      this.disposed = true;
      for (const id of this.bangs.keys()) window.magi.shell.kill(id);
      if (this.dict) { this.dict.discard = true; window.magi.dictation.stop(); this.dict = null; dictOwner = null; }
      window.magi.session.kill(this.id);
      clients.delete(this.id);
      this.el.remove();
    }
  }

  window.AgentBlock = AgentBlock;
})();
