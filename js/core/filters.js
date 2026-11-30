// One Euro filter (Casiez et al. 2012): adaptive low-pass.
// Slow movement -> low cutoff (kills jitter). Fast movement -> higher cutoff (little lag).
// `params` is shared by reference ({minCutoff, beta, dCutoff}) so it can be tuned live.

const TAU = 2 * Math.PI;
const alpha = (cutoff, dt) => { const r = TAU * cutoff * dt; return r / (r + 1); };

export class OneEuro {
  constructor(params) {
    this.p = params;
    this.x = null;   // last filtered value
    this.dx = 0;     // last filtered derivative
    this.t = null;
  }
  reset() { this.x = null; this.t = null; this.dx = 0; }
  filter(value, tSec) {
    if (this.x === null) { this.x = value; this.t = tSec; return value; }
    const dt = Math.max(1e-3, tSec - this.t);
    this.t = tSec;
    const rawDx = (value - this.x) / dt;
    this.dx += alpha(this.p.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.p.minCutoff + this.p.beta * Math.abs(this.dx);
    this.x += alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }
}
