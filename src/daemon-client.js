// The app's connection to the daemon: finds it, starts it if it isn't running, and relays messages.
const net = require('net');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { PROTOCOL, pipePath, infoFile, lineReader } = require('./daemon-common');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

class DaemonClient extends EventEmitter {
  constructor(dataDir) {
    super();
    this.dataDir = dataDir;
    this.sock = null;
    this.nextId = 1;
    this.pending = new Map();
    this.connecting = null;
    this.info = null;
  }

  // Connect to a running daemon, starting one if needed. Safe to call repeatedly.
  ensure() {
    if (this.sock && !this.sock.destroyed) return Promise.resolve();
    if (!this.connecting) {
      this.connecting = this._connectOrSpawn().finally(() => { this.connecting = null; });
    }
    return this.connecting;
  }

  async _connectOrSpawn() {
    try { return await this._connect(); } catch {}
    this._spawn();
    let lastErr;
    for (let i = 0; i < 50; i++) {
      await wait(100);
      try { return await this._connect(); } catch (err) { lastErr = err; }
    }
    throw new Error(`could not reach the MAGI_SYS daemon: ${lastErr && lastErr.message}`);
  }

  _spawn() {
    const script = path.join(__dirname, 'daemon.js');
    const child = spawn(process.execPath, [script], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      cwd: this.dataDir,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', MAGI_DATA_DIR: this.dataDir },
    });
    child.unref();
    this.spawned = true;
  }

  _connect() {
    return new Promise((resolve, reject) => {
      let info;
      try { info = JSON.parse(fs.readFileSync(infoFile(this.dataDir), 'utf8')); }
      catch (err) { return reject(new Error('daemon not running')); }
      const sock = net.connect(info.pipe || pipePath(this.dataDir));
      sock.setEncoding('utf8');
      const fail = (err) => { sock.destroy(); reject(err); };
      sock.once('error', fail);
      sock.once('connect', () => {
        sock.off('error', fail);
        this.sock = sock;
        sock.on('data', lineReader((m) => this._onMessage(m)));
        sock.on('error', () => {});
        sock.on('close', () => {
          if (this.sock !== sock) return;
          this.sock = null;
          for (const p of this.pending.values()) p.reject(new Error('daemon connection closed'));
          this.pending.clear();
          this.emit('lost');
        });
        this._request('hello', { token: info.token }).then((r) => {
          this.info = { ...r, pipe: info.pipe };
          if (r.protocol !== PROTOCOL) this.emit('mismatch', r.protocol);
          resolve();
        }, fail);
      });
    });
  }

  _onMessage(m) {
    if (m.t === 'res') {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      m.ok ? p.resolve(m.result) : p.reject(new Error(m.error));
    } else if (m.t === 'ev') {
      this.emit('event', m);
    }
  }

  _request(op, args) {
    const id = this.nextId++;
    this.sock.write(JSON.stringify({ t: 'req', id, op, args }) + '\n');
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  async request(op, args) {
    await this.ensure();
    return this._request(op, args);
  }

  cast(op, args) {
    if (this.sock && !this.sock.destroyed) this.sock.write(JSON.stringify({ t: 'cast', op, args }) + '\n');
  }

  close() { if (this.sock) { const s = this.sock; this.sock = null; s.end(); } }
}

module.exports = { DaemonClient };
