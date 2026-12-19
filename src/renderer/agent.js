// AgentBlock — omp drawn natively, spoken to over ACP (Agent Client Protocol, JSON-RPC 2.0 on stdio).
// The omp process lives in the MAGI_SYS daemon, which also records every message both ways.
// A window that reattaches replays that record through the same handlers to rebuild the pane.
(function () {
  const md = window.MagiMarkdown;
  const esc = md.escape;
  const clients = new Map();

  window.magi.acp.onMessage((id, line, seq) => { const c = clients.get(id); if (c) c._event('msg', line, seq); });
  window.magi.acp.onStderr((id, text, seq) => { const c = clients.get(id); if (c) c._event('stderr', text, seq); });
  window.magi.acp.onExit((id, code, seq) => { const c = clients.get(id); if (c) c._event('exit', code, seq); });

  let seq = 0;

  const KIND_GLYPH = {
    read: '◇', edit: '✎', delete: '✕', move: '⇄', search: '⌕', execute: '$',
    think: '∴', fetch: '↓', switch_mode: '⇋', other: '·',
  };
  const STATUS_TEXT = { pending: 'queued', in_progress: 'running', completed: 'done', failed: 'failed' };

  class AgentBlock {
    constructor(host, opts) {
      this.id = opts.sessionId || `acp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}-${seq++}`;
      this.opts = opts; // { sessionId?, cwd, onTitle, onState }
      this.queue = null;
      this.lastSeq = 0;
      this.rpcId = 1;
      this.pending = new Map();
      this.tools = new Map();
      this.commands = [];
      this.stderrTail = '';
      this.busy = false;
      this.current = null; // { kind: 'assistant'|'thought', el, text }
      this._build(host);
      clients.set(this.id, this);
      if (opts.sessionId) this.attach(); else this.start();
    }

    // ---------- DOM ----------
    _build(host) {
      const el = document.createElement('div');
      el.className = 'agent';
      el.innerHTML = `
        <div class="agent-bar">
          <span class="dot"></span>
          <span class="a-status">starting omp…</span>
          <select class="a-model" title="Model" disabled></select>
          <select class="a-mode" title="Mode" disabled></select>
          <span class="spacer"></span>
          <button class="a-btn a-new" title="Start a fresh omp session">new session</button>
        </div>
        <div class="agent-log" tabindex="-1">
          <div class="empty-agent"><div class="big">π</div>omp is waking up in <span class="a-cwd"></span></div>
        </div>
        <div class="agent-plan hidden"></div>
        <form class="agent-composer">
          <div class="slash-menu hidden"><ul></ul></div>
          <div class="composer-box">
            <textarea rows="1" placeholder="Ask omp anything   ·   / for commands" spellcheck="false"></textarea>
            <div class="composer-row">
              <span>Enter send · Shift+Enter newline · Esc stop</span>
              <span class="spacer"></span>
              <button type="submit" class="send-btn" disabled>send</button>
            </div>
          </div>
        </form>`;
      host.appendChild(el);
      this.el = el;
      this.$ = (s) => el.querySelector(s);
      this.log = this.$('.agent-log');
      this.input = this.$('textarea');
      this.sendBtn = this.$('.send-btn');
      this.$('.a-cwd').textContent = this.opts.cwd;

      this.$('form').addEventListener('submit', (e) => { e.preventDefault(); this.busy ? this.cancel() : this.submit(); });
      this.input.addEventListener('input', () => { this._autogrow(); this._slash(); this._syncSend(); });
      this.input.addEventListener('keydown', (e) => this._keys(e));
      this.$('.a-new').addEventListener('click', () => this.newSession());
      this.$('.a-model').addEventListener('change', (e) => this.setOption('model', e.target.value));
      this.$('.a-mode').addEventListener('change', (e) => this.setOption('mode', e.target.value));
    }

    _setStatus(text, state) {
      this.$('.a-status').textContent = text;
      const dot = this.$('.dot');
      dot.className = `dot ${state || ''}`;
      this.opts.onState && this.opts.onState(state === 'busy' ? 'busy' : state === 'dead' ? 'dead' : 'live');
    }

    _atBottom() { return this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 80; }
    _append(node) {
      const stick = this._atBottom();
      const empty = this.log.querySelector('.empty-agent');
      if (empty) empty.remove();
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
      this.input.style.height = Math.min(220, this.input.scrollHeight) + 'px';
    }
    _syncSend() {
      this.sendBtn.disabled = !this.busy && (!this.sessionId || !this.input.value.trim());
      this.sendBtn.textContent = this.busy ? 'stop' : 'send';
      this.sendBtn.classList.toggle('stop', this.busy);
    }

    // ---------- slash commands ----------
    _slash() {
      const menu = this.$('.slash-menu');
      const v = this.input.value;
      const m = v.match(/^\/(\S*)$/);
      if (!m || !this.commands.length) { menu.classList.add('hidden'); this.slashSel = -1; return; }
      const q = m[1].toLowerCase();
      this.slashItems = this.commands.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 12);
      if (!this.slashItems.length) { menu.classList.add('hidden'); return; }
      this.slashSel = Math.min(Math.max(0, this.slashSel ?? 0), this.slashItems.length - 1);
      menu.querySelector('ul').innerHTML = this.slashItems.map((c, i) =>
        `<li data-i="${i}" class="${i === this.slashSel ? 'sel' : ''}"><span class="s-name">/${esc(c.name)}</span><span class="s-desc">${esc(c.description || '')}</span></li>`).join('');
      menu.querySelectorAll('li').forEach((li) => li.addEventListener('mousedown', (e) => {
        e.preventDefault(); this._pickSlash(+li.dataset.i);
      }));
      menu.classList.remove('hidden');
    }
    _pickSlash(i) {
      const c = this.slashItems[i];
      if (!c) return;
      this.input.value = `/${c.name} `;
      this.$('.slash-menu').classList.add('hidden');
      this.input.focus();
      this._syncSend();
    }

    _keys(e) {
      const menuOpen = !this.$('.slash-menu').classList.contains('hidden');
      if (menuOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        this.slashSel = (this.slashSel + (e.key === 'ArrowDown' ? 1 : -1) + this.slashItems.length) % this.slashItems.length;
        this._slash();
        return;
      }
      if (menuOpen && e.key === 'Tab') { e.preventDefault(); this._pickSlash(this.slashSel); return; }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (menuOpen && /^\/\S*$/.test(this.input.value)) { this._pickSlash(this.slashSel); return; }
        if (!this.busy) this.submit();
        return;
      }
      if (e.key === 'Escape') {
        if (menuOpen) { this.$('.slash-menu').classList.add('hidden'); return; }
        if (this.busy) { e.preventDefault(); this.cancel(); }
      }
    }

    // ---------- JSON-RPC ----------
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

    // Output from the daemon, in order. Anything at or before the reattach snapshot is a duplicate.
    _event(type, payload, seq) {
      if (this.queue) { this.queue.push([type, payload, seq]); return; }
      if (seq !== undefined) { if (seq <= this.lastSeq) return; this.lastSeq = seq; }
      if (type === 'msg') this._line(payload);
      else if (type === 'stderr') this._stderr(payload);
      else this._exit(payload);
    }

    // Something this pane sent to omp, live or replayed.
    _sent(msg) {
      if (msg.method && msg.id !== undefined) {
        this.pending.set(msg.id, { method: msg.method, params: msg.params });
        if (msg.id >= this.rpcId) this.rpcId = msg.id + 1;
        if (msg.method === 'session/prompt') this._promptSent(msg.params);
        else if (msg.method === 'session/new') this._setStatus('opening session…', 'busy');
        return;
      }
      if (!msg.method && msg.id !== undefined && msg.result) this._permissionAnswered(msg.id, msg.result);
    }

    // Something omp sent, live or replayed.
    _line(line) {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined) && !msg.method) {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        this._result(p.method, p.params || {}, msg.result, msg.error);
        if (msg.error) { if (p.reject) p.reject(Object.assign(new Error(msg.error.message || 'error'), { data: msg.error })); }
        else if (p.resolve) p.resolve(msg.result);
        return;
      }
      if (msg.method && msg.id !== undefined) return this._onRequest(msg);
      if (msg.method === 'session/update') return this._onUpdate(msg.params && msg.params.update);
    }

    // What a response means for the screen.
    _result(method, params, result, error) {
      const errText = error && (error.message || JSON.stringify(error));
      switch (method) {
        case 'initialize':
          if (error) { this._sys(`handshake failed: ${errText}`, 'err'); this._setStatus('handshake failed', 'dead'); }
          else this.agentInfo = (result && result.agentInfo) || {};
          return;
        case 'session/new':
          if (error) { this._sys(`could not open a session: ${errText}`, 'err'); this._setStatus('no session', 'dead'); }
          else this._sessionOpened(result);
          return;
        case 'session/prompt':
          return this._turnEnded(result, errText);
        case 'session/set_config_option':
        case 'session/set_model':
        case 'session/set_mode':
          if (error) {
            // set_config_option failing just means the fallback is tried next.
            if (method !== 'session/set_config_option') this._sys(`could not change setting: ${errText}`, 'err');
            return;
          }
          if (result && result.configOptions) this._renderOptions(result.configOptions);
          return this._optionChanged(method, params);
        default:
          return undefined;
      }
    }

    _stderr(text) {
      this.stderrTail = (this.stderrTail + text).slice(-4000);
    }

    _exit(code) {
      if (!this.alive && this.exitShown) return;
      this.alive = false;
      this.exitShown = true;
      this.busy = false;
      this.sessionId = null;
      for (const p of this.pending.values()) if (p.reject) p.reject(new Error('omp exited'));
      this.pending.clear();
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

    // The daemon itself went away: the omp process went with it.
    lost() { if (this.alive) this._exit('daemon stopped'); }

    // ---------- lifecycle ----------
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
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'magi-sys', title: 'MAGI_SYS', version: '0.2.0' },
        });
        await this.request('session/new', { cwd: this.opts.cwd, mcpServers: [] });
      } catch { /* _result already said what went wrong */ }
    }

    // Reconnect to an omp the daemon kept running while no window was open.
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
        if (e.d === 'o') { try { this._sent(JSON.parse(e.l)); } catch {} }
        else if (e.d === 'i') this._line(e.l);
        else if (e.d === 'e') this._stderr(e.l);
        else if (e.d === 'x') this._exit(e.l);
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
      return this.request('session/new', { cwd: this.opts.cwd, mcpServers: [] }).catch(() => {});
    }

    _sessionOpened(s) {
      if (this.sessionId) this.log.innerHTML = ''; // a fresh session replaces the old transcript
      this.sessionId = s.sessionId;
      this.tools.clear();
      this.current = null;
      this.$('.agent-plan').classList.add('hidden');
      this._renderOptions(s.configOptions || []);
      if (s.modes && !this.$('.a-mode').options.length) this._renderModes(s.modes);
      const v = this.agentInfo && this.agentInfo.version ? ` v${this.agentInfo.version}` : '';
      this.log.querySelector('.empty-agent')?.remove();
      this._sys(`omp${v} · session ${s.sessionId.slice(0, 8)} · ${this.opts.cwd}`);
      this._setStatus('ready', 'live');
      this.opts.onTitle && this.opts.onTitle('omp');
      this._syncSend();
      if (!this.replaying) this.input.focus();
    }

    _renderOptions(options) {
      this.configOptions = options;
      for (const opt of options) {
        const sel = opt.id === 'model' || opt.category === 'model' ? this.$('.a-model')
          : opt.id === 'mode' || opt.category === 'mode' ? this.$('.a-mode') : null;
        if (!sel || opt.type !== 'select') continue;
        sel.innerHTML = '';
        for (const o of opt.options || []) {
          const el = document.createElement('option');
          el.value = o.value; el.textContent = o.name; el.title = o.description || '';
          sel.appendChild(el);
        }
        sel.value = opt.currentValue;
        sel.dataset.configId = opt.id;
        sel.title = (opt.options || []).map((o) => `${o.name}: ${o.description || o.value}`).join('\n');
        sel.disabled = false;
      }
    }

    _renderModes(modes) {
      const sel = this.$('.a-mode');
      sel.innerHTML = '';
      for (const m of modes.availableModes || []) {
        const el = document.createElement('option');
        el.value = m.id; el.textContent = m.name; el.title = m.description || '';
        sel.appendChild(el);
      }
      sel.value = modes.currentModeId;
      sel.disabled = false;
    }

    async setOption(kind, value) {
      if (!this.sessionId) return;
      const sel = kind === 'model' ? this.$('.a-model') : this.$('.a-mode');
      const configId = sel.dataset.configId || kind;
      try {
        await this.request('session/set_config_option', { sessionId: this.sessionId, configId, value });
      } catch {
        const fallback = kind === 'model'
          ? ['session/set_model', { sessionId: this.sessionId, modelId: value }]
          : ['session/set_mode', { sessionId: this.sessionId, modeId: value }];
        await this.request(...fallback).catch(() => {});
      }
    }

    _optionChanged(method, params) {
      const kind = method === 'session/set_model' ? 'model'
        : method === 'session/set_mode' ? 'mode'
        : params.configId === 'model' || params.configId === 'mode' ? params.configId : params.configId;
      const value = params.value ?? params.modelId ?? params.modeId;
      const sel = kind === 'model' ? this.$('.a-model') : kind === 'mode' ? this.$('.a-mode') : null;
      let name = value;
      if (sel) {
        sel.value = value;
        if (sel.selectedOptions[0]) name = sel.selectedOptions[0].textContent;
      }
      this._sys(`${kind} → ${name}`);
    }

    submit() {
      const text = this.input.value.trim();
      if (!text || !this.sessionId || this.busy) return;
      this.input.value = '';
      this._autogrow();
      this.$('.slash-menu').classList.add('hidden');
      this.request('session/prompt', { sessionId: this.sessionId, prompt: [{ type: 'text', text }] }).catch(() => {});
    }

    _promptSent(params) {
      const text = ((params && params.prompt) || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
      this._userMsg(text);
      this.current = null;
      this.busy = true;
      this._syncSend();
      this._setStatus('working…', 'busy');
    }

    _turnEnded(result, errText) {
      const reason = result && result.stopReason;
      if (reason && reason !== 'end_turn') this._sys(`stopped: ${reason.replace(/_/g, ' ')}`);
      if (errText && this.alive) this._sys(`error: ${errText}`, 'err');
      this.busy = false;
      this.current = null;
      this._closePermissions();
      if (this.alive) this._setStatus('ready', 'live');
      this._syncSend();
    }

    cancel() {
      if (!this.sessionId) return;
      this.notify('session/cancel', { sessionId: this.sessionId });
      this._closePermissions(true);
    }

    // ---------- rendering of session updates ----------
    _userMsg(text) {
      const d = document.createElement('div');
      d.className = 'msg user';
      d.textContent = text;
      this._append(d);
      this.log.scrollTop = this.log.scrollHeight;
    }

    _stream(kind, text) {
      if (!this.current || this.current.kind !== kind) {
        let el;
        if (kind === 'thought') {
          el = document.createElement('details');
          el.className = 'msg thought';
          el.innerHTML = '<summary>thinking</summary><div class="thought-body"></div>';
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
        case 'user_message_chunk': return; // we already drew it
        case 'tool_call': this.current = null; return this._tool(u, true);
        case 'tool_call_update': return this._tool(u, false);
        case 'plan': return this._plan(u.entries || []);
        case 'available_commands_update': this.commands = u.availableCommands || []; return;
        case 'current_mode_update': { const s = this.$('.a-mode'); s.value = u.currentModeId; return; }
        case 'config_option_update': return this._renderOptions(u.configOptions || []);
        case 'session_info_update': if (u.title && this.opts.onTitle) this.opts.onTitle(u.title); return;
        default: return;
      }
    }

    _tool(u, created) {
      let t = this.tools.get(u.toolCallId);
      if (!t) {
        const el = document.createElement('div');
        el.className = 'tool collapsed';
        el.innerHTML = '<div class="tool-head"><span class="t-kind"></span><span class="t-title"></span><span class="t-status"></span></div><div class="tool-body"></div>';
        el.querySelector('.tool-head').addEventListener('click', () => { el.classList.toggle('collapsed'); t.userToggled = true; });
        t = { el, data: {} };
        this.tools.set(u.toolCallId, t);
        this._append(el);
      }
      for (const k of Object.keys(u)) if (u[k] !== undefined && u[k] !== null) t.data[k] = u[k];
      const d = t.data;
      const status = d.status || 'pending';
      t.el.className = `tool ${status}${t.el.classList.contains('collapsed') ? ' collapsed' : ''}`;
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
      // Diffs are worth seeing without a click.
      if ((d.content || []).some((c) => c.type === 'diff') && !t.userToggled) t.el.classList.remove('collapsed');
      if (this._atBottom()) this.log.scrollTop = this.log.scrollHeight;
    }

    _toolContent(c) {
      if (c.type === 'diff') return this._diff(c);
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

    // ---------- requests from omp ----------
    _onRequest(msg) {
      if (msg.method === 'session/request_permission') return this._permission(msg);
      if (!this.replaying) this.respondError(msg.id, -32601, `MAGI_SYS does not implement ${msg.method}`);
    }

    _permission(msg) {
      const p = msg.params || {};
      const tc = p.toolCall || {};
      if (tc.toolCallId) this._tool(tc, false);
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
        if (o.kind === 'allow_once') b.classList.add('primary');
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

    _permissionAnswered(id, result) {
      const card = [...this.log.querySelectorAll('.perm')].find((c) => +c.dataset.rpc === +id);
      if (!card || card.classList.contains('done')) return;
      const o = result && result.outcome;
      const chosen = o && o.outcome === 'selected' ? (card._options.find((x) => x.optionId === o.optionId) || {}).name || o.optionId : 'cancelled';
      card.classList.add('done');
      card.querySelector('.perm-title').textContent += `  →  ${chosen}`;
      card.querySelector('.perm-opts')?.remove();
      if (this.busy) this._setStatus('working…', 'busy');
    }

    _closePermissions(cancelled) {
      this.log.querySelectorAll('.perm:not(.done)').forEach((card) => {
        if (cancelled) this.respond(+card.dataset.rpc, { outcome: { outcome: 'cancelled' } });
        card.classList.add('done');
        card.querySelector('.perm-opts')?.remove();
      });
    }

    layout() {}
    setFontSize() {}
    focus() { this.input.focus(); }

    dispose() {
      this.disposed = true;
      window.magi.session.kill(this.id);
      clients.delete(this.id);
      this.el.remove();
    }
  }

  window.AgentBlock = AgentBlock;
})();
