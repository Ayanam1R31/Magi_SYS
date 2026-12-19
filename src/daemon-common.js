// Shared between the daemon and the app: where the daemon listens and how messages are framed.
const path = require('path');
const os = require('os');
const fs = require('fs');

const PROTOCOL = 1;

function profileSuffix() {
  const p = (process.env.MAGI_PROFILE || '').replace(/[^a-z0-9_-]/gi, '');
  return p ? `-${p}` : '';
}

function pipePath(dataDir) {
  if (process.platform === 'win32') {
    const user = (os.userInfo().username || 'user').replace(/[^a-z0-9_-]/gi, '_');
    return `\\\\.\\pipe\\magi-sys-${user}${profileSuffix()}`;
  }
  return path.join(dataDir, 'daemon.sock');
}

const infoFile = (dataDir) => path.join(dataDir, 'daemon.json');

// Newline-delimited JSON over a stream.
function lineReader(onMessage) {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      onMessage(msg);
    }
  };
}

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

module.exports = { PROTOCOL, pipePath, infoFile, lineReader, resolveExe };
