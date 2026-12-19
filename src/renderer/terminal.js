// TerminalBlock — an xterm.js view onto a PTY in the main process.
(function () {
  const blocks = new Map();
  window.magi.pty.onData((id, data) => { const b = blocks.get(id); if (b) b.term.write(data); });
  window.magi.pty.onExit((id, code) => { const b = blocks.get(id); if (b) b._exited(code); });

  const THEME = {
    background: '#0f0f0f',
    foreground: '#dcdcdc',
    cursor: '#ffffff',
    cursorAccent: '#0f0f0f',
    selectionBackground: '#ffffff40',
    black: '#1a1a1a', brightBlack: '#5c5c5c',
    red: '#e07a7a', brightRed: '#f09a9a',
    green: '#93c99b', brightGreen: '#b3e0b9',
    yellow: '#d8c58a', brightYellow: '#eadba8',
    blue: '#8fa8d6', brightBlue: '#b0c4ea',
    magenta: '#c29ad6', brightMagenta: '#d8b9e8',
    cyan: '#88c4c4', brightCyan: '#a8dcdc',
    white: '#d0d0d0', brightWhite: '#ffffff',
  };

  let seq = 0;

  class TerminalBlock {
    constructor(host, opts) {
      this.id = `pty-${Date.now().toString(36)}-${seq++}`;
      this.opts = opts; // { file, args, cwd, fontSize, onTitle, onState }
      this.host = host;
      this.el = document.createElement('div');
      this.el.className = 'term-host';
      host.appendChild(this.el);

      this.term = new window.Terminal({
        fontFamily: '"Cascadia Mono", "Cascadia Code", Consolas, monospace',
        fontSize: opts.fontSize || 13,
        lineHeight: 1.15,
        cursorBlink: true,
        cursorStyle: 'bar',
        allowProposedApi: true,
        scrollback: 10000,
        theme: THEME,
        windowsPty: window.magi.platform === 'win32' ? { backend: 'conpty' } : undefined,
      });
      this.fit = new window.FitAddon.FitAddon();
      this.term.loadAddon(this.fit);
      this.term.loadAddon(new window.WebLinksAddon.WebLinksAddon((e, uri) => window.open(uri)));
      this.term.open(this.el);

      // Windows-terminal-style clipboard: Ctrl+C copies when there is a selection, Ctrl+V pastes.
      this.term.attachCustomKeyEventHandler((e) => {
        if (e.type !== 'keydown') return true;
        if (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'c' && this.term.hasSelection()) {
          navigator.clipboard.writeText(this.term.getSelection());
          this.term.clearSelection();
          return false;
        }
        if (e.ctrlKey && e.key.toLowerCase() === 'v') return false; // browser paste event handles it
        if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'c') {
          if (this.term.hasSelection()) navigator.clipboard.writeText(this.term.getSelection());
          return false;
        }
        return true;
      });
      this.el.addEventListener('contextmenu', async (e) => {
        e.preventDefault();
        if (this.term.hasSelection()) {
          await navigator.clipboard.writeText(this.term.getSelection());
          this.term.clearSelection();
        } else {
          const text = await navigator.clipboard.readText().catch(() => '');
          if (text) this.term.paste(text);
        }
      });

      this.term.onData((d) => {
        if (this.dead) { if (d === '\r') this.restart(); return; }
        window.magi.pty.write(this.id, d);
      });
      this.term.onResize(({ cols, rows }) => window.magi.pty.resize(this.id, cols, rows));
      this.term.onTitleChange((t) => opts.onTitle && opts.onTitle(t));

      this.ro = new ResizeObserver(() => this.layout());
      this.ro.observe(this.el);
      blocks.set(this.id, this);
      requestAnimationFrame(() => { this.layout(); this.spawn(); });
    }

    async spawn() {
      this.dead = false;
      this.opts.onState && this.opts.onState('live');
      const r = await window.magi.pty.create({
        id: this.id,
        file: this.opts.file,
        args: this.opts.args,
        cwd: this.opts.cwd,
        cols: this.term.cols,
        rows: this.term.rows,
      });
      if (!r.ok) {
        this.term.write(`\r\n\x1b[31mcould not start ${this.opts.file}: ${r.error}\x1b[0m\r\n`);
        this._exited(-1);
      }
    }

    restart() {
      this.term.reset();
      this.spawn();
    }

    _exited(code) {
      this.dead = true;
      this.opts.onState && this.opts.onState('dead');
      this.term.write(`\r\n\x1b[90m── process exited (${code}) · press Enter to restart ──\x1b[0m\r\n`);
    }

    layout() {
      if (!this.el.offsetWidth || !this.el.offsetHeight) return;
      try { this.fit.fit(); } catch {}
    }

    setFontSize(px) { this.term.options.fontSize = px; this.layout(); }

    focus() { this.term.focus(); }

    dispose() {
      this.ro.disconnect();
      window.magi.pty.kill(this.id);
      blocks.delete(this.id);
      this.term.dispose();
      this.el.remove();
    }
  }

  window.TerminalBlock = TerminalBlock;
  window.__magiTerminals = blocks; // for debugging from devtools
})();
