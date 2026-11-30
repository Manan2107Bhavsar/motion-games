// Tiny synthesized sound effects (Web Audio, no files). Browsers only allow sound after the
// page has had one mouse click or key press, so sounds may stay silent until then.

import { prefs } from './settings.js';

let ctx = null;
function audio() {
  if (prefs.muted) return null;
  if (!ctx) {
    try { ctx = new AudioContext(); } catch { return null; }
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx.state === 'running' ? ctx : null;
}
// Running AudioContext, or null (muted / not yet unlocked by a click or key press).
export function audioCtx() { return audio(); }

addEventListener('pointerdown', () => audio(), { once: true });
addEventListener('keydown', () => audio(), { once: true });

function tone(freq, dur, { type = 'sine', gain = 0.15, slide = 0, delay = 0 } = {}) {
  const a = audio();
  if (!a) return;
  const t0 = a.currentTime + delay;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t0 + dur);
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(a.destination);
  o.start(t0);
  o.stop(t0 + dur + 0.02);
}

export const sfx = {
  click() { tone(660, 0.08, { type: 'triangle', gain: 0.12 }); },
  tick() { tone(880, 0.04, { type: 'sine', gain: 0.06 }); },
  success() { tone(523, 0.12, { type: 'triangle' }); tone(784, 0.18, { type: 'triangle', delay: 0.1 }); },
  error() { tone(220, 0.25, { type: 'sawtooth', gain: 0.08, slide: -80 }); },
  tone,
};
