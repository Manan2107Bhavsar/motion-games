// Calibration flow (saved per display mode, per player):
//   1. Wave   - wave a hand to start (confirms tracking + that you're in place)
//   2. Reach  - sweep your hands to the edges of your comfortable reach; that box -> full screen
//      then a quick check: touch the 4 corner targets
//   3. Pinch  - pinch 3 times; learns your personal pinch thresholds (with hysteresis)
//      then a live test; pinch "Save" to finish
// (Projector corner calibration is added in Phase 5. Extra players for multiplayer archery
//  will reuse this flow with params.player = 1, 2, ...)
//
// Buttons are mouse/keyboard-only while the hands are busy (wave / reach / pinch collection),
// and gesture-enabled on the check/test screens. Keys: Enter = next, R = redo, S = skip.

import { getCalib, setCalib } from '../core/settings.js';
import { button, el, sceneRoot, drawBackdrop } from '../core/ui.js';
import { WaveDetector, PinchLearner, percentile } from '../core/gestures.js';
import { HAND_COLORS } from '../core/cursors.js';
import { sfx } from '../core/sfx.js';

const REACH_SECONDS = 6;
const PINCHES_NEEDED = 3;
const STEP_INDEX = { wave: 0, reach: 1, reachCheck: 1, pinch: 2, pinchTest: 2 };
const STEP_NAMES = ['Wave', 'Reach', 'Pinch'];

export default {
  enter(app, params = {}) {
    this.app = app;
    this.params = params;
    this.done = false;
    this.saved = getCalib(app.prefs.mode);
    const savedPlayer = this.saved?.players?.[0] || {};
    this.profile = { reach: null, pinch: savedPlayer.pinch || null };
    this.savedReach = savedPlayer.reach || null;
    this._apply();

    this.root = sceneRoot(app, 'calib');
    this.head = el('div', 'calib-head');
    this.instr = el('div', 'calib-instr');
    this.sub = el('div', 'calib-sub');
    this.actions = el('div', 'calib-actions');
    this.root.append(this.head, this.instr, this.sub, this.actions);
    this.offs = [];
    this.ripples = [];
    this.setStep('wave');
  },

  exit(app) {
    this.offs.forEach((off) => off());
    if (!this.done) app.reloadCalibration();   // cancelled: restore the saved calibration
  },

  onBack(app) {
    if (this.saved) { app.go('menu'); return true; }
    app.toast('Finish calibration first (S skips a step).');
    return true;
  },

  onKey(e) {
    const k = e.key.toLowerCase();
    if (k === 's') this.skip();
    else if (k === 'r') {
      if (this.step === 'reachCheck' || this.step === 'reach') this.setStep('reach');
      else if (this.step === 'pinchTest' || this.step === 'pinch') this.setStep('pinch');
    } else if (e.key === 'Enter') {
      if (this.step === 'reachCheck') this.setStep('pinch');
      else if (this.step === 'pinchTest') this.save();
    }
  },

  // Push the in-progress profile into the hand manager so the cursor uses it immediately.
  _apply() {
    this.app.hands.setCalibration({ players: [{ reach: this.profile.reach, pinch: this.profile.pinch }] });
  },

  setStep(step) {
    this.step = step;
    this.stepStart = performance.now();
    this.app.input.reset();
    const idx = STEP_INDEX[step];
    this.head.innerHTML = STEP_NAMES.map((n, i) => `<span class="${i < idx ? 'done' : i === idx ? 'now' : ''}">${i + 1}. ${n}</span>`).join('');
    this.actions.innerHTML = '';
    const cancel = this.saved ? button('Cancel', () => this.app.go('menu'), { className: 'small', gesture: false }) : null;

    if (step === 'wave') {
      this.wave = new WaveDetector();
      this.waveDone = 0;
      this.instr.textContent = '👋 Wave at the camera';
      this.sub.textContent = 'Stand where you will play (about 1.5–3 m away) and wave one hand side to side.';
      this.actions.append(...[cancel, button('Skip ▸', () => this.skip(), { className: 'small', gesture: false })].filter(Boolean));
    } else if (step === 'reach') {
      this.profile.reach = null;
      this._apply();
      this.samples = [];
      this.collected = 0;
      this.instr.textContent = '🙆 Show me your reach';
      this.sub.textContent = 'Move both hands slowly to the edges of your comfortable reach — up high, down low, far left, far right — until the circle fills.';
      this.actions.append(...[cancel, button('Skip ▸', () => this.skip(), { className: 'small', gesture: false })].filter(Boolean));
    } else if (step === 'reachCheck') {
      this.corners = [false, false, false, false];
      this.instr.textContent = '✅ Reach set — try the corners';
      this.sub.textContent = 'Your reach now fills the screen. Touch the 4 corner targets with a hand, then choose Next.';
      this.actions.append(
        button('↺ Redo reach', () => this.setStep('reach'), { className: 'small' }),
        button('✓ Next', () => this.setStep('pinch'), { primary: true }),
      );
    } else if (step === 'pinch') {
      this.learner = new PinchLearner();
      this.instr.textContent = `🤏 Pinch ${PINCHES_NEEDED} times`;
      this.sub.textContent = 'Touch your thumb and index fingertip together, then open your hand wide. Either hand is fine.';
      this.actions.append(...[cancel, button('Skip ▸', () => this.skip(), { className: 'small', gesture: false })].filter(Boolean));
    } else if (step === 'pinchTest') {
      this.instr.textContent = '✅ Pinch learned — test it';
      this.sub.textContent = 'The circle fills while you pinch. Pinch on Save to finish (or hold your hand on it).';
      this.actions.append(
        button('↺ Redo pinch', () => this.setStep('pinch'), { className: 'small' }),
        button('✓ Save', () => this.save(), { primary: true }),
      );
    }
  },

  skip() {
    if (this.step === 'wave') this.setStep('reach');
    else if (this.step === 'reach') {
      this.profile.reach = this.savedReach;   // keep the old reach, or none (whole camera view)
      this._apply();
      this.setStep('pinch');
    } else if (this.step === 'reachCheck') this.setStep('pinch');
    else if (this.step === 'pinch' || this.step === 'pinchTest') this.save();
  },

  save() {
    const mode = this.app.prefs.mode;
    const players = [{ reach: this.profile.reach, pinch: this.profile.pinch }];
    setCalib(mode, { ...(this.saved || {}), players });
    this.done = true;
    this.app.reloadCalibration();
    sfx.success();
    this.app.toast(`✅ Calibration saved for ${mode === 'tv' ? 'TV' : 'projector'} mode`);
    this.app.go(this.params.next || 'menu');
  },

  // ---------------- per-frame logic ----------------
  update(dt, app) {
    const now = performance.now();
    const hands = app.hands.visible;

    if (this.step === 'wave') {
      if (this.waveDone) {
        if (now - this.waveDone > 700) this.setStep('reach');
        return;
      }
      const { hand, progress } = this.wave.update(hands, now);
      this.waveHand = hand;
      this.waveProgress = progress;
      if (progress >= 1) { this.waveDone = now; sfx.success(); this.instr.textContent = '👍 Hi! Got you.'; }
      if (!hands.length && now - this.stepStart > 2500) this.sub.textContent = "I can't see a hand yet. Check that you're in the camera view (press D to see it).";
    } else if (this.step === 'reach') {
      if (hands.length) {
        this.collected += dt;
        for (const h of hands) this.samples.push({ x: h.view.x, y: h.view.y });
      }
      if (this.collected >= REACH_SECONDS) this._finishReach();
    } else if (this.step === 'reachCheck') {
      const w = app.width, h = app.height, r = Math.min(w, h) * 0.12;
      const pts = this._cornerPoints(w, h);
      for (const hand of hands) {
        pts.forEach((p, i) => {
          if (!this.corners[i] && Math.hypot(hand.screen.x - p.x, hand.screen.y - p.y) < r) { this.corners[i] = true; sfx.tick(); }
        });
      }
    } else if (this.step === 'pinch') {
      for (const h of hands) {
        if (this.learner.feed(h)) {
          sfx.tick();
          this.ripples.push({ x: h.screen.x, y: h.screen.y, t: now, col: HAND_COLORS[h.side] });
        }
      }
      if (this.learner.count >= PINCHES_NEEDED) this._finishPinch();
    }
  },

  _finishReach() {
    const xs = this.samples.map((s) => s.x), ys = this.samples.map((s) => s.y);
    let x0 = percentile(xs, 0.03), x1 = percentile(xs, 0.97);
    let y0 = percentile(ys, 0.03), y1 = percentile(ys, 0.97);
    const w = x1 - x0, h = y1 - y0;
    if (!(w > 0.12 && h > 0.1)) {
      sfx.error();
      this.setStep('reach');
      this.sub.textContent = 'That reach was too small — move your hands further out (up, down, left, right) and keep them in view.';
      return;
    }
    // Shrink a little so the screen edges are reachable without a full stretch.
    const s = 0.06;
    x0 += w * s; x1 -= w * s; y0 += h * s; y1 -= h * s;
    this.profile.reach = { x0, y0, x1, y1 };
    this._apply();
    sfx.success();
    this.setStep('reachCheck');
  },

  _finishPinch() {
    const r = this.learner.result();
    if (!r.ok) {
      sfx.error();
      this.setStep('pinch');
      this.sub.textContent = 'Those pinches were hard to tell apart from an open hand. Pinch firmly, then open your hand wide each time.';
      return;
    }
    this.profile.pinch = { on: r.on, off: r.off, closed: r.closed, open: r.open };
    this._apply();
    sfx.success();
    this.setStep('pinchTest');
  },

  _cornerPoints(w, h) {
    const mx = w * 0.09, my = h * 0.12;
    return [{ x: mx, y: my }, { x: w - mx, y: my }, { x: mx, y: h - my }, { x: w - mx, y: h - my }];
  },

  // ---------------- drawing ----------------
  draw(g, app) {
    const { width: w, height: h } = app;
    const now = performance.now();
    drawBackdrop(g, w, h);
    const hands = app.hands.visible;
    const R = Math.min(w, h);

    if (this.step === 'wave') {
      for (const hand of hands) {
        const p = hand === this.waveHand ? this.waveProgress : 0;
        ring(g, hand.screen.x, hand.screen.y, R * 0.07, this.waveDone ? 1 : p, HAND_COLORS[hand.side]);
      }
    } else if (this.step === 'reach') {
      // The whole screen = the whole camera view during this step.
      g.fillStyle = 'rgba(255,255,255,0.5)';
      const recent = this.samples.slice(-600);
      for (const s of recent) g.fillRect(s.x * w - 2, s.y * h - 2, 4, 4);
      if (this.samples.length > 20) {
        const xs = this.samples.map((s) => s.x), ys = this.samples.map((s) => s.y);
        const x0 = percentile(xs, 0.03) * w, x1 = percentile(xs, 0.97) * w;
        const y0 = percentile(ys, 0.03) * h, y1 = percentile(ys, 0.97) * h;
        g.strokeStyle = '#ffb02e'; g.lineWidth = 4; g.setLineDash([14, 10]);
        g.strokeRect(x0, y0, x1 - x0, y1 - y0); g.setLineDash([]);
      }
      ring(g, w / 2, h * 0.62, R * 0.09, this.collected / REACH_SECONDS, '#ffb02e', `${Math.ceil(Math.max(0, REACH_SECONDS - this.collected))}`);
    } else if (this.step === 'reachCheck') {
      const r = R * 0.12;
      this._cornerPoints(w, h).forEach((p, i) => {
        g.fillStyle = this.corners[i] ? 'rgba(92,255,122,0.35)' : 'rgba(255,255,255,0.08)';
        g.strokeStyle = this.corners[i] ? '#5cff7a' : 'rgba(255,255,255,0.5)';
        g.lineWidth = 4;
        g.beginPath(); g.arc(p.x, p.y, r * 0.6, 0, Math.PI * 2); g.fill(); g.stroke();
        if (this.corners[i]) { g.fillStyle = '#5cff7a'; g.font = `bold ${r * 0.5}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('✓', p.x, p.y); }
      });
      g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    } else if (this.step === 'pinch') {
      const n = this.learner.count;
      for (let i = 0; i < PINCHES_NEEDED; i++) {
        const x = w / 2 + (i - (PINCHES_NEEDED - 1) / 2) * R * 0.14, y = h * 0.6;
        g.beginPath(); g.arc(x, y, R * 0.04, 0, Math.PI * 2);
        g.fillStyle = i < n ? '#5cff7a' : 'rgba(255,255,255,0.12)'; g.fill();
        g.strokeStyle = 'rgba(255,255,255,0.5)'; g.lineWidth = 3; g.stroke();
      }
      this._pinchBars(g, w, h, hands, null);
    } else if (this.step === 'pinchTest') {
      this._pinchBars(g, w, h, hands, app.hands.pinchThresholds(0));
    }

    this.ripples = this.ripples.filter((r) => now - r.t < 600);
    for (const r of this.ripples) {
      const k = (now - r.t) / 600;
      g.strokeStyle = r.col; g.globalAlpha = 1 - k; g.lineWidth = 6;
      g.beginPath(); g.arc(r.x, r.y, 20 + 90 * k, 0, Math.PI * 2); g.stroke();
    }
    g.globalAlpha = 1;
  },

  // Live pinch ratio bars (bottom of the screen), with the learned thresholds when known.
  _pinchBars(g, w, h, hands, th) {
    const bw = Math.min(520, w * 0.4), bh = 18;
    hands.forEach((hand, i) => {
      const x = (w - bw) / 2, y = h * 0.7 + i * 46;
      const scale = bw / 1.2;
      g.fillStyle = 'rgba(255,255,255,0.12)'; g.fillRect(x, y, bw, bh);
      g.fillStyle = hand.pinched ? '#5cff7a' : HAND_COLORS[hand.side];
      g.fillRect(x, y, Math.min(bw, hand.pinchRatio * scale), bh);
      if (th) {
        g.fillStyle = '#ff5050'; g.fillRect(x + th.on * scale - 2, y - 5, 4, bh + 10);
        g.fillStyle = '#ffffff'; g.fillRect(x + th.off * scale - 2, y - 5, 4, bh + 10);
      }
      g.fillStyle = '#cfd6f5'; g.font = '16px system-ui';
      g.fillText(`${hand.side} hand${hand.pinched ? ' — PINCHED' : ''}`, x, y - 8);
    });
  },
};

function ring(g, x, y, r, p, color, label = '') {
  g.lineWidth = Math.max(6, r * 0.14);
  g.strokeStyle = 'rgba(255,255,255,0.15)';
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = color;
  g.beginPath(); g.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, p)); g.stroke();
  if (label) {
    g.fillStyle = '#ffffff'; g.font = `bold ${r * 0.8}px system-ui`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(label, x, y);
    g.textAlign = 'left'; g.textBaseline = 'alphabetic';
  }
}
