// MAGI_SYS — main process
// Owns the window, the PTYs (terminal blocks) and the omp ACP processes (agent blocks).
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const pty = require('@lydell/node-pty');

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
const ptys = new Map();   // id -> pty
const agents = new Map(); // id -> child process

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
        try { const r = await win.webContents.executeJavaScript(process.env.MAGI_SNAP_JS); if (r !== undefined) console.log("[snap]", r); } catch (e) { console.error(e); }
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

// Resolve a bare command name (e.g. "omp") to a full path using PATH and PATHEXT,
// since the Windows PTY backend will not search for it.
function resolveExe(file) {
  if (!file || path.isAbsolute(file) || file.includes('/') || file.includes('\\')) return file;
  const exts = process.platform === 'win32'
    ? ['', ...(process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.toLowerCase())]
    : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const full = path.join(dir, file + (path.extname(file) ? '' : ext));
      try { if (fs.statSync(full).isFile()) return full; } catch {}
    }
  }
  // omp's default Windows install location, in case PATH was not inherited.
  const fallback = path.join(os.homedir(), 'AppData', 'Local', 'omp', `${file}.exe`);
  return fs.existsSync(fallback) ? fallback : file;
}

// ---------- terminal blocks ----------
ipcMain.handle('pty:create', (_e, { id, file, args, cwd, cols, rows }) => {
  if (process.env.MAGI_DEBUG) console.log('[pty:create]', JSON.stringify({ id, file, resolved: resolveExe(file), args, cwd, cols, rows }));
  try {
    const p = pty.spawn(resolveExe(file), args || [], {
      name: 'xterm-256color',
      cols: cols || 100,
      rows: rows || 30,
      cwd: cwd && fs.existsSync(cwd) ? cwd : settings.cwd,
      env: { ...process.env, TERM_PROGRAM: 'MAGI_SYS', COLORTERM: 'truecolor' },
    });
    ptys.set(id, p);
    p.onData((d) => send('pty:data', id, d));
    p.onExit(({ exitCode }) => { ptys.delete(id); send('pty:exit', id, exitCode); });
    return { ok: true, pid: p.pid };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});
ipcMain.on('pty:write', (_e, id, data) => { const p = ptys.get(id); if (p) p.write(data); });
ipcMain.on('pty:resize', (_e, id, cols, rows) => {
  const p = ptys.get(id);
  if (p && cols > 0 && rows > 0) { try { p.resize(cols, rows); } catch {} }
});
ipcMain.on('pty:kill', (_e, id) => {
  const p = ptys.get(id);
  if (p) { try { p.kill(); } catch {} ptys.delete(id); }
});

// ---------- agent blocks (omp over ACP, newline-delimited JSON-RPC on stdio) ----------
ipcMain.handle('acp:start', (_e, { id, cwd, args }) => {
  try {
    const child = spawn(resolveExe(settings.ompPath || 'omp'), ['acp', ...(args || [])], {
      cwd: cwd && fs.existsSync(cwd) ? cwd : settings.cwd,
      env: { ...process.env },
      windowsHide: true,
    });
    agents.set(id, child);
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) send('acp:msg', id, line);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => send('acp:stderr', id, d));
    child.on('error', (err) => send('acp:exit', id, String(err.message || err)));
    child.on('exit', (code) => { agents.delete(id); send('acp:exit', id, code); });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});
ipcMain.on('acp:send', (_e, id, line) => {
  const c = agents.get(id);
  if (c && c.stdin.writable) c.stdin.write(line + '\n');
});
ipcMain.on('acp:kill', (_e, id) => {
  const c = agents.get(id);
  if (c) { try { c.kill(); } catch {} agents.delete(id); }
});

// ---------- lifecycle ----------
app.whenReady().then(() => {
  settings = loadSettings();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  for (const p of ptys.values()) { try { p.kill(); } catch {} }
  for (const c of agents.values()) { try { c.kill(); } catch {} }
  if (process.platform !== 'darwin') app.quit();
});
