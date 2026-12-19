// MAGI_SYS — main process
// Owns the window. Terminals and omp sessions live in the daemon (src/daemon.js), which keeps
// running after the window closes; this process connects to it and relays to the UI.
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { DaemonClient } = require('./daemon-client');
const { resolveExe } = require('./daemon-common');

// MAGI_PROFILE=name gives a fully separate profile (settings, daemon, sessions). Used for testing.
if (process.env.MAGI_PROFILE) {
  const p = process.env.MAGI_PROFILE.replace(/[^a-z0-9_-]/gi, '');
  app.setPath('userData', path.join(app.getPath('appData'), `magi-sys-${p}`));
}

const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = {
  cwd: os.homedir(),
  ompPath: 'omp',
  shell: process.platform === 'win32' ? 'powershell.exe' : (process.env.SHELL || 'bash'),
  fontSize: 13,
  motion: 'full', // full | reduced | none
};

function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8')) }; }
  catch { return { ...DEFAULTS }; }
}
function saveSettings(s) {
  fs.mkdirSync(path.dirname(SETTINGS_FILE()), { recursive: true });
  fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(s, null, 2));
}

let settings;
let win;
let daemon;

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 760,
    minHeight: 480,
    backgroundColor: '#0a0a0a',
    title: 'MAGI_SYS',
    titleBarStyle: 'hidden',
    titleBarOverlay: process.platform === 'win32'
      ? { color: '#0a0a0a', symbolColor: '#d6d6d6', height: 38 }
      : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: !process.env.MAGI_SNAP,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Dev hook: MAGI_SNAP=out.png [MAGI_SNAP_JS="..."] [MAGI_SNAP_DELAY=ms] captures the window and quits.
  if (process.env.MAGI_DEBUG) win.webContents.on('console-message', (e) => console.log('[renderer]', e.message || e));
  if (process.env.MAGI_SNAP) {
    win.webContents.once('did-finish-load', async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      await wait(800);
      if (process.env.MAGI_SNAP_JS) {
        try { const r = await win.webContents.executeJavaScript(process.env.MAGI_SNAP_JS); if (r !== undefined) console.log('[snap]', r); } catch (e) { console.error(e); }
      }
      await wait(+process.env.MAGI_SNAP_DELAY || 1500);
      const img = await win.webContents.capturePage();
      fs.writeFileSync(process.env.MAGI_SNAP, img.toPNG());
      app.quit();
    });
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ---------- settings ----------
ipcMain.handle('settings:get', () => settings);
ipcMain.handle('settings:set', (_e, patch) => {
  settings = { ...settings, ...patch };
  saveSettings(settings);
  return settings;
});
ipcMain.handle('dialog:pickFolder', async (_e, current) => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose working folder',
    defaultPath: current || settings.cwd,
    properties: ['openDirectory', 'createDirectory'],
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('sys:info', () => ({
  host: os.hostname(),
  platform: process.platform,
  user: os.userInfo().username,
  versions: { electron: process.versions.electron, node: process.versions.node },
}));

// ---------- daemon ----------
// Wrap a daemon request so failures come back to the UI as {ok:false, error} instead of throwing.
const call = (op, args) => daemon.request(op, args).then(
  (result) => ({ ok: true, result }),
  (err) => ({ ok: false, error: String(err && err.message || err) }),
);

ipcMain.handle('daemon:state', async () => {
  const r = await call('state');
  return r.ok ? { ...r.result, ok: true } : r;
});
ipcMain.on('daemon:layout', (_e, layout) => { daemon.request('layout.set', { layout }).catch(() => {}); });
ipcMain.handle('daemon:stop', () => call('daemon.stop'));

ipcMain.handle('session:attach', async (_e, id) => {
  const r = await call('session.attach', { id });
  return r.ok ? r.result : null;
});
ipcMain.on('session:kill', (_e, id) => { daemon.request('session.kill', { id }).catch(() => {}); });

ipcMain.handle('pty:create', async (_e, { id, file, args, cwd, cols, rows, meta }) => {
  const r = await call('pty.create', { id, file, args, cwd: cwd || settings.cwd, cols, rows, meta });
  return r.ok ? { ok: true, pid: r.result.pid } : r;
});
ipcMain.on('pty:write', (_e, id, data) => daemon.cast('pty.write', { id, data }));
ipcMain.on('pty:resize', (_e, id, cols, rows) => daemon.cast('pty.resize', { id, cols, rows }));

ipcMain.handle('acp:start', async (_e, { id, cwd, args, meta }) => {
  const r = await call('acp.start', { id, file: settings.ompPath || 'omp', cwd: cwd || settings.cwd, args, meta });
  return r.ok ? { ok: true } : r;
});
ipcMain.on('acp:send', (_e, id, line) => daemon.cast('acp.send', { id, line }));
ipcMain.on('acp:note', (_e, id, note) => daemon.cast('acp.note', { id, note }));

// ---------- !commands: run through omp's own bash engine, like omp's terminal UI does ----------
const shells = new Map();
ipcMain.handle('shell:run', (_e, { runId, command, cwd }) => {
  try {
    const child = spawn(resolveExe(settings.ompPath || 'omp'), ['bash', '-c', command], {
      cwd: cwd && fs.existsSync(cwd) ? cwd : settings.cwd,
      env: { ...process.env, NO_COLOR: '1' },
      windowsHide: true,
    });
    shells.set(runId, child);
    const out = (d) => send('shell:data', runId, d.toString('utf8'));
    child.stdout.on('data', out);
    child.stderr.on('data', out);
    child.on('error', (err) => { shells.delete(runId); send('shell:exit', runId, String(err.message || err)); });
    child.on('close', (code) => { shells.delete(runId); send('shell:exit', runId, code); });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});
ipcMain.on('shell:kill', (_e, runId) => { const c = shells.get(runId); if (c) { try { c.kill(); } catch {} } });

// ---------- push-to-talk: omp's own speech-to-text, through `omp --mode rpc` ----------
// omp records from the microphone and transcribes locally with the model set in its config
// (modelRoles.dictation), exactly as in its terminal UI. One helper process serves every pane;
// it is started ahead of use, because the first start loads the speech model.
const dictation = {
  child: null,
  ready: null,
  pending: new Map(),
  seq: 0,
  lastError: '',
  start() {
    if (this.child) return this.ready;
    let child;
    try {
      child = spawn(resolveExe(settings.ompPath || 'omp'),
        ['--mode', 'rpc', '--no-session', '--no-tools', '--no-lsp', '--no-extensions'],
        { cwd: os.tmpdir(), windowsHide: true, env: { ...process.env, NO_COLOR: '1' } });
    } catch (err) {
      return Promise.reject(err);
    }
    this.child = child;
    let buf = '';
    let resolveReady;
    let rejectReady;
    this.ready = new Promise((res, rej) => { resolveReady = res; rejectReady = rej; });
    this.ready.catch(() => {});
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m.type === 'ready') resolveReady();
        else if (m.type === 'response' && m.id && this.pending.has(m.id)) {
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          p(m.success ? { ok: true, ...(m.data || {}) } : { ok: false, error: m.error || 'failed' });
        } else if (m.type && m.type.startsWith('dictation_')) send('dictation:event', m);
      }
    });
    child.stderr.on('data', (d) => { this.lastError = String(d).trim().slice(-400); });
    const gone = (why) => {
      if (this.child !== child) return;
      this.child = null;
      rejectReady(new Error(why));
      for (const p of this.pending.values()) p({ ok: false, error: why });
      this.pending.clear();
      send('dictation:event', { type: 'dictation_end', text: '', error: why });
    };
    child.on('error', (err) => gone(String(err.message || err)));
    child.on('close', (code) => gone(`speech helper exited (${code})${this.lastError ? ': ' + this.lastError : ''}`));
    setTimeout(() => rejectReady(new Error('omp did not start its speech helper in time')), 30000);
    return this.ready;
  },
  async command(cmd) {
    await this.start();
    const id = `d${++this.seq}`;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.child.stdin.write(JSON.stringify({ id, ...cmd }) + '\n');
    });
  },
  stopProcess() { if (this.child) { try { this.child.kill(); } catch {} this.child = null; } },
};
const fail = (err) => ({ ok: false, error: String(err && err.message || err) });
ipcMain.handle('dictation:warm', () => dictation.start().then(() => ({ ok: true }), fail));
ipcMain.handle('dictation:start', (_e, captureId) => dictation.command({ type: 'dictation_start', captureId }).catch(fail));
ipcMain.handle('dictation:stop', () => dictation.command({ type: 'dictation_stop' }).catch(fail));
app.on('will-quit', () => dictation.stopProcess());

// ---------- files, for @mentions and attachments ----------
const SKIP_DIRS = new Set(['.git', 'node_modules', '.hg', '.svn', 'dist', 'build', 'out', '.next', '.venv', 'venv', '__pycache__', 'target', '.cache']);
const fileIndex = new Map(); // cwd -> { at, files }
function listFiles(cwd) {
  const hit = fileIndex.get(cwd);
  if (hit && Date.now() - hit.at < 20000) return hit.files;
  const files = [];
  const walk = (dir, rel, depth) => {
    if (files.length >= 8000 || depth > 12) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.length >= 8000) return;
      if (e.name.startsWith('.') && e.name !== '.github' && e.name !== '.env.example') { if (e.isDirectory()) continue; }
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) { files.push(r + '/'); walk(path.join(dir, e.name), r, depth + 1); } }
      else files.push(r);
    }
  };
  // Never index a whole home folder or drive root: too big, and not a project.
  const root = path.parse(cwd).root;
  if (cwd !== root && path.resolve(cwd) !== path.resolve(os.homedir())) walk(cwd, '', 0);
  fileIndex.set(cwd, { at: Date.now(), files });
  return files;
}
ipcMain.handle('fs:list', (_e, { cwd, query }) => {
  const files = listFiles(cwd || settings.cwd);
  const q = String(query || '').toLowerCase().replace(/\\/g, '/');
  if (!q) return files.slice(0, 60);
  const score = (f) => {
    const l = f.toLowerCase();
    const base = l.slice(l.lastIndexOf('/', l.length - 2) + 1);
    if (base.startsWith(q)) return 0;
    if (l.startsWith(q)) return 1;
    if (base.includes(q)) return 2;
    if (l.includes(q)) return 3;
    let j = 0;
    for (let i = 0; i < l.length && j < q.length; i++) if (l[i] === q[j]) j++;
    return j === q.length ? 4 : 99;
  };
  return files.map((f) => [score(f), f]).filter(([s]) => s < 99)
    .sort((a, b) => a[0] - b[0] || a[1].length - b[1].length).slice(0, 60).map(([, f]) => f);
});

const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
const MAX_TEXT = 512 * 1024;
const MAX_IMAGE = 8 * 1024 * 1024;
function readForPrompt(full) {
  const st = fs.statSync(full);
  if (st.isDirectory()) return { ok: false, error: 'is a folder' };
  const ext = path.extname(full).toLowerCase();
  const uri = 'file:///' + full.replace(/\\/g, '/').replace(/^\/+/, '');
  if (IMAGE_TYPES[ext]) {
    if (st.size > MAX_IMAGE) return { ok: false, error: 'image is larger than 8 MB' };
    return { ok: true, kind: 'image', name: path.basename(full), path: full, uri, mimeType: IMAGE_TYPES[ext], data: fs.readFileSync(full).toString('base64') };
  }
  const buf = fs.readFileSync(full);
  if (buf.subarray(0, 8000).includes(0)) return { ok: false, error: 'looks like a binary file' };
  const truncated = buf.length > MAX_TEXT;
  return { ok: true, kind: 'file', name: path.basename(full), path: full, uri, mimeType: 'text/plain', text: buf.subarray(0, MAX_TEXT).toString('utf8'), truncated, size: st.size };
}
ipcMain.handle('fs:read', (_e, { cwd, file }) => {
  try {
    const full = path.isAbsolute(file) ? file : path.join(cwd || settings.cwd, file);
    return readForPrompt(full);
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});
ipcMain.handle('dialog:pickFiles', async (_e, cwd) => {
  const r = await dialog.showOpenDialog(win, { title: 'Attach files', defaultPath: cwd || settings.cwd, properties: ['openFile', 'multiSelections'] });
  return r.canceled ? [] : r.filePaths;
});

function wireDaemon() {
  daemon.on('event', (m) => {
    switch (m.ev) {
      case 'pty:data': return send('pty:data', m.id, m.data, m.seq);
      case 'pty:exit': return send('pty:exit', m.id, m.code, m.seq);
      case 'acp:msg': return send('acp:msg', m.id, m.line, m.seq);
      case 'acp:stderr': return send('acp:stderr', m.id, m.text, m.seq);
      case 'acp:exit': return send('acp:exit', m.id, m.code, m.seq);
      default: return undefined;
    }
  });
  daemon.on('lost', () => send('daemon:lost'));
  daemon.on('mismatch', (v) => send('daemon:mismatch', v));
}

// ---------- lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  // One window per profile: a second launch just brings the first forward.
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });

  app.whenReady().then(() => {
    settings = loadSettings();
    // No application menu: its default accelerators (Ctrl+R reload, Ctrl+= zoom, Ctrl+W close)
    // would take keys that MAGI_SYS and omp use.
    Menu.setApplicationMenu(null);
    daemon = new DaemonClient(app.getPath('userData'));
    wireDaemon();
    daemon.ensure().catch(() => {}); // start it early; the UI asks again when it needs it
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  // Closing the window leaves the daemon, and every session in it, running.
  app.on('window-all-closed', () => {
    if (daemon) daemon.close();
    if (process.platform !== 'darwin') app.quit();
  });
}
