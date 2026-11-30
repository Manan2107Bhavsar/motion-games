// Orchard Slash effects: pooled particles (juice, sparks, smoke), juice stains on the background,
// glowing swipe trails, floating score text, screen shake, screen flash and synthesized sounds.
// Everything is preallocated and reused so a busy frame does not create garbage, there is no
// shadowBlur (glow is faked with wide low-alpha passes), and every draw call leaves the canvas
// context state as it found it. Coordinates are CSS pixels; the caller owns the DPR transform.

import { sfx, audioCtx } from '../../core/sfx.js';

const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];

// ---------------------------------------------------------------------------------------------
// Particles
// ---------------------------------------------------------------------------------------------

const JUICE = 0, SPARK = 1, SMOKE = 2;
const SPARK_COLORS = ['#ffffff', '#fff6b0', '#ffe066', '#ffb52b', '#ff7a1a'];
const SMOKE_COLORS = ['#2b2b30', '#38383e', '#46464d'];
const MAX_SPLATS = 30;
const SPLAT_LIFE = 2.5;
const SPLAT_HOLD = 0.8;     // stain stays fully visible this long, then fades over the rest
const SPLAT_BODY = 6;       // overlapping circles forming the blob
const SPLAT_DROPS = 4;      // small satellite droplets around it
const SPLAT_N = SPLAT_BODY + SPLAT_DROPS;

export class Particles {
  constructor(max = 1200) {
    const n = this.max = Math.max(1, max | 0);
    // Struct-of-arrays pool: live particles are packed in [0, count); a dead one is swapped
    // with the last live one, so spawning and killing never allocate.
    this.kind = new Uint8Array(n);
    this.x = new Float32Array(n);
    this.y = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vy = new Float32Array(n);
    this.life = new Float32Array(n);
    this.maxLife = new Float32Array(n);
    this.size = new Float32Array(n);
    this.grow = new Float32Array(n);   // size multiplier reached at end of life (smoke expands)
    this.drag = new Float32Array(n);   // velocity damping per second
    this.grav = new Float32Array(n);   // gravity multiplier (smoke is slightly negative = rises)
    this.color = new Array(n).fill('#ffffff');
    this.count = 0;
    this._ring = 0;                    // recycle cursor used only when the pool is full

    // Splats live in a fixed ring; they share one lifetime so the oldest always expires first.
    this.splats = [];
    for (let i = 0; i < MAX_SPLATS; i++) {
      this.splats.push({ x: 0, y: 0, r: 0, color: '#ffffff', age: 0, blobs: new Float32Array(SPLAT_N * 3) });
    }
    this._splatHead = 0;
    this.splatCount = 0;
  }

  _spawn(kind, x, y, vx, vy, life, size, color, drag, grav, grow) {
    let i;
    if (this.count < this.max) i = this.count++;
    else { i = this._ring; this._ring = (this._ring + 1) % this.max; } // full: overwrite round-robin
    this.kind[i] = kind;
    this.x[i] = x; this.y[i] = y;
    this.vx[i] = vx; this.vy[i] = vy;
    this.life[i] = life; this.maxLife[i] = life;
    this.size[i] = size; this.color[i] = color;
    this.drag[i] = drag; this.grav[i] = grav; this.grow[i] = grow;
  }

  _kill(i) {
    const j = --this.count;
    if (i === j) return;
    this.kind[i] = this.kind[j];
    this.x[i] = this.x[j]; this.y[i] = this.y[j];
    this.vx[i] = this.vx[j]; this.vy[i] = this.vy[j];
    this.life[i] = this.life[j]; this.maxLife[i] = this.maxLife[j];
    this.size[i] = this.size[j]; this.color[i] = this.color[j];
    this.drag[i] = this.drag[j]; this.grav[i] = this.grav[j]; this.grow[i] = this.grow[j];
  }

  juice(x, y, color, { count = 24, speed = 600, dirX = 0, dirY = 0 } = {}) {
    const dl = Math.hypot(dirX, dirY);
    const dx = dl > 1e-3 ? dirX / dl : 0, dy = dl > 1e-3 ? dirY / dl : 0;
    count = clamp(count | 0, 0, this.max);
    for (let k = 0; k < count; k++) {
      const a = Math.random() * TAU;
      const big = Math.random() < 0.2;             // a few fat, slower blobs among fine spray
      const sp = speed * (big ? rand(0.15, 0.45) : rand(0.3, 1));
      const push = speed * rand(0.2, 0.75);        // bias along the swipe
      const vx = Math.cos(a) * sp + dx * push;
      const vy = Math.sin(a) * sp + dy * push - speed * 0.18; // slight upward pop
      const size = big ? rand(6, 10) : rand(2.5, 6);
      this._spawn(JUICE, x + rand(-6, 6), y + rand(-6, 6), vx, vy, rand(0.4, 0.9), size, color, 1.2, 1, 1);
    }
  }

  sparks(x, y, { count = 40 } = {}) {
    count = clamp(count | 0, 0, this.max);
    for (let k = 0; k < count; k++) {
      const a = Math.random() * TAU;
      const sp = rand(350, 1400);
      this._spawn(SPARK, x, y, Math.cos(a) * sp, Math.sin(a) * sp, rand(0.18, 0.5),
        rand(1.5, 4), pick(SPARK_COLORS), 2.8, 0.35, 1);
    }
  }

  smoke(x, y, { count = 12 } = {}) {
    count = clamp(count | 0, 0, this.max);
    for (let k = 0; k < count; k++) {
      const a = Math.random() * TAU;
      const sp = rand(30, 160);
      this._spawn(SMOKE, x + rand(-14, 14), y + rand(-14, 14), Math.cos(a) * sp, Math.sin(a) * sp - rand(30, 110),
        rand(0.8, 1.2), rand(16, 32), pick(SMOKE_COLORS), 1.6, -0.03, rand(2.2, 3));
    }
  }

  splat(x, y, color, r) {
    const s = this.splats[this._splatHead];
    this._splatHead = (this._splatHead + 1) % MAX_SPLATS;
    if (this.splatCount < MAX_SPLATS) this.splatCount++; // otherwise the oldest was just overwritten
    r = Math.max(2, +r || 20);
    s.x = x; s.y = y; s.r = r; s.color = color; s.age = 0;
    const b = s.blobs;
    for (let k = 0; k < SPLAT_BODY; k++) {
      const a = Math.random() * TAU, d = k === 0 ? 0 : rand(0.15, 0.5) * r;
      b[k * 3] = Math.cos(a) * d;
      b[k * 3 + 1] = Math.sin(a) * d;
      b[k * 3 + 2] = (k === 0 ? rand(0.6, 0.75) : rand(0.3, 0.55)) * r;
    }
    for (let k = SPLAT_BODY; k < SPLAT_N; k++) {
      const a = Math.random() * TAU, d = rand(0.95, 1.5) * r;
      b[k * 3] = Math.cos(a) * d;
      b[k * 3 + 1] = Math.sin(a) * d;
      b[k * 3 + 2] = rand(0.06, 0.15) * r;
    }
  }

  update(dt, screenH = 720) {
    dt = clamp(+dt || 0, 0, 0.05);          // avoid explosions after a tab switch / hitch
    const G = 1.8 * (screenH > 0 ? screenH : 720);
    let i = 0;
    while (i < this.count) {
      const life = this.life[i] - dt;
      if (life <= 0) { this._kill(i); continue; } // swapped-in particle is processed next pass
      this.life[i] = life;
      const damp = 1 / (1 + this.drag[i] * dt);    // cheap stand-in for exp(-drag*dt)
      this.vx[i] *= damp;
      this.vy[i] = this.vy[i] * damp + G * this.grav[i] * dt;
      this.x[i] += this.vx[i] * dt;
      this.y[i] += this.vy[i] * dt;
      i++;
    }
    for (let k = 0; k < MAX_SPLATS; k++) this.splats[k].age += dt; // ring order != index order
    // Oldest splat sits splatCount slots behind the head; equal lifetimes mean it dies first.
    while (this.splatCount > 0) {
      const oldest = this.splats[(this._splatHead - this.splatCount + MAX_SPLATS) % MAX_SPLATS];
      if (oldest.age < SPLAT_LIFE) break;
      this.splatCount--;
    }
  }

  drawSplats(g) {
    if (!this.splatCount) return;
    g.save();
    // 'screen' blending keeps the juice bright and saturated on the dark night background
    // (plain alpha over dark purple turned light juice colours a muddy brown).
    g.globalCompositeOperation = 'screen';
    for (let k = 0; k < this.splatCount; k++) {
      const s = this.splats[(this._splatHead - this.splatCount + k + MAX_SPLATS) % MAX_SPLATS];
      const fade = s.age < SPLAT_HOLD ? 1 : 1 - (s.age - SPLAT_HOLD) / (SPLAT_LIFE - SPLAT_HOLD);
      if (fade <= 0) continue;
      const grow = s.age < 0.08 ? 0.6 + 5 * s.age : 1; // quick splash-out
      g.globalAlpha = 0.75 * fade;
      g.fillStyle = s.color;
      // One path for all circles: the union is filled once, so overlaps don't darken.
      g.beginPath();
      const b = s.blobs;
      for (let j = 0; j < SPLAT_N; j++) {
        const cx = s.x + b[j * 3] * grow, cy = s.y + b[j * 3 + 1] * grow, rr = b[j * 3 + 2] * grow;
        g.moveTo(cx + rr, cy);
        g.arc(cx, cy, rr, 0, TAU);
      }
      g.fill();
    }
    g.restore();
  }

  draw(g) {
    if (!this.count) return;
    const n = this.count;
    g.save();
    g.lineCap = 'round';

    // Smoke first so juice and sparks sit on top of it. Two concentric discs fake a soft edge.
    for (let i = 0; i < n; i++) {
      if (this.kind[i] !== SMOKE) continue;
      const t = 1 - this.life[i] / this.maxLife[i];
      const r = this.size[i] * (1 + (this.grow[i] - 1) * Math.sqrt(t));
      const a = 0.42 * (1 - t) * Math.min(1, t * 8 + 0.3);
      g.fillStyle = this.color[i];
      g.globalAlpha = a * 0.55;
      g.beginPath(); g.arc(this.x[i], this.y[i], r, 0, TAU); g.fill();
      g.globalAlpha = a * 0.6;
      g.beginPath(); g.arc(this.x[i], this.y[i], r * 0.62, 0, TAU); g.fill();
    }

    // Juice: short streaks along the velocity read as elongated drops.
    let lastColor = null;
    for (let i = 0; i < n; i++) {
      if (this.kind[i] !== JUICE) continue;
      const f = this.life[i] / this.maxLife[i];
      const vx = this.vx[i], vy = this.vy[i];
      const sp = Math.hypot(vx, vy);
      const len = Math.min(sp * 0.018, this.size[i] * 3);
      const k = sp > 1 ? Math.max(len, 0.5) / sp : 0;
      if (this.color[i] !== lastColor) { lastColor = this.color[i]; g.strokeStyle = lastColor; }
      g.globalAlpha = Math.min(1, f * 1.6);
      g.lineWidth = this.size[i] * (0.55 + 0.45 * f);
      g.beginPath();
      g.moveTo(this.x[i], this.y[i]);
      g.lineTo(this.x[i] - vx * k, this.y[i] - vy * k + (k ? 0 : 0.5));
      g.stroke();
    }

    // Sparks: additive blend, a wide faint pass for glow then a thin bright core.
    g.globalCompositeOperation = 'lighter';
    for (let pass = 0; pass < 2; pass++) {
      lastColor = null;
      for (let i = 0; i < n; i++) {
        if (this.kind[i] !== SPARK) continue;
        const f = this.life[i] / this.maxLife[i];
        const vx = this.vx[i], vy = this.vy[i];
        const k = 0.035;
        if (this.color[i] !== lastColor) { lastColor = this.color[i]; g.strokeStyle = lastColor; }
        g.globalAlpha = pass === 0 ? 0.22 * f : Math.min(1, f * 1.5);
        g.lineWidth = this.size[i] * (pass === 0 ? 3.2 : 1);
        g.beginPath();
        g.moveTo(this.x[i], this.y[i]);
        g.lineTo(this.x[i] - vx * k, this.y[i] - vy * k + 0.01);
        g.stroke();
      }
    }
    g.restore();
  }

  clear() {
    this.count = 0;
    this._ring = 0;
    this.splatCount = 0;
  }
}

// ---------------------------------------------------------------------------------------------
// Trails
// ---------------------------------------------------------------------------------------------

const TRAIL_CAP = 48;          // raw points kept per hand (ring buffer)
const SUB = 4;                 // Catmull-Rom samples per segment for a smooth ribbon
const SCR = TRAIL_CAP * SUB + 1;
// Shared scratch buffers (drawing is single-threaded, one trail at a time).
const px = new Float32Array(TRAIL_CAP), py = new Float32Array(TRAIL_CAP), pt = new Float64Array(TRAIL_CAP);
const sx = new Float32Array(SCR), sy = new Float32Array(SCR), st = new Float64Array(SCR);
const sw = new Float32Array(SCR), nx = new Float32Array(SCR), ny = new Float32Array(SCR);

// Colour -> 'rgba(r,g,b,' prefix (or null if unparseable), so gradient stops can fade to alpha 0.
const rgbCache = new Map();
function rgbaPrefix(c) {
  let out = rgbCache.get(c);
  if (out !== undefined) return out;
  out = null;
  const s = String(c).trim().toLowerCase();
  let m;
  if (s[0] === '#') {
    const h = s.slice(1);
    if (/^[0-9a-f]{3,4}$/.test(h)) {
      out = `rgba(${parseInt(h[0] + h[0], 16)},${parseInt(h[1] + h[1], 16)},${parseInt(h[2] + h[2], 16)},`;
    } else if (/^[0-9a-f]{6}([0-9a-f]{2})?$/.test(h)) {
      out = `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},`;
    }
  } else if ((m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/))) {
    out = `rgba(${Math.round(+m[1])},${Math.round(+m[2])},${Math.round(+m[3])},`;
  } else if ((m = s.match(/^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/))) {
    const hh = (+m[1] % 360) / 360, ss = +m[2] / 100, ll = +m[3] / 100;
    const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss, p = 2 * ll - q;
    const ch = (t) => {
      t = (t + 1) % 1;
      const v = t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
      return Math.round(v * 255);
    };
    out = `rgba(${ch(hh + 1 / 3)},${ch(hh)},${ch(hh - 1 / 3)},`;
  } else if (s === 'white') {
    out = 'rgba(255,255,255,';
  }
  if (rgbCache.size > 64) rgbCache.clear();
  rgbCache.set(c, out);
  return out;
}

// Fill style that fades from transparent at the tail to `a` at the head.
function fadeStyle(g, color, a, x0, y0, x1, y1) {
  const pre = rgbaPrefix(color);
  // Zero-length gradients paint nothing, so fall back to a flat colour for tiny trails.
  if (!pre || Math.abs(x1 - x0) + Math.abs(y1 - y0) < 1) {
    g.globalAlpha = a;
    return color;
  }
  g.globalAlpha = 1;
  const grad = g.createLinearGradient(x0, y0, x1, y1);
  grad.addColorStop(0, pre + '0)');
  grad.addColorStop(0.4, pre + (a * 0.55).toFixed(3) + ')');
  grad.addColorStop(1, pre + a.toFixed(3) + ')');
  return grad;
}

// Ribbon outline: left edge tail->head, round cap around the head, right edge back to the tail.
function ribbonPath(g, m, scale, headAngle) {
  g.beginPath();
  g.moveTo(sx[0] + nx[0] * sw[0] * scale, sy[0] + ny[0] * sw[0] * scale);
  for (let k = 1; k < m; k++) g.lineTo(sx[k] + nx[k] * sw[k] * scale, sy[k] + ny[k] * sw[k] * scale);
  g.arc(sx[m - 1], sy[m - 1], Math.max(0.01, sw[m - 1] * scale), headAngle + Math.PI / 2, headAngle - Math.PI / 2, true);
  for (let k = m - 1; k >= 0; k--) g.lineTo(sx[k] - nx[k] * sw[k] * scale, sy[k] - ny[k] * sw[k] * scale);
  g.closePath();
}

export class Trails {
  constructor({ lifeMs = 180, width = 22 } = {}) {
    this.lifeMs = lifeMs;
    this.width = width;
    this.trails = new Map(); // id -> ring buffer of points
  }

  add(id, x, y, now = performance.now()) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    let t = this.trails.get(id);
    if (!t) {
      t = { xs: new Float32Array(TRAIL_CAP), ys: new Float32Array(TRAIL_CAP), ts: new Float64Array(TRAIL_CAP), head: 0, len: 0 };
      this.trails.set(id, t);
    }
    if (t.len > 0) {
      // Ignore jitter: a hand holding still should let its trail fade away, not keep a dot alive.
      const last = (t.head - 1 + TRAIL_CAP) % TRAIL_CAP;
      if (Math.abs(x - t.xs[last]) + Math.abs(y - t.ys[last]) < 1.5) return;
    }
    t.xs[t.head] = x; t.ys[t.head] = y; t.ts[t.head] = now;
    t.head = (t.head + 1) % TRAIL_CAP;
    if (t.len < TRAIL_CAP) t.len++;
  }

  remove(id) { this.trails.delete(id); }

  draw(g, colorFor = () => '#ffffff', now = performance.now()) {
    if (!this.trails.size) return;
    const life = Math.max(1, this.lifeMs);
    const half = this.width / 2;
    g.save();
    for (const [id, t] of this.trails) {
      // Drop expired points from the oldest end.
      while (t.len > 0 && now - t.ts[(t.head - t.len + TRAIL_CAP) % TRAIL_CAP] > life) t.len--;
      const n = t.len;
      if (n < 2) continue;
      for (let j = 0; j < n; j++) {
        const idx = (t.head - n + j + TRAIL_CAP) % TRAIL_CAP;
        px[j] = t.xs[idx]; py[j] = t.ys[idx]; pt[j] = t.ts[idx];
      }

      // Catmull-Rom through the raw points (hand tracking is ~30 Hz, so raw points look jagged).
      let m = 0;
      for (let j = 0; j < n - 1; j++) {
        const j0 = j > 0 ? j - 1 : 0, j3 = j + 2 < n ? j + 2 : n - 1;
        for (let s = 0; s < SUB; s++) {
          const u = s / SUB, u2 = u * u, u3 = u2 * u;
          const b0 = -0.5 * u3 + u2 - 0.5 * u, b1 = 1.5 * u3 - 2.5 * u2 + 1;
          const b2 = -1.5 * u3 + 2 * u2 + 0.5 * u, b3 = 0.5 * u3 - 0.5 * u2;
          sx[m] = b0 * px[j0] + b1 * px[j] + b2 * px[j + 1] + b3 * px[j3];
          sy[m] = b0 * py[j0] + b1 * py[j] + b2 * py[j + 1] + b3 * py[j3];
          st[m] = pt[j] + (pt[j + 1] - pt[j]) * u;
          m++;
        }
      }
      sx[m] = px[n - 1]; sy[m] = py[n - 1]; st[m] = pt[n - 1]; m++;

      // Half-width tapers with both age (fades as it expires) and position (pointed tail).
      for (let k = 0; k < m; k++) {
        const ageF = clamp(1 - (now - st[k]) / life, 0, 1);
        const posF = k / (m - 1);
        sw[k] = half * Math.pow(ageF, 0.6) * Math.pow(posF, 0.7);
      }
      // Normals from neighbouring samples; reuse the previous one where points coincide.
      let lnx = 0, lny = 1;
      for (let k = 0; k < m; k++) {
        const a = k > 0 ? k - 1 : 0, b = k < m - 1 ? k + 1 : m - 1;
        const dx = sx[b] - sx[a], dy = sy[b] - sy[a];
        const d = Math.hypot(dx, dy);
        if (d > 1e-4) { lnx = -dy / d; lny = dx / d; }
        nx[k] = lnx; ny[k] = lny;
      }
      if (sw[m - 1] < 0.3) continue; // whole trail has expired visually
      const headAngle = Math.atan2(-nx[m - 1], ny[m - 1]); // normal rotated back by -90deg
      const color = colorFor(id) || '#ffffff';
      const x0 = sx[0], y0 = sy[0], x1 = sx[m - 1], y1 = sy[m - 1];

      // Pass 1: wide faint coloured glow. Pass 2: coloured body. Pass 3: bright white core.
      ribbonPath(g, m, 2.1, headAngle);
      g.fillStyle = fadeStyle(g, color, 0.22, x0, y0, x1, y1);
      g.fill();
      ribbonPath(g, m, 1.2, headAngle);
      g.fillStyle = fadeStyle(g, color, 0.7, x0, y0, x1, y1);
      g.fill();
      ribbonPath(g, m, 0.5, headAngle);
      g.fillStyle = fadeStyle(g, '#ffffff', 0.95, x0, y0, x1, y1);
      g.fill();
    }
    g.restore();
  }

  clear() { this.trails.clear(); }
}

// ---------------------------------------------------------------------------------------------
// Floating texts
// ---------------------------------------------------------------------------------------------

const FT_MAX = 32;
const FT_FONT = 'system-ui, "Segoe UI", Arial, sans-serif';

export class FloatTexts {
  constructor() {
    this.items = [];
    for (let i = 0; i < FT_MAX; i++) {
      this.items.push({ active: false, x: 0, y: 0, text: '', color: '#fff', size: 36, life: 1, rise: 80, age: 0, font: '' });
    }
    this._next = 0; // ring cursor: if more than FT_MAX are alive, the oldest is replaced
  }

  add(x, y, text, { color = '#ffffff', size = 36, life = 0.9, rise = 80 } = {}) {
    const it = this.items[this._next];
    this._next = (this._next + 1) % FT_MAX;
    it.active = true;
    it.x = x; it.y = y; it.text = String(text);
    it.color = color; it.size = size; it.life = Math.max(0.05, life); it.rise = rise; it.age = 0;
    it.font = `900 ${Math.round(size)}px ${FT_FONT}`; // built once here, not every frame
  }

  update(dt) {
    dt = clamp(+dt || 0, 0, 0.1);
    for (let i = 0; i < FT_MAX; i++) {
      const it = this.items[i];
      if (!it.active) continue;
      it.age += dt;
      if (it.age >= it.life) it.active = false;
    }
  }

  draw(g) {
    g.save();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.strokeStyle = 'rgba(25,12,6,0.9)';
    for (let i = 0; i < FT_MAX; i++) {
      const it = this.items[i];
      if (!it.active) continue;
      const t = it.age / it.life;
      // Pop: overshoot to 1.2x in 0.1 s, settle to 1x by 0.22 s.
      const a = it.age;
      const sc = a < 0.1 ? 0.5 + 7 * a : a < 0.22 ? 1.2 - (a - 0.1) / 0.6 : 1;
      const yy = it.y - it.rise * (1 - (1 - t) * (1 - t));
      g.globalAlpha = t < 0.6 ? 1 : Math.max(0, 1 - (t - 0.6) / 0.4);
      g.font = it.font;
      g.lineWidth = Math.max(3, it.size * 0.18);
      g.fillStyle = it.color;
      g.save();
      g.translate(it.x, yy);
      g.scale(sc, sc);
      g.strokeText(it.text, 0, 0);
      g.fillText(it.text, 0, 0);
      g.restore();
    }
    g.restore();
  }

  clear() {
    for (let i = 0; i < FT_MAX; i++) this.items[i].active = false;
  }
}

// ---------------------------------------------------------------------------------------------
// Screen shake and flash
// ---------------------------------------------------------------------------------------------

export class Shake {
  constructor() {
    this.mag = 0;
    this.t = 0;
    this.dur = 0;
    this._o = { x: 0, y: 0 }; // reused every frame
  }

  kick(px = 12, dur = 0.3) {
    // Extend: keep whichever is stronger/longer of the current shake and the new kick.
    const cur = this.t > 0 && this.dur > 0 ? this.mag * (this.t / this.dur) ** 2 : 0;
    this.mag = Math.max(cur, px);
    this.t = this.dur = Math.max(this.t, dur, 0.001);
  }

  update(dt) {
    this.t = Math.max(0, this.t - (+dt || 0));
    if (this.t <= 0) { this._o.x = 0; this._o.y = 0; return; }
    const amp = this.mag * (this.t / this.dur) ** 2; // quadratic falloff feels punchy
    this._o.x = (Math.random() * 2 - 1) * amp;
    this._o.y = (Math.random() * 2 - 1) * amp;
  }

  // Same object each call (values are refreshed in update()); copy it if you need to keep it.
  offset() { return this._o; }
}

export class Flash {
  constructor() {
    this.color = '#ffffff';
    this.t = 0;
    this.dur = 0;
  }

  trigger(color = '#ffffff', dur = 0.25) {
    this.color = color;
    this.t = this.dur = Math.max(0.01, dur);
  }

  update(dt) { this.t = Math.max(0, this.t - (+dt || 0)); }

  draw(g, w, h) {
    if (this.t <= 0) return;
    g.save();
    g.globalAlpha = 0.7 * (this.t / this.dur) ** 1.5;
    g.fillStyle = this.color;
    // Oversized so a shaken (translated) world still gets fully covered.
    g.fillRect(-60, -60, w + 120, h + 120);
    g.restore();
  }
}

// ---------------------------------------------------------------------------------------------
// Sounds
// ---------------------------------------------------------------------------------------------

// One cached 2 s white-noise buffer per AudioContext; each sound reads a random slice of it.
const noiseBuffers = new WeakMap();
function noiseBuffer(a) {
  let b = noiseBuffers.get(a);
  if (!b) {
    b = a.createBuffer(1, Math.floor(a.sampleRate * 2), a.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noiseBuffers.set(a, b);
  }
  return b;
}

// Filtered noise burst with an exponential envelope and a filter sweep from f0 to f1.
function noise(a, { dur = 0.2, gain = 0.2, type = 'bandpass', f0 = 1000, f1 = f0, q = 1, delay = 0, attack = 0.01 } = {}) {
  const t0 = a.currentTime + delay;
  const buf = noiseBuffer(a);
  const src = a.createBufferSource();
  src.buffer = buf;
  const filt = a.createBiquadFilter();
  filt.type = type;
  filt.Q.value = q;
  filt.frequency.setValueAtTime(f0, t0);
  filt.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t0 + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.linearRampToValueAtTime(Math.min(0.35, gain), t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filt).connect(g).connect(a.destination);
  const offset = Math.random() * Math.max(0, buf.duration - dur - 0.1);
  src.start(t0, offset, dur + 0.05);
}

const tone = (f, d, o) => sfx.tone(f, d, o);

// Throttle: at most 12 plays of one sound per second, and a minimum gap so a single frame
// that slices five fruits doesn't stack five copies into one loud blast.
const throttle = {};
function allow(name, minGapMs = 30) {
  const now = performance.now();
  let r = throttle[name];
  if (!r) r = throttle[name] = { times: new Float64Array(12).fill(-1e9), i: 0, last: -1e9 };
  if (now - r.last < minGapMs) return false;
  if (now - r.times[r.i] < 1000) return false; // the 12th-most-recent play is under 1 s old
  r.times[r.i] = now;
  r.i = (r.i + 1) % 12;
  r.last = now;
  return true;
}

// Run a sound only when audio is available, and never let an audio error reach the game loop.
function play(name, minGapMs, fn) {
  try {
    if (!allow(name, minGapMs)) return;
    const a = audioCtx();
    if (!a) return;
    fn(a);
  } catch { /* audio is optional */ }
}

const ARP = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1568];

export const sounds = {
  // Airy swish + crisp cut; pitch lets successive combo slices rise.
  slice(pitch = 1) {
    play('slice', 30, (a) => {
      const p = clamp(+pitch || 1, 0.5, 2.5);
      noise(a, { dur: 0.15, gain: 0.2, type: 'bandpass', f0: 1100 * p, f1: 4200 * p, q: 1.3, attack: 0.02 });
      tone(1500 * p, 0.05, { type: 'triangle', gain: 0.05, slide: 700 * p });
    });
  },

  // Wet juicy burst: low-passed noise falling in pitch plus a soft bloop.
  splat() {
    play('splat', 30, (a) => {
      noise(a, { dur: 0.2, gain: 0.22, type: 'lowpass', f0: 1600, f1: 250, q: 2.5, attack: 0.005 });
      tone(240, 0.12, { type: 'sine', gain: 0.1, slide: -140 });
    });
  },

  // Low boom with noise rumble (~0.8 s).
  bomb() {
    play('bomb', 60, (a) => {
      noise(a, { dur: 0.8, gain: 0.3, type: 'lowpass', f0: 1400, f1: 70, q: 0.8, attack: 0.004 });
      noise(a, { dur: 0.12, gain: 0.18, type: 'highpass', f0: 2500, f1: 1200, q: 0.7, attack: 0.002 });
      tone(95, 0.6, { type: 'sine', gain: 0.22, slide: -55 });
    });
  },

  // Rising arpeggio, more notes for bigger n (2..6).
  combo(n) {
    play('combo', 80, () => {
      const notes = clamp((n | 0) || 2, 2, 6);
      for (let i = 0; i < notes; i++) {
        tone(ARP[i], 0.12, { type: 'triangle', gain: 0.09, delay: i * 0.055 });
      }
      tone(ARP[notes - 1] * 2, 0.16, { type: 'sine', gain: 0.04, delay: notes * 0.055 });
    });
  },

  // Soft downward plop when a fruit falls unsliced.
  miss() {
    play('miss', 60, () => {
      tone(330, 0.18, { type: 'sine', gain: 0.12, slide: -170 });
    });
  },

  // Short descending warning.
  lifeLost() {
    play('lifeLost', 150, () => {
      tone(523, 0.11, { type: 'square', gain: 0.05 });
      tone(392, 0.2, { type: 'square', gain: 0.05, delay: 0.12, slide: -60 });
    });
  },

  // Game start jingle.
  start() {
    play('start', 300, () => {
      const seq = [392, 523.25, 659.25, 783.99];
      seq.forEach((f, i) => tone(f, i === 3 ? 0.28 : 0.12, { type: 'triangle', gain: 0.11, delay: i * 0.1 }));
    });
  },

  // Short descending phrase.
  gameOver() {
    play('gameOver', 500, () => {
      const seq = [523.25, 440, 349.23, 261.63];
      seq.forEach((f, i) => tone(f, i === 3 ? 0.5 : 0.16, { type: 'triangle', gain: 0.11, delay: i * 0.17, slide: i === 3 ? -40 : 0 }));
    });
  },

  // Very quiet whoosh when fruit is launched (heavily throttled).
  throw() {
    play('throw', 220, (a) => {
      noise(a, { dur: 0.16, gain: 0.04, type: 'bandpass', f0: 350, f1: 900, q: 1.5, attack: 0.04 });
    });
  },
};
