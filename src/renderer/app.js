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
  // A tab shows the name you gave it, otherwise the title of its focused pane.
  const tabLabel = (t) => t.name || t.title;
  let lastTabClick = null; // for double-click to rename (the first click re-renders the tab bar)

  function renameTab(tab) {
    if (!tab) return;
    state.renaming = tab;
    renderTabs();
  }

  function finishRename(tab, value) {
    if (state.renaming !== tab) return;
    state.renaming = null;
    if (value !== null) {
      const name = String(value).replace(/\s+/g, ' ').trim().slice(0, 40);
      tab.name = name || undefined;
      status(name ? `tab named "${name}"` : 'tab name cleared');
    }
    renderTabs();
    const f = findPane(tab, tab.focused);
    if (f && tab === state.active) f.block.focus();
  }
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
        return { title: t.title, name: t.name, focused: Math.max(0, ids.indexOf(t.focused)), root: serialize(t.root) };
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
      const tab = { id: nextId('tab'), title: t.title || 'new tab', name: t.name || undefined, root: deserialize(t.root), focused: null, body: document.createElement('div') };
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
    // Keep what is being typed into a tab's name when the bar re-renders (pane titles change often).
    const old = nav.querySelector('.t-edit');
    const carry = old ? { value: old.value, a: old.selectionStart, b: old.selectionEnd } : null;
    if (old) old.dataset.gone = '1';
    nav.innerHTML = '';
    state.tabs.forEach((t, i) => {
      const el = document.createElement('div');
      el.className = `tab${t === state.active ? ' active' : ''}`;
      el.setAttribute('role', 'tab');
      el.title = `${tabLabel(t)}\nDouble-click to rename`;
      el.innerHTML = `<span class="t-idx">${i + 1}</span><span class="t-name">${esc(tabLabel(t))}</span><button class="t-close" title="Close tab">×</button>`;
      if (state.renaming === t) {
        el.classList.add('renaming');
        const input = document.createElement('input');
        input.className = 't-edit';
        input.value = carry ? carry.value : tabLabel(t);
        input.placeholder = t.title;
        input.spellcheck = false;
        input.setAttribute('aria-label', 'Tab name (empty to go back to the automatic name)');
        input.addEventListener('mousedown', (e) => e.stopPropagation());
        input.addEventListener('click', (e) => e.stopPropagation());
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); finishRename(t, input.value); }
          else if (e.key === 'Escape') { e.preventDefault(); finishRename(t, null); }
        });
        input.addEventListener('blur', () => { if (!input.dataset.gone) finishRename(t, input.value); });
        el.querySelector('.t-name').replaceWith(input);
        // Focus once the tab is in the page (it is appended below).
        queueMicrotask(() => {
          input.focus();
          if (carry) input.setSelectionRange(carry.a, carry.b); else input.select();
        });
      }
      el.addEventListener('mousedown', (e) => {
        if (e.button === 1) { e.preventDefault(); closeTab(t); return; }
        if (e.button === 0 && !e.target.closest('.t-close') && state.renaming !== t) startDrag(e, { kind: 'tab', tab: t, label: tabLabel(t) });
      });
      el.addEventListener('click', (e) => {
        if (drag.justDropped || state.renaming === t) return;
        if (e.target.closest('.t-close')) { closeTab(t); return; }
        const now = Date.now();
        if (lastTabClick && lastTabClick.tab === t && now - lastTabClick.at < 450) { lastTabClick = null; renameTab(t); return; }
        lastTabClick = { tab: t, at: now };
        activate(t);
      });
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
    el.querySelector('.pane-head').addEventListener('mousedown', (e) => {
      if (e.button === 0 && !e.target.closest('.ph-btn')) startDrag(e, { kind: 'pane', pane, label: pane.title });
    });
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

  // ---------- moving panes and tabs: drag a pane's header or a tab ----------
  // Nothing is closed or restarted: the same pane objects (and their sessions) move between trees.
  const tabOf = (pane) => state.tabs.find((t) => findPane(t, pane.id));
  const firstPane = (node) => { let f = null; eachPane(node, (p) => { if (!f) f = p; }); return f; };
  const contains = (node, target) => { let hit = false; eachPane(node, (p) => { if (p === target) hit = true; }); return hit; };

  // Remove a tab whose panes have all moved elsewhere.
  function dropTab(tab) {
    tab.body.querySelectorAll('canvas.launcher-pixels').forEach(dropField);
    tab.body.remove();
    state.tabs.splice(state.tabs.indexOf(tab), 1);
    if (state.active === tab) state.active = null;
  }

  // Take a pane or subtree out of its tab, keeping everything in it running.
  function detach(tab, node) {
    if (tab.root === node) tab.root = null;
    else {
      const cut = (n) => {
        if (n.type !== 'split') return n;
        if (n.a === node) return n.b;
        if (n.b === node) return n.a;
        n.a = cut(n.a); n.b = cut(n.b);
        return n;
      };
      tab.root = cut(tab.root);
    }
    if (!tab.root) { dropTab(tab); return; }
    if (!findPane(tab, tab.focused)) tab.focused = firstPane(tab.root).id;
    renderTab(tab);
  }

  // Put a node beside `target` on one side, or as the whole tab when the tab is empty.
  function insert(tab, target, node, zone) {
    if (!tab.root) { tab.root = node; return; }
    if (!target) target = findPane(tab, tab.focused) || firstPane(tab.root);
    const dir = zone === 'left' || zone === 'right' ? 'row' : 'col';
    const first = zone === 'left' || zone === 'top';
    const wrap = (n) => {
      if (n === target) return { type: 'split', dir, ratio: 0.5, a: first ? node : target, b: first ? target : node };
      if (n.type === 'split') { n.a = wrap(n.a); n.b = wrap(n.b); }
      return n;
    };
    tab.root = wrap(tab.root);
  }

  function swapPanes(a, b) {
    const ta = tabOf(a);
    const tb = tabOf(b);
    const sw = (n) => {
      if (n === a) return b;
      if (n === b) return a;
      if (n.type === 'split') { n.a = sw(n.a); n.b = sw(n.b); }
      return n;
    };
    ta.root = sw(ta.root);
    if (tb !== ta) tb.root = sw(tb.root);
    if (ta.focused === a.id) ta.focused = b.id;
    if (tb !== ta && tb.focused === b.id) tb.focused = a.id;
    if (tb !== ta) renderTab(ta);
    renderTab(tb);
    activate(tb);
    focusPane(a);
  }

  // Move a pane (or a whole tab's panes) next to `target` in `toTab`; toTab 'new' makes a tab.
  function moveNode(node, fromTab, toTab, target, zone) {
    if (target && (target === node || contains(node, target))) return;
    if (toTab === fromTab && !target && toTab !== 'new') return;
    detach(fromTab, node);
    if (toTab === 'new') {
      toTab = { id: nextId('tab'), title: 'new tab', root: null, focused: null, body: document.createElement('div') };
      toTab.body.className = 'tab-body';
      $('#stage').appendChild(toTab.body);
      state.tabs.push(toTab);
    }
    insert(toTab, target, node, zone || 'right');
    renderTab(toTab);
    activate(toTab);
    focusPane(firstPane(node));
    status(node.type === 'pane' ? `moved ${node.title}` : 'moved panes');
  }

  // ----- the drag itself -----
  const drag = { justDropped: false };
  const ghost = document.createElement('div');
  ghost.id = 'drag-ghost';
  const zoneEl = document.createElement('div');
  zoneEl.id = 'drop-zone';
  document.body.append(ghost, zoneEl);

  function startDrag(e, source) {
    const x0 = e.clientX;
    const y0 = e.clientY;
    let active = false;
    const move = (ev) => {
      if (!active) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
        active = true;
        drag.source = source;
        drag.fromTab = source.kind === 'tab' ? source.tab : tabOf(source.pane);
        ghost.textContent = source.kind === 'tab' ? `tab: ${source.label}` : source.label;
        ghost.style.display = 'block';
        document.body.classList.add('dragging-pane');
      }
      ev.preventDefault();
      ghost.style.left = `${ev.clientX + 14}px`;
      ghost.style.top = `${ev.clientY + 12}px`;
      drag.target = dropTarget(ev);
      showTarget(drag.target);
    };
    const end = (drop) => {
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      window.removeEventListener('keydown', key, true);
      clearTimeout(drag.hoverTimer);
      if (!active) return;
      ghost.style.display = 'none';
      zoneEl.style.display = 'none';
      document.body.classList.remove('dragging-pane');
      document.querySelectorAll('.drop-target, .drop-before, .drop-after').forEach((x) => x.classList.remove('drop-target', 'drop-before', 'drop-after'));
      drag.justDropped = true;
      setTimeout(() => { drag.justDropped = false; });
      if (drop && drag.target) performDrop(drag.source, drag.fromTab, drag.target);
      drag.source = drag.target = null;
    };
    const up = () => end(true);
    const key = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(false); } };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', up, true);
    window.addEventListener('keydown', key, true);
  }

  function dropTarget(ev) {
    const src = drag.source;
    const el = document.elementFromPoint(ev.clientX, ev.clientY);
    if (!el) return null;
    const tabEl = el.closest('#tabs .tab');
    if (tabEl) {
      const tab = state.tabs[[...$('#tabs').children].indexOf(tabEl)];
      // Hovering a tab switches to it, so you can drop into one of its panes.
      if (tab && tab !== state.active && drag.hoverTab !== tab) {
        clearTimeout(drag.hoverTimer);
        drag.hoverTab = tab;
        drag.hoverTimer = setTimeout(() => { if (drag.source) activate(tab); }, 450);
      }
      if (!tab) return null;
      if (src.kind === 'tab') {
        const r = tabEl.getBoundingClientRect();
        return { type: 'reorder', tab, el: tabEl, after: ev.clientX > r.left + r.width / 2 };
      }
      return tab === drag.fromTab ? null : { type: 'tab', tab, el: tabEl };
    }
    drag.hoverTab = null;
    clearTimeout(drag.hoverTimer);
    if (el.closest('#new-tab')) {
      if (src.kind === 'tab' || countPanes(drag.fromTab) < 2) return null;
      return { type: 'newtab', el: $('#new-tab') };
    }
    const tab = state.active;
    if (!tab || !el.closest('#stage')) return null;
    if (!tab.root) return { type: 'empty', tab, rect: tab.body.getBoundingClientRect() };
    const paneEl = el.closest('.pane');
    if (!paneEl) return null;
    let pane = null;
    eachPane(tab.root, (p) => { if (p.el === paneEl) pane = p; });
    if (!pane) return null;
    if (src.kind === 'pane' && pane === src.pane) return null;
    if (src.kind === 'tab' && src.tab === tab) return null;
    const r = paneEl.getBoundingClientRect();
    const fx = (ev.clientX - r.left) / r.width;
    const fy = (ev.clientY - r.top) / r.height;
    const edges = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
    const [side, dist] = Object.entries(edges).sort((a, b) => a[1] - b[1])[0];
    const zone = dist < 0.3 || src.kind === 'tab' ? side : 'center';
    return { type: 'pane', tab, pane, zone, rect: r };
  }

  function showTarget(t) {
    document.querySelectorAll('.drop-target, .drop-before, .drop-after').forEach((x) => x.classList.remove('drop-target', 'drop-before', 'drop-after'));
    zoneEl.style.display = 'none';
    if (!t) return;
    if (t.type === 'reorder') { t.el.classList.add(t.after ? 'drop-after' : 'drop-before'); return; }
    if (t.el) { t.el.classList.add('drop-target'); return; }
    let { left, top, width, height } = t.rect;
    let label = 'move here';
    if (t.type === 'pane') {
      if (t.zone === 'left') width /= 2;
      else if (t.zone === 'right') { left += width / 2; width /= 2; }
      else if (t.zone === 'top') height /= 2;
      else if (t.zone === 'bottom') { top += height / 2; height /= 2; }
      label = t.zone === 'center' ? 'swap' : '';
    }
    Object.assign(zoneEl.style, { display: 'flex', left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    zoneEl.textContent = label;
  }

  function performDrop(src, fromTab, t) {
    if (!state.tabs.includes(fromTab)) return;
    if (t.type === 'reorder') {
      const from = state.tabs.indexOf(src.tab);
      state.tabs.splice(from, 1);
      let to = state.tabs.indexOf(t.tab);
      if (to < 0) to = state.tabs.length; else if (t.after) to++;
      state.tabs.splice(to, 0, src.tab);
      renderTabs();
      activate(src.tab);
      return;
    }
    const node = src.kind === 'tab' ? src.tab.root : src.pane;
    if (!node) return; // an empty tab has nothing to move into a pane
    if (t.type === 'tab') return moveNode(node, fromTab, t.tab, null, 'right');
    if (t.type === 'newtab') return moveNode(node, fromTab, 'new', null);
    if (t.type === 'empty') return moveNode(node, fromTab, t.tab, null);
    if (t.type === 'pane') {
      if (t.zone === 'center' && src.kind === 'pane') return swapPanes(src.pane, t.pane);
      return moveNode(node, fromTab, t.tab, t.pane, t.zone);
    }
    return undefined;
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
    { glyph: '✎', label: 'Rename tab…', key: 'double-click tab', run: () => renameTab(state.active) },
    ...(state.active && state.active.name ? [{ glyph: '✎', label: 'Clear tab name (use the pane title)', key: '', run: () => { state.active.name = undefined; renderTabs(); } }] : []),
    { glyph: '⌂', label: 'Change working folder…', key: '', run: pickCwd },
    { glyph: '↘', label: 'Close window (sessions keep running)', key: '', run: () => window.close() },
    { glyph: '⏻', label: 'End all sessions and quit', key: '', run: endAll },
    { glyph: 'A', label: 'Font size: larger', key: 'Ctrl+=', run: () => setFontSize(state.fontSize + 1) },
    { glyph: 'a', label: 'Font size: smaller', key: 'Ctrl+-', run: () => setFontSize(state.fontSize - 1) },
    { glyph: '▚', label: 'Motion: full', key: '', run: () => setMotion('full') },
    { glyph: '▚', label: 'Motion: reduced', key: '', run: () => setMotion('reduced') },
    { glyph: '▚', label: 'Motion: off', key: '', run: () => setMotion('none') },
    ...(focused() ? state.tabs.filter((t) => t !== state.active).map((t) => ({
      glyph: '⇥', label: `Move pane to tab: ${tabLabel(t)}`, key: '', run: () => moveNode(focused(), state.active, t, null, 'right'),
    })) : []),
    ...(focused() && countPanes(state.active) > 1 ? [{ glyph: '⇥', label: 'Move pane to a new tab', key: '', run: () => moveNode(focused(), state.active, 'new', null) }] : []),
    ...(focused() ? state.tabs.filter((t) => t !== state.active && t.root).map((t) => ({
      glyph: '◫', label: `Bring tab here, side by side: ${tabLabel(t)}`, key: '', run: () => moveNode(t.root, t, state.active, focused(), 'right'),
    })) : []),
    ...state.tabs.map((t, i) => ({ glyph: String(i + 1), label: `Go to tab: ${tabLabel(t)}`, key: i < 9 ? `Ctrl+${i + 1}` : '', run: () => activate(t) })),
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
