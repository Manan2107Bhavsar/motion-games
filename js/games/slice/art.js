// Orchard Slash art: original fruit, bomb and background drawing (Canvas 2D, no images).
//
// Everything is drawn procedurally. Fruit and bomb bodies are rendered once per
// (type, radius bucket) into offscreen canvases and then blitted with a rotation,
// so a frame with ~20 objects plus halves costs only drawImage calls. All shapes are
// authored in "unit space" (fruit radius = 1, local +y = down, stem at local -y) and
// scaled up when the sprite is built.
//
// Exports: FRUITS, drawFruit, drawHalf, drawBomb, drawBackground,
//          plus helpers prewarmArt(baseRadius) and clearArtCache().

const TAU = Math.PI * 2;
const OUTLINE = '#1a0f2e';   // shared dark plum outline: reads on TVs and against the night sky
const OL = 0.065;            // outline half-width in unit space (stroke 2*OL, fill covers the inner half)
const EXT = 1.6;             // sprite half-extent in units (room for leaves, stems, glow, shadow)
const BUCKET = 4;            // radius bucket size in CSS px
const MAX_BUCKETS = 12;      // per fruit type; cache is flushed beyond this to bound memory

// ---------------------------------------------------------------------------
// Fruit catalogue (all invented).
// ---------------------------------------------------------------------------

export const FRUITS = [
  { id: 'sunplum', name: 'Sun Plum', size: 1.0, skin: '#ff7a3d', flesh: '#ffd25e', juice: '#ffa63a', points: 1 },
  { id: 'moonberry', name: 'Moonberry', size: 0.85, skin: '#7a52ff', flesh: '#e0b3ff', juice: '#b26bff', points: 1 },
  { id: 'starquince', name: 'Star Quince', size: 1.0, skin: '#c4e637', flesh: '#f8f4a6', juice: '#dff05a', points: 1 },
  { id: 'tigermelon', name: 'Tiger Melon', size: 1.3, skin: '#2fc48f', flesh: '#ff4d7a', juice: '#ff3b6b', points: 1 },
  { id: 'emberpear', name: 'Ember Pear', size: 1.1, skin: '#ff4234', flesh: '#fff0c4', juice: '#ffc35c', points: 1 },
  { id: 'blushcrescent', name: 'Blush Crescent', size: 1.15, skin: '#ff5aa8', flesh: '#fff3dc', juice: '#ff8cc8', points: 1 },
  { id: 'glowfruit', name: 'Gilded Glowfruit', size: 0.9, skin: '#ffc62a', flesh: '#fff19a', juice: '#ffe15a', points: 3, rare: true },
];

const FRUIT_BY_ID = {};
for (const f of FRUITS) FRUIT_BY_ID[f.id] = f;

// Accept a FRUITS entry, a copy of one, or just an id string.
function resolveFruit(fruit) {
  if (typeof fruit === 'string') return FRUIT_BY_ID[fruit] || FRUITS[0];
  return fruit || FRUITS[0];
}

// ---------------------------------------------------------------------------
// Small helpers (only used while building cached sprites unless noted).
// ---------------------------------------------------------------------------

function parseHex(hex) {
  let h = String(hex).replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h, 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a, b, t, alpha = 1) {
  const ca = parseHex(a);
  const cb = parseHex(b);
  const r = Math.round(ca[0] + (cb[0] - ca[0]) * t);
  const g = Math.round(ca[1] + (cb[1] - ca[1]) * t);
  const bl = Math.round(ca[2] + (cb[2] - ca[2]) * t);
  return alpha < 1 ? `rgba(${r},${g},${bl},${alpha})` : `rgb(${r},${g},${bl})`;
}
const lighten = (c, t, a = 1) => mix(c, '#ffffff', t, a);
const darken = (c, t, a = 1) => mix(c, '#000000', t, a);

// Deterministic PRNG so cached art looks identical every time it is rebuilt.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Cheap per-frame hash (no allocation) for flickering sparks.
function hash(n) {
  const s = Math.sin(n * 12.9898) * 43758.5453;
  return s - Math.floor(s);
}

function spriteScale() {
  // Supersample sprites a little so rotated blits stay crisp on big TVs.
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  return Math.min(2, Math.max(1.25, dpr));
}

// Path helpers: they only ADD subpaths (caller owns beginPath), so shapes can be combined.
function circ(g, cx, cy, r) {
  g.moveTo(cx + r, cy);
  g.arc(cx, cy, r, 0, TAU);
  g.closePath();
}

function ell(g, cx, cy, rx, ry, rot = 0) {
  g.moveTo(cx + rx * Math.cos(rot), cy + rx * Math.sin(rot));
  g.ellipse(cx, cy, rx, ry, rot, 0, TAU);
  g.closePath();
}

// Polar outline; fn receives the angular distance from the top (0 = stem end, +-PI = bottom).
function polar(g, fn, n = 96) {
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i / n) * TAU;
    let d = a + Math.PI / 2;
    if (d > Math.PI) d -= TAU;
    const rr = fn(d);
    const px = Math.cos(a) * rr;
    const py = Math.sin(a) * rr;
    if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
  }
  g.closePath();
}

function starPath(g, cx, cy, rOut, rIn, n, rot) {
  for (let i = 0; i < n * 2; i++) {
    const a = rot + (i / (n * 2)) * TAU;
    const rr = i % 2 ? rIn : rOut;
    const px = cx + Math.cos(a) * rr;
    const py = cy + Math.sin(a) * rr;
    if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
  }
  g.closePath();
}

// Four-point sparkle (also used per frame for the rare fruit; it allocates nothing).
function sparklePath(g, x, y, s) {
  g.moveTo(x, y - s);
  g.quadraticCurveTo(x, y, x + s, y);
  g.quadraticCurveTo(x, y, x, y + s);
  g.quadraticCurveTo(x, y, x - s, y);
  g.quadraticCurveTo(x, y, x, y - s);
  g.closePath();
}

function stem(g, x0, y0, x1, y1, bend, col = '#6b3f22') {
  g.save();
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(x0, y0);
  g.quadraticCurveTo((x0 + x1) / 2 + bend, (y0 + y1) / 2, x1, y1);
  g.strokeStyle = OUTLINE;
  g.lineWidth = 0.13 + OL * 2;
  g.stroke();
  g.strokeStyle = col;
  g.lineWidth = 0.13;
  g.stroke();
  g.strokeStyle = lighten(col, 0.35, 0.8);
  g.lineWidth = 0.035;
  g.stroke();
  g.restore();
}

function leaf(g, x, y, len, ang, col) {
  g.save();
  g.translate(x, y);
  g.rotate(ang);
  g.beginPath();
  g.moveTo(0, 0);
  g.quadraticCurveTo(len * 0.45, -len * 0.48, len, 0);
  g.quadraticCurveTo(len * 0.55, len * 0.4, 0, 0);
  g.closePath();
  g.lineJoin = 'round';
  g.lineWidth = OL * 2;
  g.strokeStyle = OUTLINE;
  g.stroke();
  const lg = g.createLinearGradient(0, -len * 0.3, 0, len * 0.25);
  lg.addColorStop(0, lighten(col, 0.3));
  lg.addColorStop(1, darken(col, 0.25));
  g.fillStyle = lg;
  g.fill();
  g.beginPath();
  g.moveTo(len * 0.08, 0);
  g.quadraticCurveTo(len * 0.5, -len * 0.06, len * 0.88, 0);
  g.strokeStyle = lighten(col, 0.5, 0.8);
  g.lineWidth = 0.03;
  g.stroke();
  g.restore();
}

function skinGradient(g, skin) {
  const gr = g.createRadialGradient(-0.35, -0.4, 0.05, 0, 0, 1.15);
  gr.addColorStop(0, lighten(skin, 0.4));
  gr.addColorStop(0.45, skin);
  gr.addColorStop(1, darken(skin, 0.28));
  return gr;
}

// Fill the part of `pathFn` that is NOT covered by the same path shifted towards the
// top-left: an even-odd crescent hugging the lower-right edge (cel shadow / rim light).
function edgeCrescent(g, pathFn, dx, dy, color) {
  g.beginPath();
  pathFn(g);
  g.save();
  g.translate(-dx, -dy);
  pathFn(g);
  g.restore();
  g.fillStyle = color;
  g.fill('evenodd');
}

// ---------------------------------------------------------------------------
// Shapes.
// ---------------------------------------------------------------------------

const sunplumPath = (g) => polar(g, (d) => 0.97 - 0.03 * Math.cos(2 * d) - 0.09 * Math.exp((-d * d) / 0.035));
const starPathBody = (g) => polar(g, (d) => 0.82 + 0.18 * Math.cos(5 * d));
const glowPath = (g) => polar(g, (d) => 0.95 + 0.03 * Math.cos(d) - 0.13 * Math.exp((-d * d) / 0.03));
const melonPath = (g) => ell(g, 0, 0, 1, 0.84);

// Moonberry: a bumpy cluster built from overlapping drupelets.
const MOON_DRUPES = (() => {
  const a = [];
  for (let i = 0; i < 8; i++) {
    const ang = (i / 8) * TAU + 0.3;
    a.push([Math.cos(ang) * 0.5, Math.sin(ang) * 0.5 + 0.04, 0.4]);
  }
  a.push([0, 0.04, 0.48]);
  return a;
})();
const moonPath = (g) => { for (const d of MOON_DRUPES) circ(g, d[0], d[1], d[2]); };
const moonFace = (g) => circ(g, 0, 0.03, 0.9);

// Ember Pear: smooth union of a big lower bulb and a smaller upper bulb.
function pearW(y) {
  const k = 14;
  const b = 0.8 * Math.sqrt(Math.max(0, 1 - ((y - 0.22) / 0.74) ** 2));
  const t = 0.47 * Math.sqrt(Math.max(0, 1 - ((y + 0.5) / 0.45) ** 2));
  return Math.max(0, Math.log(Math.exp(k * b) + Math.exp(k * t)) / k - Math.LN2 / k);
}
function pearPath(g) {
  const n = 48;
  const y0 = -0.95;
  const y1 = 0.96;
  for (let i = 0; i <= n; i++) {
    const y = y0 + ((y1 - y0) * i) / n;
    if (i === 0) g.moveTo(pearW(y), y); else g.lineTo(pearW(y), y);
  }
  for (let i = n; i >= 0; i--) {
    const y = y0 + ((y1 - y0) * i) / n;
    g.lineTo(-pearW(y), y);
  }
  g.closePath();
}

// Blush Crescent: an elongated, upward-curving pod.
const CL = 1.18;
function crescC(x) { const u = x / CL; return 0.2 - 0.52 * u * u; }
function crescT(x) { const u = x / CL; return 0.4 * Math.pow(Math.max(0, 1 - u * u), 0.55); }
function crescentPath(g) {
  const n = 40;
  for (let i = 0; i <= n; i++) {
    const x = -CL + (2 * CL * i) / n;
    const y = crescC(x) - crescT(x);
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  }
  for (let i = n; i >= 0; i--) {
    const x = -CL + (2 * CL * i) / n;
    g.lineTo(x, crescC(x) + crescT(x) * 0.92);
  }
  g.closePath();
}

// ---------------------------------------------------------------------------
// Per-fruit styles: body path, optional face path for halves, skin pattern,
// decorations behind/in front, and the cut-face interior (seeds/core/segments).
// ---------------------------------------------------------------------------

const STYLES = {
  sunplum: {
    body: sunplumPath,
    rind: '#ffe7a3',
    pattern(g, f) {
      // Soft seam from the stem dimple plus faint freckles.
      g.beginPath();
      g.moveTo(0, -0.86);
      g.bezierCurveTo(0.26, -0.5, 0.3, 0.2, 0.08, 0.88);
      g.strokeStyle = darken(f.skin, 0.25, 0.5);
      g.lineWidth = 0.05;
      g.stroke();
      const rnd = seeded(11);
      g.fillStyle = lighten(f.skin, 0.55, 0.5);
      g.beginPath();
      for (let i = 0; i < 28; i++) {
        const a = rnd() * TAU;
        const d = Math.sqrt(rnd()) * 0.85;
        circ(g, Math.cos(a) * d, Math.sin(a) * d, 0.014 + rnd() * 0.012);
      }
      g.fill();
    },
    back(g) { stem(g, 0, -0.78, 0.06, -1.16, 0.1); },
    front(g) { leaf(g, 0.04, -1.02, 0.62, -0.45, '#47c95b'); },
    seeds(g, f) {
      // Fibres radiating from a big stone pit.
      g.strokeStyle = lighten(f.flesh, 0.45, 0.6);
      g.lineWidth = 0.025;
      g.beginPath();
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU;
        g.moveTo(Math.cos(a) * 0.33, Math.sin(a) * 0.42);
        g.lineTo(Math.cos(a) * 0.76, Math.sin(a) * 0.76);
      }
      g.stroke();
      const pg = g.createRadialGradient(-0.08, -0.1, 0.02, 0, 0, 0.42);
      pg.addColorStop(0, '#d98a4a');
      pg.addColorStop(1, '#8a3f1c');
      g.beginPath();
      ell(g, 0, 0, 0.27, 0.36);
      g.fillStyle = pg;
      g.fill();
      g.lineWidth = 0.035;
      g.strokeStyle = '#4a1f0c';
      g.stroke();
      g.beginPath();
      g.moveTo(-0.1, -0.22);
      g.quadraticCurveTo(-0.02, 0, -0.1, 0.22);
      g.moveTo(0.1, -0.22);
      g.quadraticCurveTo(0.02, 0, 0.1, 0.22);
      g.strokeStyle = 'rgba(60,20,5,0.45)';
      g.lineWidth = 0.02;
      g.stroke();
    },
  },

  moonberry: {
    body: moonPath,
    face: moonFace,
    rimPath: (g) => circ(g, 0, 0.04, 0.92),
    rind: '#c9a0ff',
    pattern(g, f) {
      // Each drupelet gets its own outline and glint so the cluster reads as bumpy.
      const hi = lighten(f.skin, 0.6, 0.85);
      const lo = lighten(f.skin, 0.6, 0);
      for (const d of MOON_DRUPES) {
        g.beginPath();
        circ(g, d[0], d[1], d[2] - 0.02);
        g.strokeStyle = darken(f.skin, 0.4, 0.55);
        g.lineWidth = 0.035;
        g.stroke();
        const hx = d[0] - d[2] * 0.35;
        const hy = d[1] - d[2] * 0.4;
        const rg = g.createRadialGradient(hx, hy, 0, hx, hy, d[2] * 0.6);
        rg.addColorStop(0, hi);
        rg.addColorStop(1, lo);
        g.fillStyle = rg;
        g.beginPath();
        circ(g, hx, hy, d[2] * 0.6);
        g.fill();
      }
    },
    front(g) {
      // Little star-shaped crown of sepals.
      g.save();
      g.translate(0, -0.84);
      const col = '#3cc46a';
      g.beginPath();
      for (let i = 0; i < 5; i++) {
        const a = -Math.PI / 2 + (i - 2) * 0.55;
        const tx = Math.cos(a) * 0.32;
        const ty = Math.sin(a) * 0.22 + 0.06;
        const sa = a + Math.PI / 2;
        g.moveTo(Math.cos(sa) * 0.07, Math.sin(sa) * 0.07);
        g.lineTo(tx, ty);
        g.lineTo(-Math.cos(sa) * 0.07, -Math.sin(sa) * 0.07);
        g.closePath();
      }
      g.lineJoin = 'round';
      g.lineWidth = OL * 2;
      g.strokeStyle = OUTLINE;
      g.stroke();
      g.fillStyle = col;
      g.fill();
      g.beginPath();
      circ(g, 0, 0, 0.09);
      g.fillStyle = darken(col, 0.2);
      g.fill();
      g.restore();
    },
    seeds(g, f) {
      g.strokeStyle = lighten(f.flesh, 0.5, 0.55);
      g.lineWidth = 0.03;
      g.beginPath();
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU;
        g.moveTo(Math.cos(a) * 0.15, Math.sin(a) * 0.15);
        g.lineTo(Math.cos(a) * 0.74, Math.sin(a) * 0.74);
      }
      g.stroke();
      g.beginPath();
      circ(g, 0, 0, 0.16);
      g.fillStyle = lighten(f.flesh, 0.6);
      g.fill();
      const rnd = seeded(7);
      g.fillStyle = '#4b2370';
      g.beginPath();
      for (let i = 0; i < 26; i++) {
        const a = rnd() * TAU;
        const d = 0.25 + rnd() * 0.48;
        ell(g, Math.cos(a) * d, Math.sin(a) * d, 0.036, 0.022, a);
      }
      g.fill();
    },
  },

  starquince: {
    body: starPathBody,
    rind: '#eef6a8',
    pattern(g, f) {
      // Ridges run into each valley; lobes get a soft highlight.
      g.strokeStyle = darken(f.skin, 0.3, 0.45);
      g.lineWidth = 0.035;
      g.beginPath();
      for (let k = 0; k < 5; k++) {
        const a = -Math.PI / 2 + ((k + 0.5) / 5) * TAU;
        g.moveTo(Math.cos(a) * 0.12, Math.sin(a) * 0.12);
        g.lineTo(Math.cos(a) * 0.66, Math.sin(a) * 0.66);
      }
      g.stroke();
      g.fillStyle = lighten(f.skin, 0.35, 0.3);
      g.beginPath();
      for (let k = 0; k < 5; k++) {
        const a = -Math.PI / 2 + (k / 5) * TAU;
        ell(g, Math.cos(a) * 0.58, Math.sin(a) * 0.58, 0.2, 0.09, a);
      }
      g.fill();
    },
    back(g) { stem(g, 0, -0.9, -0.04, -1.2, -0.06); },
    front(g) { leaf(g, -0.03, -1.08, 0.45, -2.55, '#5bbf3a'); },
    seeds(g, f) {
      g.beginPath();
      starPath(g, 0, 0, 0.44, 0.19, 5, -Math.PI / 2);
      g.fillStyle = lighten(f.flesh, 0.55);
      g.fill();
      g.lineWidth = 0.03;
      g.strokeStyle = darken(f.flesh, 0.18);
      g.stroke();
      g.fillStyle = '#7a4a1e';
      for (let k = 0; k < 5; k++) {
        const a = -Math.PI / 2 + (k / 5) * TAU;
        g.beginPath();
        ell(g, Math.cos(a) * 0.27, Math.sin(a) * 0.27, 0.075, 0.038, a);
        g.fill();
      }
    },
  },

  tigermelon: {
    body: melonPath,
    rind: '#dcffe6',
    rindW: 0.17,
    skinW: 0.09,
    pattern(g, f) {
      // Zig-zag "tiger" bands running pole to pole.
      g.strokeStyle = darken(f.skin, 0.58, 0.92);
      g.lineWidth = 0.11;
      g.lineJoin = 'miter';
      for (let k = -4; k <= 4; k++) {
        const u = k / 4.6;
        g.beginPath();
        for (let i = 0; i <= 16; i++) {
          const y = -0.84 + (1.68 * i) / 16;
          const span = Math.sqrt(Math.max(0, 1 - (y / 0.84) ** 2));
          const x = u * span + (i % 2 ? 1 : -1) * 0.055 * span;
          if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.stroke();
      }
      const rnd = seeded(23);
      g.fillStyle = lighten(f.skin, 0.4, 0.22);
      g.beginPath();
      for (let i = 0; i < 18; i++) {
        const a = rnd() * TAU;
        const d = Math.sqrt(rnd()) * 0.8;
        ell(g, Math.cos(a) * d, Math.sin(a) * d * 0.84, 0.05 + rnd() * 0.05, 0.03 + rnd() * 0.03, rnd() * TAU);
      }
      g.fill();
    },
    back(g) { stem(g, 0, -0.74, 0.04, -0.98, 0.05, '#5b7a2a'); },
    front(g) {
      g.save();
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(0.04, -0.96);
      g.bezierCurveTo(0.3, -1.12, 0.42, -0.92, 0.27, -0.88);
      g.strokeStyle = OUTLINE;
      g.lineWidth = 0.05 + OL * 2;
      g.stroke();
      g.strokeStyle = '#59b844';
      g.lineWidth = 0.05;
      g.stroke();
      g.restore();
    },
    seeds(g) {
      const rings = [[0.5, 12, 0], [0.3, 7, 0.4]];
      for (const ring of rings) {
        for (let i = 0; i < ring[1]; i++) {
          const a = (i / ring[1]) * TAU + ring[2];
          g.save();
          g.translate(Math.cos(a) * ring[0], Math.sin(a) * ring[0] * 0.84);
          g.rotate(a);
          g.beginPath();
          g.moveTo(0.075, 0);
          g.quadraticCurveTo(0, 0.05, -0.05, 0);
          g.quadraticCurveTo(0, -0.05, 0.075, 0);
          g.closePath();
          g.fillStyle = '#1a1220';
          g.fill();
          g.beginPath();
          circ(g, 0.005, -0.012, 0.012);
          g.fillStyle = 'rgba(255,255,255,0.55)';
          g.fill();
          g.restore();
        }
      }
    },
  },

  emberpear: {
    body: pearPath,
    rind: '#ffe9a6',
    spec: [-0.3, 0.02, 0.2, 0.11, -1.1],
    fill(g, f) {
      // Glowing gold shoulders cooling into deep red at the base.
      const lg = g.createLinearGradient(0, -0.95, 0, 0.95);
      lg.addColorStop(0, '#ffd23f');
      lg.addColorStop(0.45, '#ff7a2e');
      lg.addColorStop(1, f.skin);
      return lg;
    },
    skinColor: '#ff7a2e',
    pattern(g) {
      const rnd = seeded(31);
      g.fillStyle = 'rgba(255,230,140,0.45)';
      g.beginPath();
      for (let i = 0; i < 34; i++) {
        const y = -0.85 + rnd() * 1.75;
        const w = pearW(y) * 0.9;
        circ(g, (rnd() * 2 - 1) * w, y, 0.012 + rnd() * 0.012);
      }
      g.fill();
    },
    back(g) { stem(g, 0, -0.84, 0.14, -1.22, 0.08); },
    front(g) { leaf(g, 0.05, -1.02, 0.5, -2.5, '#58c94e'); },
    seeds(g, f) {
      g.beginPath();
      g.moveTo(0, -0.24);
      g.lineTo(0, -0.84);
      g.strokeStyle = darken(f.flesh, 0.14);
      g.lineWidth = 0.035;
      g.stroke();
      g.beginPath();
      ell(g, 0, 0.12, 0.25, 0.36);
      g.fillStyle = darken(f.flesh, 0.06);
      g.fill();
      g.strokeStyle = darken(f.flesh, 0.22);
      g.lineWidth = 0.028;
      g.stroke();
      g.fillStyle = '#5a2c12';
      const seedPos = [[0, -0.06, Math.PI / 2], [-0.1, 0.24, -0.6], [0.1, 0.24, Math.PI + 0.6]];
      for (const s of seedPos) {
        g.save();
        g.translate(s[0], s[1]);
        g.rotate(s[2]);
        g.beginPath();
        g.moveTo(0.08, 0);
        g.quadraticCurveTo(0, 0.045, -0.05, 0);
        g.quadraticCurveTo(0, -0.045, 0.08, 0);
        g.closePath();
        g.fill();
        g.restore();
      }
    },
  },

  blushcrescent: {
    body: crescentPath,
    spec: [-0.3, -0.08, 0.26, 0.06, -0.3],
    pattern(g, f) {
      // Lengthwise ridges follow the curve of the pod.
      g.strokeStyle = lighten(f.skin, 0.35, 0.45);
      g.lineWidth = 0.03;
      for (const k of [-0.5, 0.05, 0.55]) {
        g.beginPath();
        for (let i = 0; i <= 30; i++) {
          const x = -CL * 0.92 + (CL * 1.84 * i) / 30;
          const y = crescC(x) + k * crescT(x);
          if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.stroke();
      }
    },
    back(g) { stem(g, -1.1, -0.3, -1.34, -0.54, -0.04, '#5aa83a'); },
    front(g) {
      g.beginPath();
      circ(g, 1.15, -0.31, 0.07);
      g.lineWidth = OL * 1.5;
      g.strokeStyle = OUTLINE;
      g.stroke();
      g.fillStyle = '#4a2a1a';
      g.fill();
    },
    seeds(g, f) {
      g.beginPath();
      for (let i = 0; i <= 30; i++) {
        const x = -CL * 0.95 + (CL * 1.9 * i) / 30;
        if (i === 0) g.moveTo(x, crescC(x)); else g.lineTo(x, crescC(x));
      }
      g.strokeStyle = lighten(f.flesh, 0.5, 0.8);
      g.lineWidth = 0.17;
      g.lineCap = 'round';
      g.stroke();
      g.fillStyle = '#6b3a2a';
      g.beginPath();
      for (let i = 0; i <= 10; i++) {
        const x = -0.86 + (1.72 * i) / 10;
        circ(g, x, crescC(x), 0.032);
      }
      g.fill();
    },
  },

  glowfruit: {
    body: glowPath,
    glow: true,
    rind: '#fff6c4',
    pattern(g, f) {
      g.strokeStyle = darken(f.skin, 0.22, 0.35);
      g.lineWidth = 0.03;
      g.beginPath();
      for (let k = -2; k <= 2; k++) {
        if (k === 0) continue;
        g.moveTo(k * 0.1, -0.78);
        g.bezierCurveTo(k * 0.42, -0.4, k * 0.42, 0.45, k * 0.12, 0.9);
      }
      g.stroke();
      const rnd = seeded(5);
      g.fillStyle = 'rgba(255,255,240,0.75)';
      g.beginPath();
      for (let i = 0; i < 22; i++) {
        const a = rnd() * TAU;
        const d = Math.sqrt(rnd()) * 0.85;
        circ(g, Math.cos(a) * d, Math.sin(a) * d, 0.01 + rnd() * 0.014);
      }
      g.fill();
    },
    back(g) { stem(g, 0, -0.74, 0.03, -1.12, 0.06); },
    front(g) {
      leaf(g, 0.03, -1.0, 0.5, -0.6, '#8fdc4a');
      g.save();
      g.beginPath();
      sparklePath(g, 0.9, -0.8, 0.17);
      sparklePath(g, -0.94, 0.18, 0.12);
      sparklePath(g, 0.72, 0.8, 0.1);
      g.lineJoin = 'round';
      g.lineWidth = 0.05;
      g.strokeStyle = '#c98a00';
      g.stroke();
      g.fillStyle = '#fffdf0';
      g.fill();
      g.restore();
    },
    seeds(g, f) {
      // Radial honey segments with a bright star core.
      g.strokeStyle = darken(f.flesh, 0.2);
      g.lineWidth = 0.028;
      g.beginPath();
      for (let i = 0; i < 10; i++) {
        const a = (i / 10) * TAU;
        g.moveTo(Math.cos(a) * 0.1, Math.sin(a) * 0.1);
        g.lineTo(Math.cos(a) * 0.76, Math.sin(a) * 0.76);
      }
      g.stroke();
      g.beginPath();
      sparklePath(g, 0, 0, 0.2);
      g.fillStyle = '#ffffff';
      g.fill();
      const rnd = seeded(9);
      g.fillStyle = 'rgba(255,255,255,0.8)';
      g.beginPath();
      for (let i = 0; i < 18; i++) {
        const a = rnd() * TAU;
        const d = 0.2 + rnd() * 0.55;
        circ(g, Math.cos(a) * d, Math.sin(a) * d, 0.012 + rnd() * 0.01);
      }
      g.fill();
    },
  },
};

const styleOf = (f) => STYLES[f.id] || STYLES.sunplum;

// ---------------------------------------------------------------------------
// Sprite rendering (runs once per fruit/bucket; shadowBlur is fine here).
// ---------------------------------------------------------------------------

function renderWhole(g, f, st, px) {
  const body = st.body;
  if (st.glow) {
    // Golden aura so the rare fruit is spotted instantly.
    g.save();
    g.shadowColor = 'rgba(255,205,60,0.95)';
    g.shadowBlur = px * 0.45;
    g.beginPath();
    body(g);
    g.fillStyle = OUTLINE;
    g.fill();
    g.fill();
    g.restore();
  }
  if (st.back) st.back(g, f);

  // Soft drop shadow lifts the fruit off the background.
  g.save();
  g.shadowColor = 'rgba(0,0,0,0.5)';
  g.shadowBlur = px * 0.2;
  g.shadowOffsetY = px * 0.07;
  g.beginPath();
  body(g);
  g.fillStyle = OUTLINE;
  g.fill();
  g.restore();

  // Bold outline: stroked first so the skin fill covers its inner half.
  g.beginPath();
  body(g);
  g.lineJoin = 'round';
  g.lineWidth = OL * 2;
  g.strokeStyle = OUTLINE;
  g.stroke();
  g.fillStyle = st.fill ? st.fill(g, f) : skinGradient(g, f.skin);
  g.fill();

  g.save();
  g.beginPath();
  body(g);
  g.clip();
  if (st.pattern) st.pattern(g, f);
  const rim = st.rimPath || body;
  edgeCrescent(g, rim, 0.26, 0.3, 'rgba(25,0,45,0.28)');
  edgeCrescent(g, rim, 0.07, 0.08, lighten(st.skinColor || f.skin, 0.6, 0.7));
  const sh = g.createRadialGradient(-0.3, -0.35, 0.1, -0.1, -0.1, 1.35);
  sh.addColorStop(0, 'rgba(255,255,255,0.18)');
  sh.addColorStop(0.5, 'rgba(255,255,255,0)');
  sh.addColorStop(1, 'rgba(0,0,0,0.3)');
  g.fillStyle = sh;
  g.fillRect(-2, -2, 4, 4);
  const sp = st.spec || [-0.36, -0.42, 0.24, 0.12, -0.6];
  g.beginPath();
  ell(g, sp[0], sp[1], sp[2], sp[3], sp[4]);
  g.fillStyle = 'rgba(255,255,255,0.72)';
  g.fill();
  g.beginPath();
  circ(g, sp[0] - sp[2] * 0.9, sp[1] + sp[2] * 0.95, sp[3] * 0.38);
  g.fillStyle = 'rgba(255,255,255,0.55)';
  g.fill();
  g.restore();

  if (st.front) st.front(g, f);
}

function renderHalf(g, f, st, px, side) {
  const face = st.face || st.body;
  g.save();
  // Keep only the local +y (side = 1) or -y (side = -1) half-plane.
  g.beginPath();
  g.rect(-3, side > 0 ? 0 : -3, 6, 3);
  g.clip();

  if (st.back) st.back(g, f);

  g.save();
  g.shadowColor = 'rgba(0,0,0,0.5)';
  g.shadowBlur = px * 0.2;
  g.shadowOffsetY = px * 0.07;
  g.beginPath();
  face(g);
  g.fillStyle = OUTLINE;
  g.fill();
  g.restore();

  g.beginPath();
  face(g);
  g.lineJoin = 'round';
  g.lineWidth = OL * 2;
  g.strokeStyle = OUTLINE;
  g.stroke();

  // Cut face: juicy flesh, interior pattern, then rind and skin rings around the edge.
  g.save();
  g.beginPath();
  face(g);
  g.clip();
  const fg = g.createRadialGradient(0, 0, 0.05, 0, 0, 1.1);
  fg.addColorStop(0, lighten(f.flesh, 0.45));
  fg.addColorStop(0.6, f.flesh);
  fg.addColorStop(1, darken(f.flesh, 0.12));
  g.fillStyle = fg;
  g.fillRect(-2, -2, 4, 4);
  if (st.seeds) st.seeds(g, f, side);
  const rw = st.rindW || 0.11;
  const sw = st.skinW || 0.1;
  // Strokes are centred on the outline, so inside the clip only the inner half shows.
  g.beginPath();
  face(g);
  g.lineJoin = 'round';
  g.lineWidth = 2 * (rw + sw);
  g.strokeStyle = st.rind || lighten(f.skin, 0.6);
  g.stroke();
  g.lineWidth = 2 * sw;
  g.strokeStyle = st.fill ? st.fill(g, f) : darken(f.skin, 0.05);
  g.stroke();
  // Dark edge exactly on the cut line, then a bright wet sheen just inside it.
  const e = OL * 1.2;
  g.fillStyle = OUTLINE;
  g.fillRect(-3, side > 0 ? 0 : -e, 6, e);
  g.fillStyle = 'rgba(255,255,255,0.5)';
  g.fillRect(-3, side > 0 ? e : -e - 0.06, 6, 0.06);
  g.restore();

  if (st.front) st.front(g, f);
  g.restore();
}

function makeSprite(rb, draw) {
  const px = rb * spriteScale(); // device pixels per unit
  const size = Math.ceil(2 * EXT * px);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d');
  g.translate(size / 2, size / 2);
  g.scale(px, px);
  draw(g, px);
  return { canvas, half: size / 2 / px };
}

const fruitCache = new Map(); // id -> Map(bucket -> { b, whole, plus, minus })

function entryFor(f, r) {
  const b = Math.max(8, Math.round(r / BUCKET) * BUCKET);
  let m = fruitCache.get(f.id);
  if (!m) { m = new Map(); fruitCache.set(f.id, m); }
  let e = m.get(b);
  if (!e) {
    if (m.size >= MAX_BUCKETS) m.clear();
    e = { b, whole: null, plus: null, minus: null };
    m.set(b, e);
  }
  return e;
}

function blit(g, sp, x, y, r, angle) {
  const h = sp.half * r;
  g.save();
  g.translate(x, y);
  if (angle) g.rotate(angle);
  g.drawImage(sp.canvas, -h, -h, 2 * h, 2 * h);
  g.restore();
}

function nowSeconds() {
  return (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
}

// Live twinkle on the rare fruit: two path-only sparkles, no allocation.
function twinkle(g, x, y, r) {
  const t = nowSeconds();
  g.save();
  g.fillStyle = '#fffbe6';
  for (let i = 0; i < 2; i++) {
    const p = 0.5 + 0.5 * Math.sin(t * 4.2 + i * 2.4);
    const a = t * 0.9 + i * Math.PI;
    g.globalAlpha = 0.35 + 0.65 * p;
    g.beginPath();
    sparklePath(g, x + Math.cos(a) * r * 1.08, y + Math.sin(a) * r * 0.98, r * (0.1 + 0.16 * p));
    g.fill();
  }
  g.restore();
}

/** Whole fruit centred at (x, y), radius r (CSS px), rotated by `angle` (radians). */
export function drawFruit(g, fruit, x, y, r, angle = 0) {
  if (!(r > 0)) return;
  const f = resolveFruit(fruit);
  const e = entryFor(f, r);
  if (!e.whole) e.whole = makeSprite(e.b, (c, px) => renderWhole(c, f, styleOf(f), px));
  blit(g, e.whole, x, y, r, angle);
  if (f.rare) twinkle(g, x, y, r);
}

/**
 * One half of a cut fruit. The cut runs along the fruit's local x-axis (rotated by `angle`);
 * side = +1 draws the local +y half, side = -1 the other. (x, y) is the original fruit centre.
 */
export function drawHalf(g, fruit, x, y, r, angle = 0, side = 1) {
  if (!(r > 0)) return;
  const f = resolveFruit(fruit);
  const e = entryFor(f, r);
  const s = side < 0 ? -1 : 1;
  if (s > 0) {
    if (!e.plus) e.plus = makeSprite(e.b, (c, px) => renderHalf(c, f, styleOf(f), px, 1));
    blit(g, e.plus, x, y, r, angle);
  } else {
    if (!e.minus) e.minus = makeSprite(e.b, (c, px) => renderHalf(c, f, styleOf(f), px, -1));
    blit(g, e.minus, x, y, r, angle);
  }
}

// ---------------------------------------------------------------------------
// Glow sprites (small radial gradients, cached once, tinted via globalAlpha per frame).
// ---------------------------------------------------------------------------

const glowCache = {};
const GLOW_STOPS = {
  danger: [[0, 'rgba(255,70,30,0.85)'], [0.4, 'rgba(255,40,15,0.35)'], [1, 'rgba(255,20,0,0)']],
  fire: [[0, 'rgba(255,250,210,1)'], [0.25, 'rgba(255,180,50,0.75)'], [1, 'rgba(255,80,0,0)']],
  firefly: [[0, 'rgba(245,255,170,1)'], [0.3, 'rgba(200,255,100,0.4)'], [1, 'rgba(160,255,80,0)']],
};

function glowSprite(kind) {
  let c = glowCache[kind];
  if (c) return c;
  c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (const s of GLOW_STOPS[kind]) gr.addColorStop(s[0], s[1]);
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  glowCache[kind] = c;
  return c;
}

// ---------------------------------------------------------------------------
// Bomb: "Cinder Mine" - a spiked charcoal orb with a red-hot seam and a rope fuse.
// ---------------------------------------------------------------------------

const FUSE_X = 0.44;
const FUSE_Y = -1.3;
const BOMB_R = 0.86;

function renderBomb(g, px) {
  const bodyPath = (c) => circ(c, 0, 0, BOMB_R);

  // Red danger aura baked under the silhouette.
  g.save();
  g.shadowColor = 'rgba(255,40,20,0.9)';
  g.shadowBlur = px * 0.35;
  g.beginPath();
  bodyPath(g);
  g.fillStyle = OUTLINE;
  g.fill();
  g.restore();

  // Fuse rope (drawn before the cap so it emerges from it).
  g.save();
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(0, -0.95);
  g.bezierCurveTo(0, -1.22, 0.22, -1.12, FUSE_X, FUSE_Y);
  g.strokeStyle = OUTLINE;
  g.lineWidth = 0.1 + OL * 2;
  g.stroke();
  g.strokeStyle = '#c9a36b';
  g.lineWidth = 0.1;
  g.stroke();
  g.setLineDash([0.05, 0.05]);
  g.strokeStyle = 'rgba(90,60,30,0.6)';
  g.lineWidth = 0.1;
  g.stroke();
  g.restore();
  g.beginPath();
  circ(g, FUSE_X, FUSE_Y, 0.05);
  g.fillStyle = '#7a1a0a';
  g.fill();

  // Stubby spikes.
  g.save();
  g.lineJoin = 'round';
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + Math.PI / 8;
    g.moveTo(Math.cos(a - 0.17) * 0.78, Math.sin(a - 0.17) * 0.78);
    g.lineTo(Math.cos(a) * 1.13, Math.sin(a) * 1.13);
    g.lineTo(Math.cos(a + 0.17) * 0.78, Math.sin(a + 0.17) * 0.78);
    g.closePath();
  }
  g.lineWidth = OL * 2;
  g.strokeStyle = OUTLINE;
  g.stroke();
  const spg = g.createRadialGradient(-0.3, -0.35, 0.1, 0, 0, 1.15);
  spg.addColorStop(0, '#6d6478');
  spg.addColorStop(1, '#231d2b');
  g.fillStyle = spg;
  g.fill();
  g.restore();

  // Body.
  g.beginPath();
  bodyPath(g);
  g.lineWidth = OL * 2;
  g.strokeStyle = OUTLINE;
  g.stroke();
  const bg = g.createRadialGradient(-0.32, -0.38, 0.05, 0, 0, 0.95);
  bg.addColorStop(0, '#5d5469');
  bg.addColorStop(0.5, '#2b2434');
  bg.addColorStop(1, '#120d18');
  g.fillStyle = bg;
  g.fill();

  g.save();
  g.beginPath();
  bodyPath(g);
  g.clip();
  // Equator band, curved to read as wrapping round a sphere.
  g.beginPath();
  g.ellipse(0, -0.15, 0.9, 0.22, 0, Math.PI, 0, true);
  g.ellipse(0, 0.15, 0.9, 0.22, 0, 0, Math.PI, false);
  g.closePath();
  g.fillStyle = '#1b1622';
  g.fill();
  g.lineWidth = 0.03;
  g.strokeStyle = '#4b4357';
  g.stroke();
  // Red-hot seam glowing along the band.
  g.save();
  g.shadowColor = 'rgba(255,60,20,1)';
  g.shadowBlur = px * 0.18;
  g.beginPath();
  g.ellipse(0, 0, 0.9, 0.22, 0, Math.PI, 0, true);
  g.strokeStyle = '#ff4a1c';
  g.lineWidth = 0.075;
  g.stroke();
  g.restore();
  g.beginPath();
  g.ellipse(0, 0, 0.9, 0.22, 0, Math.PI, 0, true);
  g.strokeStyle = '#ffd27a';
  g.lineWidth = 0.025;
  g.stroke();
  // Rivets above and below the seam.
  g.fillStyle = '#8a8096';
  g.beginPath();
  for (let i = -3; i <= 3; i++) {
    const x = i * 0.22;
    const yb = 0.22 * Math.sqrt(Math.max(0, 1 - (x / 0.9) ** 2));
    circ(g, x, yb - 0.1, 0.028);
    circ(g, x, yb + 0.1, 0.028);
  }
  g.fill();
  // Cel shadow, red rim light and a cold specular glint.
  edgeCrescent(g, bodyPath, 0.24, 0.28, 'rgba(0,0,0,0.35)');
  edgeCrescent(g, bodyPath, 0.07, 0.08, 'rgba(255,80,50,0.6)');
  g.beginPath();
  ell(g, -0.32, -0.4, 0.2, 0.1, -0.6);
  g.fillStyle = 'rgba(220,225,255,0.5)';
  g.fill();
  g.restore();

  // Metal cap where the fuse enters.
  g.beginPath();
  g.moveTo(-0.17, -0.8);
  g.lineTo(-0.15, -0.99);
  g.lineTo(0.15, -0.99);
  g.lineTo(0.17, -0.8);
  g.closePath();
  g.lineJoin = 'round';
  g.lineWidth = OL * 2;
  g.strokeStyle = OUTLINE;
  g.stroke();
  const cg = g.createLinearGradient(-0.17, 0, 0.17, 0);
  cg.addColorStop(0, '#9a90a6');
  cg.addColorStop(0.5, '#5a5266');
  cg.addColorStop(1, '#2c2634');
  g.fillStyle = cg;
  g.fill();
}

const bombCache = new Map(); // bucket -> sprite

function bombSprite(r) {
  const b = Math.max(8, Math.round(r / BUCKET) * BUCKET);
  let sp = bombCache.get(b);
  if (!sp) {
    if (bombCache.size >= MAX_BUCKETS) bombCache.clear();
    sp = makeSprite(b, renderBomb);
    bombCache.set(b, sp);
  }
  return sp;
}

/** Bomb centred at (x, y), radius r, rotated by `angle`; t = seconds for the fuse/glow animation. */
export function drawBomb(g, x, y, r, angle = 0, t = 0) {
  if (!(r > 0)) return;
  const sp = bombSprite(r);
  const pulse = 0.5 + 0.5 * Math.sin(t * 7);

  g.save();
  g.translate(x, y);
  // Pulsing warning halo.
  const gr = r * (1.85 + 0.3 * pulse);
  g.globalAlpha = 0.3 + 0.35 * pulse;
  g.drawImage(glowSprite('danger'), -gr, -gr, gr * 2, gr * 2);
  g.globalAlpha = 1;
  if (angle) g.rotate(angle);
  const h = sp.half * r;
  g.drawImage(sp.canvas, -h, -h, 2 * h, 2 * h);
  g.restore();

  // Burning fuse tip, drawn upright in world space so sparks always spray upwards.
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const fx = x + (ca * FUSE_X - sa * FUSE_Y) * r;
  const fy = y + (sa * FUSE_X + ca * FUSE_Y) * r;
  const fl = 0.78 + 0.22 * Math.sin(t * 31) * Math.sin(t * 17 + 1);

  g.save();
  g.globalCompositeOperation = 'lighter';
  const fr = r * 0.6 * fl;
  g.drawImage(glowSprite('fire'), fx - fr, fy - fr, fr * 2, fr * 2);
  g.strokeStyle = '#ffe28a';
  g.lineWidth = Math.max(1.5, r * 0.035);
  g.lineCap = 'round';
  g.beginPath();
  const frame = Math.floor(t * 18);
  for (let i = 0; i < 6; i++) {
    const r1 = hash(frame + i * 7.13);
    const r2 = hash(frame * 1.7 + i * 3.71);
    const a = -Math.PI / 2 + (r1 - 0.5) * 2.8;
    const d0 = r * 0.08;
    const d1 = r * (0.2 + 0.32 * r2);
    g.moveTo(fx + Math.cos(a) * d0, fy + Math.sin(a) * d0);
    g.lineTo(fx + Math.cos(a) * d1, fy + Math.sin(a) * d1);
  }
  g.stroke();
  g.globalCompositeOperation = 'source-over';
  g.fillStyle = '#fff8d8';
  g.beginPath();
  g.arc(fx, fy, Math.max(2, r * 0.075 * fl), 0, TAU);
  g.fill();
  g.restore();
}

// ---------------------------------------------------------------------------
// Background: moonlit dusk orchard on rolling hills.
// ---------------------------------------------------------------------------

let bgCache = null;   // { canvas, w, h, scale }
let cloudCanvas = null;
let fireflies = null; // Float32Array, 6 numbers per firefly
const FIREFLY_COUNT = 16;

function ridgeY(x, w, base, amp, f1, f2, p1, p2) {
  const u = x / w;
  return base + amp * (Math.sin(u * f1 + p1) * 0.6 + Math.sin(u * f2 + p2) * 0.4);
}

function drawTree(g, x, gy, s, col, fruitCol, rnd) {
  g.fillStyle = col;
  g.fillRect(x - s * 0.06, gy - s * 0.55, s * 0.12, s * 0.6);
  g.beginPath();
  circ(g, x, gy - s * 0.78, s * 0.38);
  circ(g, x - s * 0.3, gy - s * 0.62, s * 0.28);
  circ(g, x + s * 0.3, gy - s * 0.64, s * 0.3);
  circ(g, x + s * 0.05, gy - s * 1.04, s * 0.27);
  g.fill();
  if (fruitCol) {
    g.fillStyle = fruitCol;
    g.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = rnd() * TAU;
      const d = rnd() * s * 0.42;
      circ(g, x + Math.cos(a) * d, gy - s * 0.78 + Math.sin(a) * d * 0.8, s * 0.04);
    }
    g.fill();
  }
}

function buildBackground(w, h, scale) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const g = canvas.getContext('2d');
  g.scale(scale, scale);
  const rnd = seeded(1234);
  const m = Math.min(w, h);

  // Sky: deep navy overhead, a muted violet band low down.
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#070b1f');
  sky.addColorStop(0.38, '#13204a');
  sky.addColorStop(0.62, '#2a2c5e');
  sky.addColorStop(0.72, '#45386a');
  sky.addColorStop(0.82, '#1f2048');
  sky.addColorStop(1, '#0a0d1e');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);

  // Faint warm afterglow near the horizon.
  const glow = g.createRadialGradient(w * 0.3, h * 0.74, 0, w * 0.3, h * 0.74, Math.max(w, h) * 0.6);
  glow.addColorStop(0, 'rgba(255,140,120,0.16)');
  glow.addColorStop(1, 'rgba(255,140,120,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, w, h);

  // Stars.
  const starCount = Math.min(220, Math.round((w * h) / 9000));
  for (let i = 0; i < starCount; i++) {
    const sx = rnd() * w;
    const sy = Math.pow(rnd(), 1.4) * h * 0.62;
    const a = 0.2 + rnd() * 0.6;
    const sr = 0.5 + rnd() * 1.1;
    g.fillStyle = `rgba(230,235,255,${a.toFixed(2)})`;
    g.beginPath();
    g.arc(sx, sy, sr, 0, TAU);
    g.fill();
  }

  // Moon with a broad soft halo.
  const mx = w * 0.8;
  const my = h * 0.2;
  const mr = m * 0.075;
  const halo = g.createRadialGradient(mx, my, mr * 0.8, mx, my, mr * 4.5);
  halo.addColorStop(0, 'rgba(210,220,255,0.2)');
  halo.addColorStop(1, 'rgba(210,220,255,0)');
  g.fillStyle = halo;
  g.fillRect(mx - mr * 5, my - mr * 5, mr * 10, mr * 10);
  const md = g.createRadialGradient(mx - mr * 0.3, my - mr * 0.3, mr * 0.1, mx, my, mr);
  md.addColorStop(0, '#f6f1dc');
  md.addColorStop(1, '#c9cde6');
  g.globalAlpha = 0.85;
  g.fillStyle = md;
  g.beginPath();
  g.arc(mx, my, mr, 0, TAU);
  g.fill();
  g.fillStyle = 'rgba(140,150,195,0.3)';
  g.beginPath();
  circ(g, mx - mr * 0.3, my + mr * 0.15, mr * 0.2);
  circ(g, mx + mr * 0.35, my - mr * 0.25, mr * 0.13);
  circ(g, mx + mr * 0.15, my + mr * 0.45, mr * 0.1);
  g.fill();
  g.globalAlpha = 1;

  // Rolling hill layers, far to near, with orchard tree silhouettes.
  const layers = [
    { base: 0.66, amp: 0.04, f1: 5.1, f2: 11.3, p1: 0.4, p2: 1.9, col: '#1e2350', trees: 0, size: 0 },
    { base: 0.73, amp: 0.035, f1: 4.3, f2: 9.7, p1: 2.2, p2: 0.7, col: '#151a3e', trees: 9, size: 0.055, fruit: null },
    { base: 0.84, amp: 0.03, f1: 3.6, f2: 8.1, p1: 1.1, p2: 2.8, col: '#0b0f26', trees: 6, size: 0.085, fruit: 'rgba(255,170,90,0.32)' },
  ];
  for (let li = 0; li < layers.length; li++) {
    const L = layers[li];
    const base = L.base * h;
    const amp = L.amp * h;
    g.fillStyle = L.col;
    g.beginPath();
    g.moveTo(0, h);
    const steps = 60;
    for (let i = 0; i <= steps; i++) {
      const x = (w * i) / steps;
      g.lineTo(x, ridgeY(x, w, base, amp, L.f1, L.f2, L.p1, L.p2));
    }
    g.lineTo(w, h);
    g.closePath();
    g.fill();
    for (let i = 0; i < L.trees; i++) {
      const tx = ((i + 0.2 + rnd() * 0.6) / L.trees) * w;
      const gy = ridgeY(tx, w, base, amp, L.f1, L.f2, L.p1, L.p2) + 2;
      drawTree(g, tx, gy, L.size * h * (0.8 + rnd() * 0.4), L.col, L.fruit, rnd);
    }
    // Mist between layers adds depth without adding contrast.
    if (li < layers.length - 1) {
      const my0 = base - amp * 2;
      const my1 = layers[li + 1].base * h + amp;
      const mist = g.createLinearGradient(0, my0, 0, my1);
      mist.addColorStop(0, 'rgba(120,110,190,0)');
      mist.addColorStop(0.6, 'rgba(120,110,190,0.12)');
      mist.addColorStop(1, 'rgba(120,110,190,0)');
      g.fillStyle = mist;
      g.fillRect(0, my0, w, my1 - my0);
    }
  }

  // Darker launch zone at the bottom, plus a vignette to frame the play area.
  const low = g.createLinearGradient(0, h * 0.85, 0, h);
  low.addColorStop(0, 'rgba(4,5,14,0)');
  low.addColorStop(1, 'rgba(4,5,14,0.6)');
  g.fillStyle = low;
  g.fillRect(0, h * 0.85, w, h * 0.15);
  const vig = g.createRadialGradient(w / 2, h * 0.45, m * 0.3, w / 2, h * 0.45, Math.max(w, h) * 0.78);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(0,0,0,0.45)');
  g.fillStyle = vig;
  g.fillRect(0, 0, w, h);

  return { canvas, w, h, scale };
}

function getCloud() {
  if (cloudCanvas) return cloudCanvas;
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = 96;
  const g = c.getContext('2d');
  const rnd = seeded(77);
  for (let i = 0; i < 9; i++) {
    const cx = 50 + rnd() * 220;
    const cy = 48 + (rnd() - 0.5) * 22;
    const cr = 22 + rnd() * 26;
    const gr = g.createRadialGradient(cx, cy, 0, cx, cy, cr);
    gr.addColorStop(0, 'rgba(190,185,255,0.55)');
    gr.addColorStop(1, 'rgba(190,185,255,0)');
    g.fillStyle = gr;
    g.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);
  }
  cloudCanvas = c;
  return c;
}

function getFireflies() {
  if (fireflies) return fireflies;
  const rnd = seeded(4242);
  fireflies = new Float32Array(FIREFLY_COUNT * 6);
  for (let i = 0; i < FIREFLY_COUNT; i++) {
    const o = i * 6;
    fireflies[o] = rnd();                // base x (fraction of width)
    fireflies[o + 1] = 0.55 + rnd() * 0.4; // base y (fraction of height)
    fireflies[o + 2] = 0.15 + rnd() * 0.35; // wander speed
    fireflies[o + 3] = rnd() * TAU;        // phase
    fireflies[o + 4] = 1.2 + rnd() * 2.2;  // blink speed
    fireflies[o + 5] = 0.7 + rnd() * 0.6;  // size factor
  }
  return fireflies;
}

/** Full-screen background (w x h CSS px); t = seconds for clouds and fireflies. */
export function drawBackground(g, w, h, t = 0) {
  if (!(w > 0 && h > 0)) return;
  const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
  const scale = Math.min(2, Math.max(1, dpr));
  if (!bgCache || bgCache.w !== w || bgCache.h !== h || bgCache.scale !== scale) {
    bgCache = buildBackground(w, h, scale);
  }

  g.save();
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.drawImage(bgCache.canvas, 0, 0, w, h);

  // Slow clouds drifting across the upper sky (wrap around).
  const cloud = getCloud();
  for (let i = 0; i < 3; i++) {
    const cw = w * (0.32 + 0.1 * i);
    const ch = cw * 0.3;
    const speed = w * (0.006 + 0.004 * i);
    const span = w + cw;
    const cx = ((t * speed + i * w * 0.47) % span + span) % span - cw;
    g.globalAlpha = 0.1 + 0.04 * i;
    g.drawImage(cloud, cx, h * (0.08 + 0.12 * i), cw, ch);
  }

  // Fireflies drifting over the orchard.
  const ff = getFireflies();
  const glow = glowSprite('firefly');
  const m = Math.min(w, h);
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < FIREFLY_COUNT; i++) {
    const o = i * 6;
    const sp = ff[o + 2];
    const ph = ff[o + 3];
    const fx = ff[o] * w + Math.sin(t * sp + ph) * w * 0.05 + Math.sin(t * sp * 2.3 + ph * 1.7) * w * 0.015;
    const fy = ff[o + 1] * h + Math.cos(t * sp * 1.3 + ph) * h * 0.04;
    const blink = 0.5 + 0.5 * Math.sin(t * ff[o + 4] + ph * 3);
    const s = m * 0.02 * ff[o + 5] * (0.6 + 0.4 * blink);
    g.globalAlpha = 0.15 + 0.65 * blink * blink;
    g.drawImage(glow, fx - s, fy - s, s * 2, s * 2);
  }
  g.restore();
}

// ---------------------------------------------------------------------------
// Optional helpers.
// ---------------------------------------------------------------------------

/** Pre-render every fruit (whole + both halves) and the bomb for a base radius, to avoid first-spawn hitches. */
export function prewarmArt(baseRadius) {
  if (!(baseRadius > 0) || typeof document === 'undefined') return;
  for (const f of FRUITS) {
    const r = baseRadius * f.size;
    const e = entryFor(f, r);
    const st = styleOf(f);
    if (!e.whole) e.whole = makeSprite(e.b, (c, px) => renderWhole(c, f, st, px));
    if (!e.plus) e.plus = makeSprite(e.b, (c, px) => renderHalf(c, f, st, px, 1));
    if (!e.minus) e.minus = makeSprite(e.b, (c, px) => renderHalf(c, f, st, px, -1));
  }
  bombSprite(baseRadius);
  glowSprite('danger');
  glowSprite('fire');
  glowSprite('firefly');
}

/** Drop all cached sprites (e.g. when leaving the game). */
export function clearArtCache() {
  fruitCache.clear();
  bombCache.clear();
  bgCache = null;
}
