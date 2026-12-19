// MAGI_SYS daemon — owns every terminal and omp session so they outlive the window.
//
// Started by the app (Electron running as plain Node) as a detached background process.
// Listens on a per-user named pipe (a Unix socket elsewhere) and speaks newline-delimited JSON:
//   client → daemon  {t:'req', id, op, args}   expects {t:'res', id, ok, result | error}
//                    {t:'cast', op, args}      fire-and-forget (keystrokes, resizes)
//   daemon → client  {t:'ev', ev, id, ...}     output from sessions, broadcast to every client
// Clients must say hello with the token from daemon.json (readable only by this user) first.
const net = require('net');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const pty = require('@lydell/node-pty');
const { PROTOCOL, pipePath, infoFile, lineReader, resolveExe } = require('./daemon-common');

const DATA_DIR = process.env.MAGI_DATA_DIR;
if (!DATA_DIR) { console.error('MAGI_DATA_DIR is not set'); process.exit(2); }
fs.mkdirSync(DATA_DIR, { recursive: true });

const PIPE = pipePath(DATA_DIR);
const TOKEN = crypto.randomBytes(24).toString('hex');
const SCROLLBACK_MAX = 2 * 1024 * 1024;   // per terminal, raw bytes kept for reattach
const AGENT_LOG_MAX = 48 * 1024 * 1024;   // per agent, ACP traffic kept for replay
const IDLE_EXIT_MS = 10 * 60 * 1000;       // exit after this long with no window and nothing running

// ---------- logging ----------
const LOG_FILE = path.join(DATA_DIR, 'daemon.log');
function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(' ')}\n`;
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    fs.appendFileSync(LOG_FILE, line);
  } catch {}
}
process.on('uncaughtException', (err) => log('uncaught', err && err.stack || err));

// ---------- state ----------
const sessions = new Map(); // id -> session
const clients = new Set();  // authenticated sockets
let layout = null;          // the window's tabs and splits, so a new window can rebuild them
let lastActivity = Date.now();

function broadcast(msg) {
  const line = JSON.stringify(msg) + '\n';
  for (const c of clients) { if (!c.destroyed) c.write(line); }
}

function summary(s) {
  return { id: s.id, kind: s.kind, alive: s.alive, exitCode: s.exitCode, meta: s.meta, startedAt: s.startedAt };
}

function killSession(s) {
  s.killed = true;
  try { s.proc.kill(); } catch {}
}

// ---------- terminals ----------
function createPty({ id, file, args, cwd, cols, rows, env, meta }) {
  const old = sessions.get(id);
  if (old && old.alive) killSession(old);
  const s = {
    id, kind: 'pty', meta: meta || {}, alive: true, exitCode: null, startedAt: Date.now(),
    chunks: [], bytes: 0, seq: 0,
  };
  const proc = pty.spawn(resolveExe(file), args || [], {
    name: 'xterm-256color',
    cols: cols || 100,
    rows: rows || 30,
    cwd: cwd && fs.existsSync(cwd) ? cwd : process.env.USERPROFILE || process.env.HOME,
    env: { ...process.env, ...(env || {}), TERM_PROGRAM: 'MAGI_SYS', COLORTERM: 'truecolor' },
  });
  s.proc = proc;
  sessions.set(id, s);
  proc.onData((d) => {
    s.chunks.push(d);
    s.bytes += d.length;
    while (s.bytes > SCROLLBACK_MAX && s.chunks.length > 1) s.bytes -= s.chunks.shift().length;
    s.seq++;
    broadcast({ t: 'ev', ev: 'pty:data', id, seq: s.seq, data: d });
  });
  proc.onExit(({ exitCode }) => {
    if (sessions.get(id) !== s) return; // replaced by a restart
    s.alive = false;
    s.exitCode = exitCode;
    s.seq++;
    broadcast({ t: 'ev', ev: 'pty:exit', id, seq: s.seq, code: exitCode });
  });
  log('pty start', id, file, 'pid', proc.pid);
  return { pid: proc.pid };
}

// ---------- omp agents (ACP over stdio) ----------
function record(s, d, l) {
  s.log.push({ d, l });
  s.logBytes += l.length;
  s.seq++;
  if (s.logBytes > AGENT_LOG_MAX) compactLog(s);
}

// Drop the oldest streamed chunks (keep requests, responses and state updates) until under 75%.
function compactLog(s) {
  const target = AGENT_LOG_MAX * 0.75;
  const bulky = /"sessionUpdate":"(agent_message_chunk|agent_thought_chunk|tool_call_update)"/;
  const kept = [];
  let bytes = s.logBytes;
  let dropped = 0;
  for (const e of s.log) {
    if (bytes > target && e.d === 'i' && bulky.test(e.l)) { bytes -= e.l.length; dropped++; continue; }
    kept.push(e);
  }
  s.log = kept;
  s.logBytes = bytes;
  s.trimmed = (s.trimmed || 0) + dropped;
}

function startAgent({ id, file, args, cwd, meta }) {
  const old = sessions.get(id);
  if (old && old.alive) killSession(old);
  const s = {
    id, kind: 'acp', meta: meta || {}, alive: true, exitCode: null, startedAt: Date.now(),
    log: [], logBytes: 0, seq: 0,
  };
  const proc = spawn(resolveExe(file || 'omp'), ['acp', ...(args || [])], {
    cwd: cwd && fs.existsSync(cwd) ? cwd : process.env.USERPROFILE || process.env.HOME,
    env: { ...process.env },
    windowsHide: true,
  });
  s.proc = proc;
  sessions.set(id, s);
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', lineReaderRaw((line) => {
    record(s, 'i', line);
    broadcast({ t: 'ev', ev: 'acp:msg', id, seq: s.seq, line });
  }));
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (text) => {
    record(s, 'e', text);
    broadcast({ t: 'ev', ev: 'acp:stderr', id, seq: s.seq, text });
  });
  const onExit = (code) => {
    if (sessions.get(id) !== s || !s.alive) return;
    s.alive = false;
    s.exitCode = code;
    record(s, 'x', String(code));
    broadcast({ t: 'ev', ev: 'acp:exit', id, seq: s.seq, code });
  };
  proc.on('error', (err) => onExit(String(err.message || err)));
  proc.on('exit', (code) => onExit(code));
  log('acp start', id, 'pid', proc.pid);
  return { pid: proc.pid };
}

function lineReaderRaw(onLine) {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  };
}

function sendToAgent(id, line) {
  const s = sessions.get(id);
  if (!s || s.kind !== 'acp' || !s.alive || !s.proc.stdin.writable) return;
  record(s, 'o', line);
  s.proc.stdin.write(line + '\n');
}

// ---------- requests ----------
const OPS = {
  state: () => ({ layout, sessions: [...sessions.values()].map(summary), pid: process.pid, protocol: PROTOCOL }),
  'layout.set': ({ layout: l }) => { layout = l; return true; },
  'pty.create': (a) => createPty(a),
  'acp.start': (a) => startAgent(a),
  'session.attach': ({ id }) => {
    const s = sessions.get(id);
    if (!s) return null;
    const base = { ...summary(s), seq: s.seq };
    if (s.kind === 'pty') return { ...base, scrollback: s.chunks.join('') };
    return { ...base, log: s.log, trimmed: s.trimmed || 0 };
  },
  'session.kill': ({ id }) => {
    const s = sessions.get(id);
    if (s) { if (s.alive) killSession(s); sessions.delete(id); log('session closed', id); }
    return true;
  },
  'daemon.stop': () => { setTimeout(shutdown, 50); return true; },
};

const CASTS = {
  'pty.write': ({ id, data }) => { const s = sessions.get(id); if (s && s.kind === 'pty' && s.alive) s.proc.write(data); },
  'pty.resize': ({ id, cols, rows }) => {
    const s = sessions.get(id);
    if (s && s.kind === 'pty' && s.alive && cols > 0 && rows > 0) { try { s.proc.resize(cols, rows); } catch {} }
  },
  'acp.send': ({ id, line }) => sendToAgent(id, line),
  // Things the window shows in an agent transcript that omp never sees (e.g. !command output),
  // kept so a reattaching window can show them too.
  'acp.note': ({ id, note }) => {
    const s = sessions.get(id);
    if (s && s.kind === 'acp' && typeof note === 'string') record(s, 'n', note);
  },
};

// ---------- server ----------
const server = net.createServer((sock) => {
  sock.setEncoding('utf8');
  let authed = false;
  const reply = (id, ok, payload) => {
    if (sock.destroyed) return;
    sock.write(JSON.stringify(ok ? { t: 'res', id, ok, result: payload } : { t: 'res', id, ok, error: payload }) + '\n');
  };
  sock.on('data', lineReader((msg) => {
    lastActivity = Date.now();
    if (!authed) {
      if (msg.t === 'req' && msg.op === 'hello' && msg.args && msg.args.token === TOKEN) {
        authed = true;
        clients.add(sock);
        reply(msg.id, true, { protocol: PROTOCOL, pid: process.pid, sessions: sessions.size });
      } else {
        reply(msg.id, false, 'unauthorized');
        sock.destroy();
      }
      return;
    }
    try {
      if (msg.t === 'cast') { const f = CASTS[msg.op]; if (f) f(msg.args || {}); return; }
      if (msg.t === 'req') {
        const f = OPS[msg.op];
        if (!f) return reply(msg.id, false, `unknown op ${msg.op}`);
        reply(msg.id, true, f(msg.args || {}));
      }
    } catch (err) {
      log('op failed', msg.op, err && err.stack || err);
      if (msg.t === 'req') reply(msg.id, false, String(err && err.message || err));
    }
  }));
  const drop = () => { clients.delete(sock); lastActivity = Date.now(); };
  sock.on('close', drop);
  sock.on('error', drop);
});

function shutdown() {
  log('shutting down');
  for (const s of sessions.values()) if (s.alive) killSession(s);
  try { fs.unlinkSync(infoFile(DATA_DIR)); } catch {}
  server.close();
  setTimeout(() => process.exit(0), 200);
}

server.on('error', (err) => {
  // Another daemon already owns the pipe: let that one serve.
  log('listen failed', err.code || err.message);
  process.exit(err.code === 'EADDRINUSE' ? 0 : 1);
});

if (process.platform !== 'win32') { try { fs.unlinkSync(PIPE); } catch {} }
server.listen(PIPE, () => {
  const info = { pid: process.pid, pipe: PIPE, token: TOKEN, protocol: PROTOCOL, startedAt: Date.now() };
  fs.writeFileSync(infoFile(DATA_DIR), JSON.stringify(info), { mode: 0o600 });
  log('listening on', PIPE, 'pid', process.pid);
});

// Exit when no window has been attached for a while and nothing is still running.
setInterval(() => {
  const running = [...sessions.values()].some((s) => s.alive);
  if (!clients.size && !running && Date.now() - lastActivity > IDLE_EXIT_MS) shutdown();
}, 60 * 1000).unref();

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
