// MAGI_SYS — main process
// Owns the window. Terminals and omp sessions live in the daemon (src/daemon.js), which keeps
// running after the window closes; this process connects to it and relays to the UI.
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { DaemonClient } = require('./daemon-client');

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
