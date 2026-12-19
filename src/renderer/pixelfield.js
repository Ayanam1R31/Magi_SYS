// PixelField — animated, dithered pixel gradient in greys and white.
// Renders at low resolution into a canvas that CSS scales up with `image-rendering: pixelated`.
//
// modes:
//   'limb' — the curved edge of a planet: a glowing rim, a dithered body, a scatter of stars.
//   'fade' — a soft dithered gradient rising from the bottom edge (for strips and footers).
//   'band' — a horizontal gradient that brightens toward the left (for the title bar).

(function () {
  const PALETTE = [
    [9, 9, 9], [24, 24, 24], [44, 44, 44], [78, 78, 78],
    [122, 122, 122], [176, 176, 176], [224, 224, 224], [255, 255, 255],
  ];
  const LEVELS = PALETTE.length - 1;
  // Packed little-endian RGBA (ABGR in a Uint32).
  const PACKED = PALETTE.map(([r, g, b]) => (255 << 24) | (b << 16) | (g << 8) | r);

  function hash(x, y, z) {
    let h = (x * 374761393 + y * 668265263 + z * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  function smooth(t) { return t * t * (3 - 2 * t); }

  function noise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = smooth(x - xi), yf = smooth(y - yi);
    const a = hash(xi, yi, 7), b = hash(xi + 1, yi, 7);
    const c = hash(xi, yi + 1, 7), d = hash(xi + 1, yi + 1, 7);
    return a + (b - a) * xf + (c - a) * yf + (a - b - c + d) * xf * yf;
  }

  class PixelField {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false });
      this.cell = opts.cell || 3;
      this.mode = opts.mode || 'limb';
      this.fps = opts.fps || 24;
      this.intensity = opts.intensity ?? 1;
      this.motion = opts.motion || 'full';
      this.t0 = performance.now();
      this.last = 0;
      this.visible = true;
      this.running = false;
      this._frame = this._frame.bind(this);

      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(canvas);
      this.io = new IntersectionObserver((es) => {
        this.visible = es.some((e) => e.isIntersecting);
        if (this.visible) this.start();
      });
      this.io.observe(canvas);
      this.resize();
      this.start();
    }

    setMotion(m) { this.motion = m; this.draw(); this.start(); }

    resize() {
      const r = this.canvas.getBoundingClientRect();
      const w = Math.max(1, Math.ceil(r.width / this.cell));
      const h = Math.max(1, Math.ceil(r.height / this.cell));
      if (w === this.w && h === this.h) return;
      this.w = w; this.h = h;
      this.canvas.width = w; this.canvas.height = h;
      this.img = this.ctx.createImageData(w, h);
      this.buf = new Uint32Array(this.img.data.buffer);
      this.draw();
    }

    start() {
      if (this.running || this.motion === 'none') return;
      this.running = true;
      requestAnimationFrame(this._frame);
    }

    destroy() { this.running = false; this.ro.disconnect(); this.io.disconnect(); }

    _frame(now) {
      if (!this.running) return;
      if (!this.visible || document.hidden || this.motion === 'none') { this.running = false; return; }
      const fps = this.motion === 'reduced' ? 4 : this.fps;
      if (now - this.last >= 1000 / fps) { this.last = now; this.draw(now); }
      requestAnimationFrame(this._frame);
    }

    draw(now = performance.now()) {
      if (!this.buf) return;
      const t = this.motion === 'none' ? 12 : (now - this.t0) / 1000;
      if (this.mode === 'limb') this._limb(t);
      else if (this.mode === 'band') this._band(t);
      else this._fade(t);
      this.ctx.putImageData(this.img, 0, 0);
    }

    _put(i, v) {
      const lvl = v <= 0 ? 0 : v >= 1 ? LEVELS : Math.floor(v * (LEVELS + 0.999));
      this.buf[i] = PACKED[lvl];
    }

    // The planet limb: a big circle whose centre sits off the lower-left corner.
    _limb(t) {
      const { w: W, h: H, buf } = this;
      const k = this.intensity;
      const drift = Math.sin(t * 0.07) * 0.02;
      const cx = -0.55 * W + drift * W;
      const cy = 1.75 * H + 0.35 * W;
      const R = Math.hypot(0.62 * W - cx, 0.42 * H - cy);
      const rimW = Math.max(3, H * 0.05);
      const haloW = Math.max(6, H * 0.16);
      const bodyW = H * 0.9;
      const slotRate = 3.2; // how often an individual pixel re-rolls its dither
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const dx = x - cx, dy = y - cy;
          const dist = Math.sqrt(dx * dx + dy * dy);
          const d = R - dist; // >0 inside the planet
          const phase = hash(x, y, 1);
          const slot = Math.floor(t * slotRate + phase * 16);
          const r = hash(x, y, slot);
          if (d > 0) {
            const ang = Math.atan2(dy, dx);
            const sweep = 0.72 + 0.28 * Math.sin(ang * 9 - t * 0.45);
            const rim = Math.exp(-d / rimW) * sweep;
            const n = noise(x * 0.045 + t * 0.06, y * 0.045 - t * 0.03);
            const body = (0.06 + 0.22 * n * n) * Math.exp(-d / bodyW);
            const v = Math.max(rim * 1.02, body + rim * 0.5);
            this._put(i, (v + (r - 0.5) * (0.18 + v * 0.9)) * k);
          } else {
            const e = -d;
            const density = 0.42 * Math.exp(-e / haloW) + 0.02 * Math.exp(-e / (H * 0.8)) + 0.003;
            const starSlot = Math.floor(t * 1.1 + phase * 9);
            if (hash(x, y, starSlot + 99) < density * 0.3) {
              const b = 0.55 + 0.45 * hash(x, y, starSlot + 3);
              this._put(i, b * k);
            } else {
              const glow = Math.exp(-e / (rimW * 0.9)) * 0.35;
              this._put(i, glow + (r - 0.5) * 0.18 * glow);
            }
          }
        }
      }
      void buf;
    }

    // Dithered gradient rising from the bottom edge.
    _fade(t) {
      const { w: W, h: H } = this;
      const k = this.intensity;
      for (let y = 0; y < H; y++) {
        const base = Math.pow(y / Math.max(1, H - 1), 2.2) * 0.75;
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const phase = hash(x, y, 1);
          const r = hash(x, y, Math.floor(t * 3 + phase * 16));
          const n = noise(x * 0.06 - t * 0.12, y * 0.12 + t * 0.05);
          const v = base * (0.55 + 0.75 * n);
          this._put(i, (v + (r - 0.5) * 0.55 * Math.min(1, base * 3)) * k);
        }
      }
    }

    // Horizontal band, brighter on the left, with a slow travelling wave.
    _band(t) {
      const { w: W, h: H } = this;
      const k = this.intensity;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          const u = x / Math.max(1, W - 1);
          const wave = 0.5 + 0.5 * Math.sin(u * 7 - t * 0.6 + y * 0.15);
          const base = Math.pow(1 - u, 3) * 0.5 + wave * 0.08 * (1 - u);
          const r = hash(x, y, Math.floor(t * 3 + hash(x, y, 1) * 16));
          this._put(i, (base + (r - 0.5) * 0.5 * Math.min(1, base * 4)) * k);
        }
      }
    }
  }

  window.PixelField = PixelField;
})();
