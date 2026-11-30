// Gesture input for DOM buttons. Every element in the UI layer with [data-gesture] can be
// activated by:
//   - a hand cursor hovering on it for DWELL_MS (a ring fills around the cursor and a bar on the button)
//   - a pinch while the hand cursor is on it
//   - the mouse (normal click)
//   - the keyboard: arrow keys move the highlight, Enter / Space activates
// Hover is "sticky" (a few px of slack) so a jittery hand doesn't flicker off a button.

import { sfx } from './sfx.js';

const DWELL_MS = 1100;
const STICKY_PX = 28;
const COOLDOWN_MS = 800;     // after an activation, that hand must wait before the next one
const GLOBAL_COOLDOWN_MS = 450;

const inside = (r, x, y, pad = 0) => x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;

export class GestureInput {
  constructor(app) {
    this.app = app;
    this.enabled = true;
    this.state = new Map();      // hand id -> { el, since, cooldownUntil }
    this.globalCooldown = 0;
    this.focusEl = null;         // keyboard highlight
    app.dwell = new Map();
    app.hands.on('pinchstart', (h) => this._onPinch(h));
    app.hands.on('handleave', (h) => this.state.delete(h.id));
  }

  targets() {
    return [...this.app.ui.querySelectorAll('[data-gesture]')].filter((e) => !e.disabled && e.offsetParent !== null);
  }

  // Call after a scene change so a hand resting where a new button appears can't click it at once.
  reset(now = performance.now()) {
    this.state.clear();
    this.globalCooldown = now + GLOBAL_COOLDOWN_MS;
    this.focusEl = null;
  }

  _hit(targets, x, y) {
    for (const t of targets) if (inside(t.getBoundingClientRect(), x, y)) return t;
    return null;
  }

  update(now = performance.now()) {
    const app = this.app;
    app.dwell.clear();
    const targets = this.enabled ? this.targets() : [];
    const progressByEl = new Map();
    const w = app.width, h = app.height;

    for (const hand of app.hands.hands) {
      if (!hand.present || !this.enabled) continue;
      const x = Math.min(w - 2, Math.max(2, hand.screen.x));
      const y = Math.min(h - 2, Math.max(2, hand.screen.y));
      const st = this.state.get(hand.id) || { el: null, since: now, cooldownUntil: 0 };
      this.state.set(hand.id, st);
      let target = null;
      if (st.el && st.el.isConnected && targets.includes(st.el) && inside(st.el.getBoundingClientRect(), x, y, STICKY_PX)) target = st.el;
      else target = this._hit(targets, x, y);
      if (target !== st.el) { st.el = target; st.since = now; }
      if (!target) continue;
      if (now < st.cooldownUntil || now < this.globalCooldown) { st.since = now; continue; }
      const p = Math.min(1, (now - st.since) / DWELL_MS);
      app.dwell.set(hand.id, p);
      progressByEl.set(target, Math.max(progressByEl.get(target) || 0, p));
      if (p >= 1) this._activate(target, st, now);
    }

    for (const t of targets) {
      const p = progressByEl.get(t) || 0;
      t.style.setProperty('--dwell', p.toFixed(3));
      t.classList.toggle('hot', progressByEl.has(t));
      t.classList.toggle('focus', t === this.focusEl);
    }
  }

  _onPinch(hand) {
    const now = performance.now();
    const st = this.state.get(hand.id);
    if (!this.enabled || !st?.el || !st.el.isConnected) return;
    if (now < st.cooldownUntil || now < this.globalCooldown) return;
    this._activate(st.el, st, now);
  }

  _activate(el, st, now) {
    st.cooldownUntil = now + COOLDOWN_MS;
    st.since = now + COOLDOWN_MS;
    this.globalCooldown = now + GLOBAL_COOLDOWN_MS;
    el.style.setProperty('--dwell', '0');
    sfx.click();
    el.click();
  }

  // Keyboard navigation. Returns true if the key was used.
  onKey(e) {
    const targets = this.targets();
    if (!targets.length) return false;
    const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (dirs[e.key]) {
      const [dx, dy] = dirs[e.key];
      const cur = this.focusEl && targets.includes(this.focusEl) ? this.focusEl : null;
      if (!cur) { this.focusEl = targets[0]; return true; }
      const c = cur.getBoundingClientRect();
      const cx = c.left + c.width / 2, cy = c.top + c.height / 2;
      let best = null, bestScore = Infinity;
      for (const t of targets) {
        if (t === cur) continue;
        const r = t.getBoundingClientRect();
        const vx = r.left + r.width / 2 - cx, vy = r.top + r.height / 2 - cy;
        const along = vx * dx + vy * dy;
        if (along <= 1) continue;
        const across = Math.abs(vx * dy - vy * dx);
        const score = along + across * 2;
        if (score < bestScore) { bestScore = score; best = t; }
      }
      if (best) this.focusEl = best;
      return true;
    }
    if ((e.key === 'Enter' || e.key === ' ') && this.focusEl && targets.includes(this.focusEl)) {
      sfx.click();
      this.focusEl.click();
      return true;
    }
    return false;
  }
}
