// MAGI_SYS — workspace shell: tabs, split panes, sidebar, command palette.
(async function () {
  const $ = (s, r = document) => r.querySelector(s);
  const esc = window.MagiMarkdown.escape;

  const settings = await window.magi.settings.get();
  const sys = await window.magi.sysInfo();

  const BLOCKS = {
    agent: { glyph: 'π', name: 'Agent', title: 'omp' },
    omp: { glyph: '▣', name: 'omp terminal', title: 'omp' },
    shell: { glyph: '>_', name: 'PowerShell', title: 'powershell' },
  };

  const state = { tabs: [], active: null, cwd: settings.cwd, fontSize: settings.fontSize || 13, motion: settings.motion || 'full' };
  const fields = [];
  let uid = 0;
  const nextId = (p) => `${p}${++uid}`;

  // ---------- pixel fields ----------
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion && state.motion === 'full') state.motion = 'reduced';
  fields.push(new window.PixelField($('#titlebar-pixels'), { mode: 'band', cell: 3, fps: 12, motion: state.motion }));
  fields.push(new window.PixelField($('#sidebar-pixels'), { mode: 'fade', cell: 3, fps: 12, motion: state.motion }));

  // ---------- sidebar basics ----------
  const shortPath = (p) => {
    if (!p) return '';
    const home = p.match(/^[A-Za-z]:\\Users\\[^\\]+/);
    return home ? '~' + p.slice(home[0].length).replace(/\\/g, '/') : p.replace(/\\/g, '/');
  };
  function renderCwd() {
    $('#cwd-path').textContent = shortPath(state.cwd) || '~';
    $('#cwd-btn').title = state.cwd;
    document.querySelectorAll('[data-cwd]').forEach((el) => { el.textContent = `working in ${shortPath(state.cwd)}`; });
  }
  async function pickCwd() {
    const p = await window.magi.pickFolder(state.cwd);
    if (!p) return;
    state.cwd = p;
    await window.magi.settings.set({ cwd: p });
    renderCwd();
    status(`new panes open in ${shortPath(p)}`);
  }
  $('#cwd-btn').addEventListener('click', pickCwd);
  $('#host-name').textContent = (sys.host || 'this pc').toLowerCase();
  $('#host-sub').textContent = `${sys.user} · ${sys.platform === 'win32' ? 'windows' : sys.platform}`;
  document.querySelectorAll('#sidebar .block-btn').forEach((b) => b.addEventListener('click', () => openBlock(b.dataset.block)));
  $('#new-tab').addEventListener('click', () => newTab());

  function status(text) {
    $('#status-left').textContent = text;
    clearTimeout(status.t);
    status.t = setTimeout(() => { $('#status-left').textContent = `${shortPath(state.cwd)}`; }, 4000);
  }
  setInterval(() => {
    $('#clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }, 1000);

  // ---------- tabs ----------
  function newTab(kind) {
    const tab = { id: nextId('tab'), title: 'new tab', root: null, focused: null, body: document.createElement('div') };
    tab.body.className = 'tab-body';
    $('#stage').appendChild(tab.body);
    state.tabs.push(tab);
    activate(tab);
    if (kind) openBlock(kind);
    else renderTab(tab);
    return tab;
  }

  function activate(tab) {
    state.active = tab;
    for (const t of state.tabs) t.body.classList.toggle('hidden-tab', t !== tab);
    renderTabs();
    renderPaneList();
    requestAnimationFrame(() => {
      eachPane(tab.root, (p) => p.block.layout());
      const f = findPane(tab, tab.focused);
      if (f) f.block.focus();
    });
  }

  function closeTab(tab) {
    eachPane(tab.root, (p) => p.block.dispose());
    tab.body.querySelectorAll('canvas.launcher-pixels').forEach(dropField);
    tab.body.remove();
    const i = state.tabs.indexOf(tab);
    state.tabs.splice(i, 1);
    if (!state.tabs.length) newTab();
    else activate(state.tabs[Math.min(i, state.tabs.length - 1)]);
  }

  // ---------- layout persistence (kept by the daemon, so a new window can rebuild it) ----------
  function serialize(node) {
    if (!node) return null;
    if (node.type === 'pane') return { type: 'pane', kind: node.kind, sid: node.block.id, cwd: node.cwd, title: node.title };
    return { type: 'split', dir: node.dir, ratio: node.ratio, a: serialize(node.a), b: serialize(node.b) };
  }
  function saveLayout() {
    if (state.restoring) return;
    clearTimeout(saveLayout.t);
    saveLayout.t = setTimeout(() => {
      const tabs = state.tabs.map((t) => {
        const ids = [];
        eachPane(t.root, (p) => ids.push(p.id));
        return { title: t.title, focused: Math.max(0, ids.indexOf(t.focused)), root: serialize(t.root) };
      });
      window.magi.daemon.saveLayout({ v: 1, active: state.tabs.indexOf(state.active), tabs });
    }, 250);
  }
  function deserialize(node) {
    if (!node) return null;
    if (node.type === 'pane') return makePane(node.kind, node.cwd, node.sid, node.title);
    return { type: 'split', dir: node.dir, ratio: node.ratio, a: deserialize(node.a), b: deserialize(node.b) };
  }
  async function restore() {
    const st = await window.magi.daemon.state();
    if (!st || !st.ok) { status(`daemon unavailable: ${(st && st.error) || 'unknown error'}`); return false; }
    state.daemon = st;
    const live = new Set((st.sessions || []).map((x) => x.id));
    const layout = st.layout;
    if (!layout || !layout.tabs || !layout.tabs.length) return false;
    let found = 0;
    for (const t of layout.tabs) {
      (function walk(n) { if (!n) return; if (n.type === 'pane') { if (live.has(n.sid)) found++; } else { walk(n.a); walk(n.b); } })(t.root);
    }
    if (!found) return false; // nothing survived (the daemon was restarted): start clean
    state.restoring = true;
    for (const t of layout.tabs) {
      const tab = { id: nextId('tab'), title: t.title || 'new tab', root: deserialize(t.root), focused: null, body: document.createElement('div') };
      tab.body.className = 'tab-body';
      $('#stage').appendChild(tab.body);
      state.tabs.push(tab);
      state.active = tab;
      renderTab(tab);
      const ids = [];
      eachPane(tab.root, (p) => ids.push(p));
      const f = ids[t.focused] || ids[0];
      if (f) { tab.focused = f.id; f.el.classList.add('focused'); tab.title = f.title; }
    }
    state.restoring = false;
    activate(state.tabs[Math.min(Math.max(0, layout.active), state.tabs.length - 1)]);
    status(`reattached ${found} running session${found === 1 ? '' : 's'}`);
    return true;
  }

  function renderTabs() {
    saveLayout();
    const nav = $('#tabs');
    nav.innerHTML = '';
    state.tabs.forEach((t, i) => {
      const el = document.createElement('div');
      el.className = `tab${t === state.active ? ' active' : ''}`;
      el.setAttribute('role', 'tab');
      el.title = t.title;
      el.innerHTML = `<span class="t-idx">${i + 1}</span><span class="t-name">${esc(t.title)}</span><button class="t-close" title="Close tab">×</button>`;
      el.addEventListener('mousedown', (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t); } });
      el.addEventListener('click', (e) => { if (e.target.closest('.t-close')) closeTab(t); else activate(t); });
      nav.appendChild(el);
    });
  }

  // ---------- pane tree ----------
  function eachPane(node, fn) {
    if (!node) return;
    if (node.type === 'pane') fn(node);
    else { eachPane(node.a, fn); eachPane(node.b, fn); }
  }
  function findPane(tab, id) { let r = null; eachPane(tab.root, (p) => { if (p.id === id) r = p; }); return r; }
  function countPanes(tab) { let n = 0; eachPane(tab.root, () => n++); return n; }

  function dropField(canvas) {
    const i = fields.findIndex((f) => f.canvas === canvas);
    if (i >= 0) { fields[i].destroy(); fields.splice(i, 1); }
  }

  function renderTab(tab) {
    // Panes keep their DOM nodes; only the split scaffolding is rebuilt.
    tab.body.querySelectorAll('canvas.launcher-pixels').forEach(dropField);
    const keep = [];
    eachPane(tab.root, (p) => keep.push(p.el));
    keep.forEach((el) => el.remove());
    tab.body.innerHTML = '';
    if (!tab.root) {
      const frag = $('#launcher-tpl').content.cloneNode(true);
      tab.body.appendChild(frag);
      tab.body.querySelectorAll('.launch').forEach((b) => b.addEventListener('click', () => openBlock(b.dataset.block)));
      fields.push(new window.PixelField(tab.body.querySelector('.launcher-pixels'), { mode: 'limb', cell: 3, fps: 24, motion: state.motion }));
      renderCwd();
      tab.title = 'new tab';
    } else {
      tab.body.appendChild(buildNode(tab, tab.root));
    }
    renderTabs();
    renderPaneList();
    requestAnimationFrame(() => eachPane(tab.root, (p) => p.block.layout()));
  }

  function buildNode(tab, node) {
    if (node.type === 'pane') return node.el;
    const wrap = document.createElement('div');
    wrap.className = `split ${node.dir}`;
    const a = document.createElement('div');
    const b = document.createElement('div');
    a.className = b.className = 'slot';
    a.style.flex = `${node.ratio} 1 0`;
    b.style.flex = `${1 - node.ratio} 1 0`;
    a.appendChild(buildNode(tab, node.a));
    b.appendChild(buildNode(tab, node.b));
    const g = document.createElement('div');
    g.className = 'gutter';
    g.addEventListener('mousedown', (e) => {
      e.preventDefault();
      g.classList.add('dragging');
      const rect = wrap.getBoundingClientRect();
      const move = (ev) => {
        const r = node.dir === 'row' ? (ev.clientX - rect.left) / rect.width : (ev.clientY - rect.top) / rect.height;
        node.ratio = Math.min(0.85, Math.max(0.15, r));
        a.style.flex = `${node.ratio} 1 0`;
        b.style.flex = `${1 - node.ratio} 1 0`;
      };
      const up = () => {
        g.classList.remove('dragging');
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        eachPane(node, (p) => p.block.layout());
        saveLayout();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    wrap.append(a, g, b);
    return wrap;
  }

  function makePane(kind, cwd, sessionId, title) {
    const def = BLOCKS[kind];
    const pane = { type: 'pane', id: nextId('pane'), kind, title: title || def.title, cwd, state: 'live' };
    const el = document.createElement('div');
    el.className = 'pane';
    el.innerHTML = `
      <div class="pane-head">
        <span class="ph-glyph">${esc(def.glyph)}</span>
        <span class="ph-title"></span>
        <span class="ph-cwd"></span>
        <button class="ph-btn" data-act="split-row" title="Split right (Ctrl+Shift+D)">◫</button>
        <button class="ph-btn" data-act="split-col" title="Split down (Ctrl+Shift+E)">⊟</button>
        <button class="ph-btn" data-act="close" title="Close pane (Ctrl+Shift+W)">×</button>
      </div>
      <div class="pane-body"></div>`;
    pane.el = el;
    el.querySelector('.ph-cwd').textContent = shortPath(cwd);
    el.addEventListener('mousedown', () => focusPane(pane), true);
    el.addEventListener('focusin', () => focusPane(pane, true));
    el.querySelector('.pane-head').addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'close') closePane(pane);
      else if (act === 'split-row') split(pane, 'row', pane.kind);
      else if (act === 'split-col') split(pane, 'col', pane.kind);
    });
    const body = el.querySelector('.pane-body');
    const hooks = {
      sessionId,
      kind,
      cwd,
      fontSize: state.fontSize,
      onTitle: (t) => setPaneTitle(pane, t),
      onCwd: (c) => { pane.cwd = c; el.querySelector('.ph-cwd').textContent = shortPath(c); saveLayout(); },
      onState: (s) => { pane.state = s; renderPaneList(); },
    };
    if (kind === 'agent') pane.block = new window.AgentBlock(body, hooks);
    else if (kind === 'omp') pane.block = new window.TerminalBlock(body, { ...hooks, file: settings.ompPath || 'omp', args: [] });
    else pane.block = new window.TerminalBlock(body, { ...hooks, file: settings.shell, args: settings.shell.includes('powershell') || settings.shell.includes('pwsh') ? ['-NoLogo'] : [] });
    setPaneTitle(pane, title || def.title);
    return pane;
  }

  function setPaneTitle(pane, t) {
    const clean = String(t || '').replace(/^.*[\\/]/, '').trim() || BLOCKS[pane.kind].title;
    pane.title = clean.slice(0, 60);
    pane.el.querySelector('.ph-title').textContent = pane.title;
    const tab = state.tabs.find((tb) => findPane(tb, pane.id));
    if (tab && tab.focused === pane.id) { tab.title = pane.title; renderTabs(); }
    renderPaneList();
  }

  function focusPane(pane, fromFocus) {
    const tab = state.active;
    if (!tab || !findPane(tab, pane.id)) return;
    if (tab.focused !== pane.id) {
      tab.focused = pane.id;
      eachPane(tab.root, (p) => p.el.classList.toggle('focused', p === pane));
      tab.title = pane.title;
      renderTabs();
      renderPaneList();
    }
    if (!fromFocus) setTimeout(() => { if (!pane.el.contains(document.activeElement)) pane.block.focus(); });
  }

  function openBlock(kind) {
    const tab = state.active || newTab();
    if (!tab.root) {
      tab.root = makePane(kind, state.cwd);
      renderTab(tab);
      focusPane(tab.root);
      return;
    }
    const f = findPane(tab, tab.focused);
    if (f) split(f, 'row', kind);
    else { newTab(kind); }
  }

  function split(pane, dir, kind) {
    const tab = state.active;
    const fresh = makePane(kind || pane.kind, pane.cwd || state.cwd);
    const replace = (node) => {
      if (node === pane) return { type: 'split', dir, ratio: 0.5, a: pane, b: fresh };
      if (node.type === 'split') { node.a = replace(node.a); node.b = replace(node.b); }
      return node;
    };
    tab.root = replace(tab.root);
    renderTab(tab);
    focusPane(fresh);
  }

  function closePane(pane) {
    const tab = state.tabs.find((t) => findPane(t, pane.id));
    if (!tab) return;
    let sibling = null;
    const remove = (node) => {
      if (node === pane) return null;
      if (node.type === 'split') {
        if (node.a === pane) { sibling = node.b; return node.b; }
        if (node.b === pane) { sibling = node.a; return node.a; }
        node.a = remove(node.a); node.b = remove(node.b);
      }
      return node;
    };
    tab.root = remove(tab.root);
    pane.block.dispose();
    pane.el.remove();
    let next = null;
    if (sibling) eachPane(sibling, (p) => { if (!next) next = p; });
    tab.focused = next ? next.id : null;
    renderTab(tab);
    if (next) { tab.focused = null; focusPane(next); }
  }

  function renderPaneList() {
    const tab = state.active;
    const ul = $('#pane-list');
    ul.innerHTML = '';
    let n = 0;
    eachPane(tab && tab.root, (p) => {
      n++;
      const li = document.createElement('li');
      li.className = tab.focused === p.id ? 'focused' : '';
      const stateText = p.state === 'busy' ? 'working' : p.state === 'dead' ? 'exited' : '';
      li.innerHTML = `<span>${esc(BLOCKS[p.kind].glyph)}</span><span class="p-name">${esc(p.title)}</span><span class="p-state ${p.state}">${stateText}</span>`;
      li.addEventListener('click', () => focusPane(p));
      ul.appendChild(li);
    });
    $('#pane-count').textContent = n;
  }

  function cycle(dir) {
    const i = state.tabs.indexOf(state.active);
    activate(state.tabs[(i + dir + state.tabs.length) % state.tabs.length]);
  }

  function setFontSize(px) {
    state.fontSize = Math.max(9, Math.min(24, px));
    window.magi.settings.set({ fontSize: state.fontSize });
    for (const t of state.tabs) eachPane(t.root, (p) => p.block.setFontSize(state.fontSize));
    status(`font size ${state.fontSize}`);
  }

  function setMotion(m) {
    state.motion = m;
    window.magi.settings.set({ motion: m });
    fields.forEach((f) => f.setMotion(m));
    status(`motion: ${m}`);
  }

  // ---------- command palette ----------
  const focused = () => state.active && findPane(state.active, state.active.focused);
  const COMMANDS = () => [
    { glyph: 'π', label: 'New agent pane (omp, native)', key: 'Ctrl+Shift+A', run: () => openBlock('agent') },
    { glyph: '▣', label: 'New omp terminal pane', key: 'Ctrl+Shift+O', run: () => openBlock('omp') },
    { glyph: '>_', label: 'New PowerShell pane', key: 'Ctrl+Shift+T', run: () => openBlock('shell') },
    { glyph: '+', label: 'New tab', key: 'Ctrl+Shift+N', run: () => newTab() },
    { glyph: '◫', label: 'Split pane right', key: 'Ctrl+Shift+D', run: () => focused() && split(focused(), 'row') },
    { glyph: '⊟', label: 'Split pane down', key: 'Ctrl+Shift+E', run: () => focused() && split(focused(), 'col') },
    { glyph: '×', label: 'Close pane', key: 'Ctrl+Shift+W', run: () => focused() && closePane(focused()) },
    { glyph: '×', label: 'Close tab', key: '', run: () => closeTab(state.active) },
    { glyph: '⌂', label: 'Change working folder…', key: '', run: pickCwd },
    { glyph: '↘', label: 'Close window (sessions keep running)', key: '', run: () => window.close() },
    { glyph: '⏻', label: 'End all sessions and quit', key: '', run: endAll },
    { glyph: 'A', label: 'Font size: larger', key: 'Ctrl+=', run: () => setFontSize(state.fontSize + 1) },
    { glyph: 'a', label: 'Font size: smaller', key: 'Ctrl+-', run: () => setFontSize(state.fontSize - 1) },
    { glyph: '▚', label: 'Motion: full', key: '', run: () => setMotion('full') },
    { glyph: '▚', label: 'Motion: reduced', key: '', run: () => setMotion('reduced') },
    { glyph: '▚', label: 'Motion: off', key: '', run: () => setMotion('none') },
    ...state.tabs.map((t, i) => ({ glyph: String(i + 1), label: `Go to tab: ${t.title}`, key: i < 9 ? `Ctrl+${i + 1}` : '', run: () => activate(t) })),
  ];

  const pal = { el: $('#palette'), input: $('#palette-input'), list: $('#palette-list'), items: [], sel: 0, back: null };
  function fuzzy(q, s) {
    q = q.toLowerCase(); s = s.toLowerCase();
    let j = 0;
    for (let i = 0; i < s.length && j < q.length; i++) if (s[i] === q[j]) j++;
    return j === q.length;
  }
  function openPalette() {
    pal.back = document.activeElement;
    pal.el.classList.remove('hidden');
    pal.input.value = '';
    pal.sel = 0;
    drawPalette();
    pal.input.focus();
  }
  function closePalette(restore = true) {
    pal.el.classList.add('hidden');
    if (restore && pal.back && pal.back.focus) pal.back.focus();
  }
  function drawPalette() {
    pal.items = COMMANDS().filter((c) => fuzzy(pal.input.value, c.label));
    pal.sel = Math.min(pal.sel, Math.max(0, pal.items.length - 1));
    pal.list.innerHTML = pal.items.map((c, i) =>
      `<li role="option" class="${i === pal.sel ? 'sel' : ''}" data-i="${i}"><span class="pl-glyph">${esc(c.glyph)}</span><span class="pl-label">${esc(c.label)}</span><span class="pl-key">${esc(c.key)}</span></li>`).join('');
    pal.list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
  }
  function runPalette(i) {
    const c = pal.items[i];
    closePalette(false);
    if (c) c.run();
  }
  pal.input.addEventListener('input', () => { pal.sel = 0; drawPalette(); });
  pal.input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); pal.sel = (pal.sel + 1) % Math.max(1, pal.items.length); drawPalette(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); pal.sel = (pal.sel - 1 + pal.items.length) % Math.max(1, pal.items.length); drawPalette(); }
    else if (e.key === 'Enter') { e.preventDefault(); runPalette(pal.sel); }
    else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
  });
  pal.list.addEventListener('click', (e) => { const li = e.target.closest('li'); if (li) runPalette(+li.dataset.i); });
  pal.el.addEventListener('mousedown', (e) => { if (e.target === pal.el) closePalette(); });

  // ---------- keyboard ----------
  window.addEventListener('keydown', (e) => {
    const k = e.key.toLowerCase();
    const inTerminal = !!(document.activeElement && document.activeElement.closest('.xterm'));
    let act = null;
    if (e.ctrlKey && e.shiftKey && !e.altKey) {
      act = { p: openPalette, a: () => openBlock('agent'), o: () => openBlock('omp'), t: () => openBlock('shell'),
        n: () => newTab(), d: () => focused() && split(focused(), 'row'), e: () => focused() && split(focused(), 'col'),
        w: () => focused() && closePane(focused()) }[k];
    } else if (e.ctrlKey && !e.shiftKey && !e.altKey) {
      // Ctrl+K stays omp's "delete to end of line" inside an agent's message box.
      const inComposer = !!(document.activeElement && document.activeElement.closest('.agent-composer'));
      if (k === 'k' && !inTerminal && !inComposer) act = openPalette;
      else if (k === 'tab') act = () => cycle(1);
      else if (k === '=' || k === '+') act = () => setFontSize(state.fontSize + 1);
      else if (k === '-') act = () => setFontSize(state.fontSize - 1);
      else if (/^[1-9]$/.test(k) && state.tabs[+k - 1]) act = () => activate(state.tabs[+k - 1]);
    } else if (e.ctrlKey && e.shiftKey && k === 'tab') act = () => cycle(-1);
    if (e.ctrlKey && e.shiftKey && k === 'tab') act = () => cycle(-1);
    if (act) { e.preventDefault(); e.stopPropagation(); act(); }
  }, true);

  async function endAll() {
    if (!confirm('End every terminal and omp session and quit MAGI_SYS?')) return;
    state.ending = true;
    await window.magi.daemon.stop();
    window.close();
  }

  window.magi.daemon.onLost(() => {
    if (state.ending) return;
    for (const t of state.tabs) eachPane(t.root, (p) => p.block.lost && p.block.lost());
    status('daemon stopped: sessions ended (Enter in a terminal or "restart" in an agent starts a new one)');
  });
  window.magi.daemon.onMismatch(() => {
    status('the running daemon is from another MAGI_SYS version: use "End all sessions and quit" to update it');
  });

  // ---------- boot ----------
  renderCwd();
  if (!(await restore())) newTab();
  if (!state.tabs.length) newTab();
})();
