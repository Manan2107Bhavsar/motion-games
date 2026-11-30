// Phase 1 test scene: shows each hand's trail, fingertip and pinch events,
// so smoothing and pinch detection can be judged before building the games.

import { HAND_COLORS } from '../core/cursors.js';
import { button } from '../core/ui.js';

const TRAIL_MS = 600;

const scene = {
  trails: new Map(),   // hand id -> [{x,y,t}]
  ripples: [],
  pinches: 0,
  offs: [],

  enter(app) {
    this.trails.clear();
    this.ripples = [];
    this.pinches = 0;
    this.offs = [
      app.hands.on('frame', (hands) => {
        const t = performance.now();
        for (const h of hands) {
          if (!h.present) continue;
          if (!this.trails.has(h.id)) this.trails.set(h.id, []);
          this.trails.get(h.id).push({ x: h.screen.x, y: h.screen.y, t });
        }
      }),
      app.hands.on('pinchstart', (h) => {
        this.pinches++;
        this.ripples.push({ x: h.screen.x, y: h.screen.y, t: performance.now(), col: HAND_COLORS[h.side] });
      }),
      app.hands.on('handleave', (h) => this.trails.delete(h.id)),
    ];
    const hint = document.createElement('div');
    hint.className = 'scene-hint';
    hint.innerHTML = 'Hand test — move your hands, pinch thumb + index.<br>' +
      '<b>D</b> debug overlay · <b>F</b> fullscreen · <b>Esc</b> menu · mouse to the top for camera options';
    const back = button('◀ Menu', () => app.go('menu'), { className: 'small corner-btn' });
    app.ui.append(hint, back);
  },

  exit() { this.offs.forEach((off) => off()); },

  draw(g, app) {
    const { width: w, height: h } = app;
    const now = performance.now();
    // Background grid helps judge jitter.
    g.fillStyle = '#0d1020';
    g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(255,255,255,0.05)';
    g.lineWidth = 1;
    const step = Math.max(40, Math.round(w / 24));
    g.beginPath();
    for (let x = 0; x < w; x += step) { g.moveTo(x, 0); g.lineTo(x, h); }
    for (let y = 0; y < h; y += step) { g.moveTo(0, y); g.lineTo(w, y); }
    g.stroke();

    // Trails.
    for (const [id, pts] of this.trails) {
      while (pts.length && now - pts[0].t > TRAIL_MS) pts.shift();
      const hand = app.hands.hands.find((x) => x.id === id);
      const col = HAND_COLORS[hand?.side] || '#ccc';
      g.strokeStyle = col;
      g.lineCap = 'round';
      for (let i = 1; i < pts.length; i++) {
        const a = 1 - (now - pts[i].t) / TRAIL_MS;
        g.globalAlpha = a;
        g.lineWidth = 2 + 14 * a;
        g.beginPath(); g.moveTo(pts[i - 1].x, pts[i - 1].y); g.lineTo(pts[i].x, pts[i].y); g.stroke();
      }
      g.globalAlpha = 1;
    }

    // Fingertips, and the latency-compensated (predicted) palm point used by the games.
    for (const hand of app.hands.hands) {
      if (!hand.present) continue;
      g.fillStyle = '#ffffff';
      g.beginPath(); g.arc(hand.tipScreen.x, hand.tipScreen.y, 6, 0, Math.PI * 2); g.fill();
      if (app.prefs.predictMs > 0) {
        g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 2;
        g.beginPath(); g.arc(hand.predScreen.x, hand.predScreen.y, 10, 0, Math.PI * 2); g.stroke();
      }
    }

    // Pinch ripples.
    this.ripples = this.ripples.filter((r) => now - r.t < 600);
    for (const r of this.ripples) {
      const k = (now - r.t) / 600;
      g.strokeStyle = r.col; g.globalAlpha = 1 - k; g.lineWidth = 6;
      g.beginPath(); g.arc(r.x, r.y, 20 + 90 * k, 0, Math.PI * 2); g.stroke();
    }
    g.globalAlpha = 1;

    g.fillStyle = '#9aa6c8';
    g.font = `600 ${Math.round(Math.max(18, w * 0.016))}px system-ui, sans-serif`;
    g.textAlign = 'right';
    g.fillText(`Hands: ${app.hands.visible.length}   Pinches: ${this.pinches}`, w - 20, h - 20);
    g.textAlign = 'left';
  },
};

export default scene;
