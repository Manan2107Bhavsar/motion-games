// Orchard Slash: hand-tracked fruit slicing.
//
// Fruit and bombs are tossed up from below the screen in arcs; each hand is a blade. A hand's
// movement between two tracking frames is a blade segment when it is fast enough, and any
// whole fruit/bomb that segment passes through is hit. Fruit -> points (+ combo bonus for
// 3+ quick slices by one hand); bomb or a dropped fruit -> lose a life. 3 lives.
//
// States: 'ready' (3-2-1 countdown, trails already live) -> 'play' -> 'over' (DOM panel).
// `paused` (separate flag) auto-freezes play while no hand is visible.
//
// Art (fruit/bomb/background drawing) lives in ./slice/art.js, effects and sounds in
// ./slice/fx.js. Test hooks: state, paused, score, lives, objects, _forceStart().

import { button, el, sceneRoot } from '../core/ui.js';
import { HAND_COLORS } from '../core/cursors.js';
import { getHighScore, submitScore } from '../core/settings.js';
import { FRUITS, drawFruit, drawHalf, drawBomb, drawBackground, prewarmArt, clearArtCache } from './slice/art.js';
import { Particles, Trails, FloatTexts, Shake, Flash, sounds } from './slice/fx.js';

// ---------------- tuning ----------------
const GAME_ID = 'slice';
const LIVES = 3;
const FRUIT_R = 0.055;              // base fruit radius, fraction of min(W, H) (times fruit.size)
const BOMB_R = 1.0;                 // bomb radius, times the base radius
const GRAVITY = 1.5;                // px/s², times H
const LAUNCH_X = [0.15, 0.85];      // launch x range, fraction of W
const APEX_Y = [0.25, 0.6];         // apex height range, fraction of H from the top
const MAX_VX = 0.25;                // max |vx|, fraction of W per second
const SPIN = [1, 4];                // rad/s (random sign)
const STAGGER = [0.08, 0.25];       // s between objects within one wave
const WAVE_GAP = [1.8, 0.75];       // s between waves: start -> end of the ramp
const WAVE_MAX = [2, 5];            // max objects per wave: start -> end of the ramp
const BOMB_P = [0.08, 0.22];        // bomb probability per object: start -> end of the ramp
const RAMP_SECONDS = 120;           // difficulty ramps linearly over this much play time
const NO_BOMBS_FOR = 10;            // s of play before the first bomb
const MAX_BOMBS_PER_WAVE = 2;
const RARE_P = 0.05;                // chance a fruit spawn is the rare special fruit
const MIN_BLADE_SPEED = 0.9;        // px/s, times H
const MAX_BLADE_LEN = 0.6;          // longer segments are tracking teleports, times W
const STALE_MS = 250;               // previous blade point older than this is ignored
const HIT_SCALE = 0.95;             // blade hits when centre-to-segment distance < r * this
const HALF_SPEED = [150, 250];      // px/s, halves pushed apart along the cut normal
const COMBO_MS = 250;               // slices this close (per hand) chain into a combo
const COMBO_MIN = 3;                // combo bonus from this many slices
const BOMB_IMMUNE_MS = 600;         // ignore further bomb hits for this long after one
const PAUSE_AFTER = 1.5;            // s without any visible hand -> auto-pause
const RESUME_AFTER = 0.5;           // s with a hand visible again -> resume
const COUNT_STEP = 0.8;             // s per countdown number
const GO_SHOW = 0.7;                // s the "Go!" stays up
const TRAIL_MS = 180;

const rand = (a, b) => a + Math.random() * (b - a);
const lerp = (a, b, k) => a + (b - a) * k;
const clamp01 = (k) => Math.max(0, Math.min(1, k));
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// Squared distance from point (px,py) to segment a-b.
function segDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + dx * t - px, cy = ay + dy * t - py;
  return cx * cx + cy * cy;
}

function create(app) {
  const scene = {
    showCursors: false,
    state: 'ready',
    paused: false,
    score: 0,
    lives: LIVES,
    objects: [],          // live whole fruit/bombs: { kind, fruit, x, y, r, vx, vy, angle, spin, seen }
    halves: [],           // sliced halves: { fruit, x, y, r, vx, vy, angle, spin, side }

    enter(app, params = {}) {
      this.app = app;
      this.params = params;
      this.best = getHighScore(GAME_ID);
      this.particles = new Particles();
      this.floats = new FloatTexts();
      this.shake = new Shake();
      this.flash = new Flash();
      this._makeTrails(app.height);
      // Render every fruit/half/bomb sprite now so the first launches don't stutter.
      prewarmArt(FRUIT_R * Math.min(app.width, app.height));
      this.prev = new Map();      // hand id -> last blade point { x, y, t }
      this.combos = new Map();    // hand id -> { count, last, x, y }
      this.offs = [
        app.hands.on('frame', (hands) => this._onFrame(hands)),
        app.hands.on('handleave', (h) => { this.prev.delete(h.id); this.trails.remove(h.id); }),
      ];
      this._reset();
    },

    exit() {
      this.offs.forEach((off) => off());
      this.offs = [];
      this.particles.clear();
      this.trails.clear();
      this.floats.clear();
      this.panel?.remove();
      this.panel = null;
      clearArtCache();
    },

    onBack() { return false; },

    // Test hook: skip the countdown.
    _forceStart() { this._startPlay(); },

    _makeTrails(h) {
      this.trailH = h;
      this.trails = new Trails({ lifeMs: TRAIL_MS, width: Math.max(14, 0.018 * h) });
    },

    // Fresh round, starting with the countdown.
    _reset() {
      this.state = 'ready';
      this.paused = false;
      this.showCursors = false;
      this.score = 0;
      this.lives = LIVES;
      this.objects = [];
      this.halves = [];
      this.pending = [];          // queued launches: { at (play time), kind, fruit }
      this.readyT = 0;
      this.playTime = 0;          // simulated play seconds (frozen while paused)
      this.nextWaveAt = 0.6;
      this.goT = 0;
      this.overT = 0;
      this.noHandT = 0;
      this.resumeT = 0;
      this.bombImmuneUntil = 0;
      this.combos.clear();
      this.particles.clear();
      this.floats.clear();
      this.panel?.remove();
      this.panel = null;
    },

    _startPlay() {
      if (this.state === 'play') return;
      this.state = 'play';
      this.paused = false;
      this.showCursors = false;
      this.playTime = 0;
      this.nextWaveAt = 0.6;
      this.goT = GO_SHOW;
      sounds.start();
    },

    // ---------------- blades (one call per tracking frame) ----------------
    _onFrame(hands) {
      const now = performance.now();
      const { width: W, height: H } = this.app;
      const seen = new Set();
      for (const h of hands) {
        if (!h.present) continue;
        const p = h.predScreen || h.screen;
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        seen.add(h.id);
        const prev = this.prev.get(h.id);
        this.prev.set(h.id, { x: p.x, y: p.y, t: now });
        let teleport = false;
        if (prev) {
          const dx = p.x - prev.x, dy = p.y - prev.y;
          const len = Math.hypot(dx, dy);
          const dt = (now - prev.t) / 1000;
          teleport = len >= MAX_BLADE_LEN * W;
          const fresh = dt > 0 && now - prev.t < STALE_MS;
          if (fresh && !teleport && len / dt > MIN_BLADE_SPEED * H && this.state === 'play' && !this.paused) {
            this._blade(h, prev.x, prev.y, p.x, p.y, now);
          }
        }
        if (this.state === 'over') continue;
        if (teleport) this.trails.remove(h.id);   // don't draw a streak across the screen
        this.trails.add(h.id, p.x, p.y, now);
      }
      // A hand that dropped out restarts its blade (and trail) when it comes back.
      for (const id of [...this.prev.keys()]) {
        if (!seen.has(id)) { this.prev.delete(id); this.trails.remove(id); }
      }
    },

    _blade(hand, ax, ay, bx, by, now) {
      for (const o of [...this.objects]) {
        if (o.dead) continue;
        const rr = o.r * HIT_SCALE;
        if (segDist2(o.x, o.y, ax, ay, bx, by) >= rr * rr) continue;
        if (o.kind === 'fruit') this._sliceFruit(o, hand, ax, ay, bx, by, now);
        else if (now >= this.bombImmuneUntil) this._hitBomb(o, now);
        if (this.state !== 'play') return;   // the bomb ended the game
      }
    },

    _sliceFruit(o, hand, ax, ay, bx, by, now) {
      this._remove(o);
      const H = this.app.height;
      const dx = bx - ax, dy = by - ay;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len, uy = dy / len;
      // Halves: local x-axis along the blade, pushed apart along the local ±y normal.
      const angle = Math.atan2(dy, dx);
      const nx = -uy, ny = ux;
      for (const side of [1, -1]) {
        const sep = rand(HALF_SPEED[0], HALF_SPEED[1]);
        this.halves.push({
          fruit: o.fruit, x: o.x, y: o.y, r: o.r, angle, side, alpha: 1, age: 0,
          vx: o.vx * 0.6 + nx * sep * side + ux * 60,
          vy: o.vy * 0.6 + ny * sep * side + uy * 60,
          spin: o.spin * 0.4 + side * rand(0.8, 2),
        });
      }

      const f = o.fruit;
      const color = f.juice || '#ff6b4a';
      this.particles.juice(o.x, o.y, color, { count: f.rare ? 34 : 22, speed: Math.max(260, 0.45 * H), dirX: ux, dirY: uy });
      this.particles.splat(o.x, o.y, color, o.r * 1.5);

      const pts = f.points || 1;
      this.score += pts;
      this.floats.add(o.x, o.y - o.r, `+${pts}`, { color: f.rare ? '#ffe45c' : '#ffffff', size: Math.max(22, 0.045 * H), life: 0.8, rise: 0.06 * H });

      // Combo per hand: slices within COMBO_MS of that hand's previous slice chain up.
      let c = this.combos.get(hand.id);
      if (c && now - c.last > COMBO_MS) { this._endCombo(c); c = null; }
      if (!c) { c = { count: 0, last: now, x: o.x, y: o.y }; this.combos.set(hand.id, c); }
      c.count++;
      c.last = now;
      c.x = o.x; c.y = o.y;

      sounds.slice(1 + Math.min(0.6, (c.count - 1) * 0.12) + rand(-0.05, 0.05));
      sounds.splat();
    },

    _endCombo(c) {
      if (c.count < COMBO_MIN) return;
      const H = this.app.height;
      this.score += c.count;
      this.floats.add(c.x, c.y - 0.05 * H, `Combo ×${c.count} +${c.count}`, { color: '#ffd23f', size: Math.max(28, 0.06 * H), life: 1.2, rise: 0.08 * H });
      sounds.combo(c.count);
    },

    _flushCombos(force = false) {
      const now = performance.now();
      for (const [id, c] of this.combos) {
        if (force || now - c.last > COMBO_MS) { this._endCombo(c); this.combos.delete(id); }
      }
    },

    _hitBomb(o, now) {
      this._remove(o);
      this.bombImmuneUntil = now + BOMB_IMMUNE_MS;
      this.particles.sparks(o.x, o.y, { count: 40 });
      this.particles.smoke(o.x, o.y, { count: 18 });
      this.shake.kick(18, 0.45);
      this.flash.trigger('#ffffff', 0.25);
      sounds.bomb();
      this._loseLife();
    },

    _missFruit(o) {
      const { width: W, height: H } = this.app;
      sounds.miss();
      sounds.lifeLost();
      const x = Math.max(0.05 * W, Math.min(0.95 * W, o.x));
      this.floats.add(x, H * 0.93, '✗', { color: '#ff4a4a', size: Math.max(30, 0.07 * H), life: 1.1, rise: 0.05 * H });
      this._loseLife();
    },

    _loseLife() {
      this.lives = Math.max(0, this.lives - 1);
      if (this.lives === 0) this._gameOver();
    },

    _remove(o) {
      o.dead = true;
      const i = this.objects.indexOf(o);
      if (i >= 0) this.objects.splice(i, 1);
    },

    // ---------------- spawning ----------------
    _difficulty() { return clamp01(this.playTime / RAMP_SECONDS); },

    _queueWave() {
      const k = this._difficulty();
      const maxN = Math.round(lerp(WAVE_MAX[0], WAVE_MAX[1], k));
      const n = 1 + Math.floor(Math.random() * maxN);
      const bombP = this.playTime < NO_BOMBS_FOR ? 0 : lerp(BOMB_P[0], BOMB_P[1], k);
      const kinds = [];
      let bombs = 0;
      for (let i = 0; i < n; i++) {
        const bomb = bombs < MAX_BOMBS_PER_WAVE && Math.random() < bombP;
        if (bomb) bombs++;
        kinds.push(bomb ? 'bomb' : 'fruit');
      }
      if (!kinds.includes('fruit')) kinds[0] = 'fruit';   // a wave is never only bombs
      let at = this.playTime;
      for (const kind of kinds) {
        this.pending.push({ at, kind, fruit: kind === 'fruit' ? this._pickFruit() : null });
        at += rand(STAGGER[0], STAGGER[1]);
      }
      this.nextWaveAt = at + lerp(WAVE_GAP[0], WAVE_GAP[1], k);
    },

    _pickFruit() {
      const rare = FRUITS.filter((f) => f.rare);
      const common = FRUITS.filter((f) => !f.rare);
      if (rare.length && (Math.random() < RARE_P || !common.length)) return pick(rare);
      return pick(common.length ? common : FRUITS);
    },

    _launch(kind, fruit) {
      const { width: W, height: H } = this.app;
      const base = FRUIT_R * Math.min(W, H);
      const r = kind === 'bomb' ? base * BOMB_R : base * (fruit?.size || 1);
      const g = GRAVITY * H;
      const x = rand(LAUNCH_X[0], LAUNCH_X[1]) * W;
      const y = H + r;
      const apexY = rand(APEX_Y[0], APEX_Y[1]) * H;
      const vy = -Math.sqrt(2 * g * (y - apexY));
      // Drift towards the centre; more from the edges so nothing flies off the side.
      const toCentre = W / 2 - x;
      const edge = Math.min(1, Math.abs(toCentre) / (0.35 * W));
      const vx = Math.sign(toCentre || 1) * W * (0.03 + rand(0, MAX_VX - 0.03) * edge);
      const spin = rand(SPIN[0], SPIN[1]) * (Math.random() < 0.5 ? -1 : 1);
      this.objects.push({ kind, fruit, x, y, r, vx, vy, angle: rand(0, Math.PI * 2), spin, seen: false, dead: false });
      sounds.throw();
    },

    // ---------------- per-frame logic ----------------
    update(dt, app) {
      const { width: W, height: H } = app;
      if (Math.abs(H - this.trailH) > this.trailH * 0.25) { this.trails.clear(); this._makeTrails(H); }
      this.shake.update(dt);
      this.flash.update(dt);

      if (this.state === 'ready') {
        this.readyT += dt;
        if (this.readyT >= COUNT_STEP * 3) this._startPlay();
      } else if (this.state === 'play') {
        this._updatePause(dt, app);
        if (this.paused) return;      // simulation frozen
        this.goT = Math.max(0, this.goT - dt);
        this.playTime += dt;
        if (this.playTime >= this.nextWaveAt) this._queueWave();
        while (this.pending.length && this.pending[0].at <= this.playTime) {
          const p = this.pending.shift();
          this._launch(p.kind, p.fruit);
        }
        this._flushCombos();
      } else if (this.state === 'over') {
        this.overT += dt;
      }

      this._simulate(dt, W, H);
      this.particles.update(dt, H);
      this.floats.update(dt);
    },

    _updatePause(dt, app) {
      const visible = app.hands.visible.length > 0;
      if (!this.paused) {
        this.noHandT = visible ? 0 : this.noHandT + dt;
        if (this.noHandT > PAUSE_AFTER) { this.paused = true; this.resumeT = 0; }
      } else {
        this.resumeT = visible ? this.resumeT + dt : 0;
        if (this.resumeT >= RESUME_AFTER) { this.paused = false; this.noHandT = 0; }
      }
    },

    _simulate(dt, W, H) {
      const g = GRAVITY * H;
      for (const o of [...this.objects]) {
        o.vy += g * dt;
        o.x += o.vx * dt;
        o.y += o.vy * dt;
        o.angle += o.spin * dt;
        if (o.y < H) o.seen = true;
        if (o.vy > 0 && o.y > H + 2 * o.r) {
          this._remove(o);
          // Dropped fruit costs a life (only while playing, and only if it was ever visible).
          if (o.kind === 'fruit' && o.seen && this.state === 'play') this._missFruit(o);
        } else if (o.x < -4 * o.r || o.x > W + 4 * o.r) {
          this._remove(o);
        }
      }
      for (const h of this.halves) {
        h.vy += g * dt;
        h.x += h.vx * dt;
        h.y += h.vy * dt;
        h.angle += h.spin * dt;
        h.age += dt;
        // Fade once off the bottom (and after a long time, just in case).
        h.alpha = clamp01((H + 3 * h.r - h.y) / (2 * h.r)) * clamp01(4 - h.age);
      }
      this.halves = this.halves.filter((h) => h.y < H + 3 * h.r && h.alpha > 0 && h.x > -3 * h.r && h.x < W + 3 * h.r);
    },

    _gameOver() {
      if (this.state === 'over') return;
      this._flushCombos(true);
      this.state = 'over';
      this.paused = false;
      this.overT = 0;
      this.showCursors = true;
      this.pending = [];
      for (const id of this.prev.keys()) this.trails.remove(id);
      sounds.gameOver();
      const res = submitScore(GAME_ID, this.score);
      this.best = res.best;
      this._showOverPanel(res);
    },

    _showOverPanel(res) {
      const app = this.app;
      const root = sceneRoot(app, 'slice-over');
      root.append(
        el('h1', 'title small', 'Game over'),
        el('p', 'subtitle', `Score: <b style="color:var(--text);font-size:1.6em">${this.score}</b>`),
      );
      if (res.isNew) root.append(el('p', 'subtitle', '<b style="color:#ffd23f">🏆 New best!</b>'));
      else root.append(el('p', 'hint', `Best: ${res.best}`));
      const row = el('div', 'btn-row');
      row.append(
        button('▶ Play again', () => this._reset(), { primary: true }),
        button('◀ Menu', () => app.go('menu')),
      );
      root.append(row);
      this.panel = root;
      app.input.reset();
    },

    // ---------------- drawing ----------------
    draw(g, app) {
      const { width: W, height: H } = app;
      const now = performance.now();
      const t = now / 1000;
      drawBackground(g, W, H, t);

      const off = this.shake.offset();
      g.save();
      g.translate(off.x, off.y);
      this.particles.drawSplats(g);

      for (const h of this.halves) {
        g.globalAlpha = h.alpha;
        drawHalf(g, h.fruit, h.x, h.y, h.r, h.angle, h.side);
      }
      g.globalAlpha = 1;
      for (const o of this.objects) {
        if (o.kind === 'bomb') drawBomb(g, o.x, o.y, o.r, o.angle, t);
        else drawFruit(g, o.fruit, o.x, o.y, o.r, o.angle);
      }
      this.particles.draw(g);

      const sideOf = new Map(app.hands.hands.map((h) => [h.id, h.side]));
      this.trails.draw(g, (id) => HAND_COLORS[sideOf.get(id)] || HAND_COLORS['?'], now);
      if (this.state !== 'over') this._drawHandDots(g, app, H);
      g.restore();

      this.floats.draw(g);
      this._drawHud(g, W, H);
      this.flash.draw(g, W, H);

      if (this.state === 'ready') this._drawCountdown(g, W, H);
      else if (this.state === 'play' && this.paused) this._drawPause(g, W, H);
      else if (this.state === 'play' && this.goT > 0) this._drawBig(g, W, H, 'Go!', this.goT / GO_SHOW);
      else if (this.state === 'over') {
        g.fillStyle = `rgba(8,10,24,${Math.min(0.6, this.overT * 1.2)})`;
        g.fillRect(0, 0, W, H);
      }
    },

    // Blade tip marker for each hand: big enough to see from 3 m on a TV (a soft coloured halo,
    // a coloured ring and a bright core), drawn at the same point the blade uses.
    _drawHandDots(g, app, H) {
      const r = Math.max(12, 0.022 * H);
      g.save();
      for (const hand of app.hands.hands) {
        if (!hand.present) continue;
        const p = hand.predScreen || hand.screen;
        const col = HAND_COLORS[hand.side] || HAND_COLORS['?'];
        g.globalAlpha = 0.25;
        g.fillStyle = col;
        g.beginPath(); g.arc(p.x, p.y, r * 1.6, 0, Math.PI * 2); g.fill();
        g.globalAlpha = 1;
        g.strokeStyle = col;
        g.lineWidth = Math.max(3, r * 0.22);
        g.beginPath(); g.arc(p.x, p.y, r, 0, Math.PI * 2); g.stroke();
        g.fillStyle = '#ffffff';
        g.beginPath(); g.arc(p.x, p.y, r * 0.38, 0, Math.PI * 2); g.fill();
      }
      g.restore();
    },

    _drawHud(g, W, H) {
      const mx = 0.03 * W, my = 0.03 * H;
      const big = Math.round(Math.max(30, 0.075 * H));
      const small = Math.round(Math.max(14, 0.028 * H));
      g.save();
      g.shadowColor = 'rgba(0,0,0,0.6)';
      g.shadowBlur = 8;
      g.textBaseline = 'top';
      g.textAlign = 'left';
      g.fillStyle = '#ffffff';
      g.font = `800 ${big}px system-ui, sans-serif`;
      g.fillText(String(this.score), mx, my);
      g.fillStyle = '#cfd6f5';
      g.font = `600 ${small}px system-ui, sans-serif`;
      g.fillText(`Best: ${Math.max(this.best, this.score)}`, mx, my + big * 1.05);

      // Lives: fruit-like circles, filled = remaining, hollow grey = lost.
      const lr = Math.max(10, 0.026 * H);
      for (let i = 0; i < LIVES; i++) {
        const x = W - mx - lr - i * lr * 2.6, y = my + lr;
        const alive = i < this.lives;
        g.beginPath(); g.arc(x, y, lr, 0, Math.PI * 2);
        g.lineWidth = Math.max(2, lr * 0.18);
        if (alive) {
          g.fillStyle = '#ff4a4a'; g.fill();
          g.strokeStyle = '#ffffff'; g.stroke();
          g.shadowBlur = 0;
          g.fillStyle = '#5cd65c';    // leaf
          g.beginPath(); g.ellipse(x + lr * 0.3, y - lr * 0.95, lr * 0.4, lr * 0.2, -0.5, 0, Math.PI * 2); g.fill();
          g.fillStyle = 'rgba(255,255,255,0.45)';   // highlight
          g.beginPath(); g.arc(x - lr * 0.35, y - lr * 0.35, lr * 0.25, 0, Math.PI * 2); g.fill();
          g.shadowBlur = 8;
        } else {
          g.strokeStyle = 'rgba(160,170,200,0.7)'; g.stroke();
        }
      }

      // Live combo counter (largest running combo of any hand).
      let combo = 0;
      for (const c of this.combos.values()) combo = Math.max(combo, c.count);
      if (combo >= 2 && this.state === 'play') {
        g.textAlign = 'center';
        g.fillStyle = '#ffd23f';
        g.font = `800 ${Math.round(big * 0.7)}px system-ui, sans-serif`;
        g.fillText(`Combo ×${combo}`, W / 2, my);
      }
      g.restore();
    },

    _drawCountdown(g, W, H) {
      const i = Math.floor(this.readyT / COUNT_STEP);
      const k = (this.readyT % COUNT_STEP) / COUNT_STEP;
      this._drawBig(g, W, H, String(3 - Math.min(2, i)), 1 - k * 0.6, 1.25 - 0.25 * k);
      g.save();
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = '#ffffff';
      g.shadowColor = 'rgba(0,0,0,0.7)';
      g.shadowBlur = 10;
      g.font = `700 ${Math.round(Math.max(18, 0.042 * H))}px system-ui, sans-serif`;
      g.fillText('Get ready — swipe through the fruit, avoid the bombs!', W / 2, H * 0.25, W * 0.92);
      g.restore();
    },

    _drawPause(g, W, H) {
      g.fillStyle = 'rgba(8,10,24,0.6)';
      g.fillRect(0, 0, W, H);
      g.save();
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = '#ffffff';
      g.font = `800 ${Math.round(Math.max(28, 0.08 * H))}px system-ui, sans-serif`;
      g.fillText('Show your hands to continue', W / 2, H * 0.45, W * 0.92);
      g.fillStyle = '#9aa6c8';
      g.font = `600 ${Math.round(Math.max(16, 0.035 * H))}px system-ui, sans-serif`;
      g.fillText(this.resumeT > 0 ? 'Resuming…' : 'Paused', W / 2, H * 0.58);
      g.restore();
    },

    _drawBig(g, W, H, text, alpha, scale = 1) {
      g.save();
      g.globalAlpha = clamp01(alpha);
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = '#ffd23f';
      g.strokeStyle = 'rgba(0,0,0,0.6)';
      g.lineWidth = Math.max(4, 0.01 * H);
      g.font = `900 ${Math.round(0.26 * H * scale)}px system-ui, sans-serif`;
      g.strokeText(text, W / 2, H * 0.52);
      g.fillText(text, W / 2, H * 0.52);
      g.restore();
    },
  };
  return scene;
}

export default { create };
