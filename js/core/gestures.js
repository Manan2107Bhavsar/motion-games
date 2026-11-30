// Gesture helpers used by calibration (and later by games).

export function percentile(values, p) {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const i = Math.min(s.length - 1, Math.max(0, (s.length - 1) * p));
  const lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}
export const median = (v) => percentile(v, 0.5);

// Detects a side-to-side wave: several direction reversals of the palm's x position,
// each swing at least `minSwing` (normalized view units), within `windowMs`.
export class WaveDetector {
  constructor({ windowMs = 1600, minSwing = 0.035, reversals = 3 } = {}) {
    this.windowMs = windowMs;
    this.minSwing = minSwing;
    this.reversals = reversals;
    this.hist = new Map(); // hand id -> [{t, x}]
  }

  reset() { this.hist.clear(); }

  // Returns { hand, progress 0..1 } for the hand closest to waving.
  update(hands, now) {
    let best = { hand: null, progress: 0 };
    const live = new Set();
    for (const h of hands) {
      if (!h.present) continue;
      live.add(h.id);
      const arr = this.hist.get(h.id) || [];
      arr.push({ t: now, x: h.view.x });
      while (arr.length && now - arr[0].t > this.windowMs) arr.shift();
      this.hist.set(h.id, arr);
      const n = this._countReversals(arr);
      const progress = Math.min(1, n / this.reversals);
      if (progress > best.progress) best = { hand: h, progress };
    }
    for (const id of this.hist.keys()) if (!live.has(id)) this.hist.delete(id);
    return best;
  }

  _countReversals(arr) {
    if (arr.length < 3) return 0;
    const swing = this.minSwing;
    let dir = 0, hi = arr[0].x, lo = arr[0].x, count = 0;
    for (const { x } of arr) {
      if (dir === 0) {
        hi = Math.max(hi, x); lo = Math.min(lo, x);
        if (hi - x >= swing) { dir = -1; lo = x; } else if (x - lo >= swing) { dir = 1; hi = x; }
      } else if (dir === 1) {
        if (x > hi) hi = x;
        else if (hi - x >= swing) { count++; dir = -1; lo = x; }
      } else {
        if (x < lo) lo = x;
        else if (x - lo >= swing) { count++; dir = 1; hi = x; }
      }
    }
    return count;
  }
}

// Learns a personal pinch threshold from a few pinches, without needing a threshold first:
// watches each hand's pinch ratio, finds dips well below its recent "open" level, and records
// the lowest point of each dip.
export class PinchLearner {
  constructor() {
    this.state = new Map(); // hand id -> { hist, inDip, min }
    this.mins = [];
    this.opens = [];
  }

  get count() { return this.mins.length; }

  // Returns true when a full pinch (close + reopen) was just counted.
  feed(hand) {
    const r = hand.pinchRatio;
    const s = this.state.get(hand.id) || { hist: [], inDip: false, min: Infinity };
    this.state.set(hand.id, s);
    s.hist.push(r);
    if (s.hist.length > 90) s.hist.shift();
    if (s.hist.length < 10) return false;
    const open = percentile(s.hist, 0.85);
    if (!s.inDip && r < open * 0.55) { s.inDip = true; s.min = r; s.open = open; }
    if (s.inDip) {
      s.min = Math.min(s.min, r);
      if (r > s.open * 0.8) {
        s.inDip = false;
        this.mins.push(s.min);
        this.opens.push(s.open);
        return true;
      }
    }
    return false;
  }

  // Thresholds with hysteresis: close below `on`, release above `off`.
  result() {
    const closed = median(this.mins);
    const open = median(this.opens);
    const span = Math.max(0.05, open - closed);
    const on = closed + span * 0.35;
    const off = Math.max(on + 0.06, closed + span * 0.6);
    return { closed, open, on, off, ok: open - closed > 0.2 };
  }
}
