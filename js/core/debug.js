// "D" debug overlay: camera feed with raw + smoothed landmarks, FPS, pinch values,
// plus a panel of live tuning sliders (saved to prefs).

import { savePrefs } from './settings.js';
import { HAND_COLORS } from './cursors.js';

const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];

export class DebugOverlay {
  constructor(app) {
    this.app = app;
    this.enabled = false;
    this.panel = this._buildPanel();
  }

  toggle(force) {
    this.enabled = force ?? !this.enabled;
    this.panel.hidden = !this.enabled;
    if (this.enabled) this._syncPanel();
  }

  // ---------- tuning panel ----------
  _buildPanel() {
    const p = document.getElementById('debugPanel');
    const { prefs } = this.app;
    const rows = [
      ['Smoothing: min cutoff', 'filter.minCutoff', 0.05, 5, 0.05, 'Lower = steadier but laggier when slow'],
      ['Smoothing: beta', 'filter.beta', 0, 30, 0.5, 'Higher = less lag on fast moves'],
      ['Detection confidence', 'detect.minHandDetectionConfidence', 0.1, 0.9, 0.05, 'Lower finds hands in dim light (more false hands)'],
      ['Presence confidence', 'detect.minHandPresenceConfidence', 0.1, 0.9, 0.05, ''],
      ['Tracking confidence', 'detect.minTrackingConfidence', 0.1, 0.9, 0.05, ''],
      ['Zoom (centre crop)', 'zoom', 1, 2.5, 0.25, 'Raise if hands are lost when standing far away'],
      ['Prediction (ms)', 'predictMs', 0, 150, 10, 'Look-ahead for fast swipes in games; raise to hide lag (e.g. relay), lower if trails overshoot'],
      ['Default pinch ON <', 'pinchDefault.on', 0.05, 1, 0.01, 'Used until pinch calibration exists'],
      ['Default pinch OFF >', 'pinchDefault.off', 0.05, 1.2, 0.01, ''],
    ];
    p.innerHTML = '<h3>Tracking tuning</h3>';
    this._inputs = [];
    for (const [label, path, min, max, step, hint] of rows) {
      const row = document.createElement('label');
      row.className = 'dbg-row';
      row.title = hint;
      row.innerHTML = `<span>${label} <b></b></span><input type="range" min="${min}" max="${max}" step="${step}">`;
      const input = row.querySelector('input');
      const out = row.querySelector('b');
      input.addEventListener('input', () => {
        setPath(prefs, path, parseFloat(input.value));
        out.textContent = input.value;
        this._applyPref(path);
        savePrefs();
      });
      this._inputs.push({ input, out, path });
      p.appendChild(row);
    }
    const checks = [['Low-light boost', 'lowLightBoost'], ['Large camera view', 'debugLargeFeed']];
    for (const [label, path] of checks) {
      const row = document.createElement('label');
      row.className = 'dbg-row dbg-check';
      row.innerHTML = `<input type="checkbox"> <span>${label}</span>`;
      const input = row.querySelector('input');
      input.addEventListener('change', () => {
        setPath(prefs, path, input.checked);
        this._applyPref(path);
        savePrefs();
      });
      this._inputs.push({ input, path, check: true });
      p.appendChild(row);
    }
    const reset = document.createElement('button');
    reset.textContent = 'Reset smoothing';
    reset.addEventListener('click', () => {
      Object.assign(prefs.filter, { minCutoff: 1.2, beta: 4, dCutoff: 1 });
      savePrefs(); this._syncPanel();
    });
    p.appendChild(reset);
    return p;
  }

  _syncPanel() {
    for (const it of this._inputs) {
      const v = getPath(this.app.prefs, it.path);
      if (it.check) it.input.checked = !!v;
      else { it.input.value = v; it.out.textContent = v; }
    }
  }

  _applyPref(path) {
    // filter.* params are shared by reference with every One Euro filter: no action needed.
    if (path.startsWith('detect.') || path === 'zoom' || path === 'lowLightBoost') this.app.applyTrackingPrefs();
  }

  // ---------- drawing ----------
  draw(g, w, h, renderFps) {
    if (!this.enabled) return;
    const { video, mapper, hands, tracker, camInfo, prefs, phone } = this.app;
    const isPhone = prefs.source === 'phone';
    const ps = phone?.stats;
    const vw = (isPhone ? ps?.videoW : video.videoWidth) || 640;
    const vh = (isPhone ? ps?.videoH : video.videoHeight) || 480;

    // Camera feed rectangle.
    const large = prefs.debugLargeFeed;
    const fw = large ? w : Math.min(w * 0.42, 720);
    const fh = (fw * vh) / vw;
    const fx = large ? 0 : 12;
    const fy = large ? (h - fh) / 2 : h - fh - 12;
    const mirror = mapper.mirror && !mapper.H;
    const toFeed = (p) => ({ x: fx + (mirror ? 1 - p.x : p.x) * fw, y: fy + p.y * fh });

    g.save();
    g.globalAlpha = large ? 0.85 : 1;
    if (isPhone) {
      // Phone mode sends landmarks only (no video), so draw them on a dark frame.
      g.fillStyle = '#05070f';
      g.fillRect(fx, fy, fw, fh);
      g.fillStyle = '#5a6488';
      g.font = '14px system-ui, sans-serif';
      g.fillText('iPhone camera — landmarks only (no video is sent)', fx + 10, fy + 22);
    } else if (mirror) { g.translate(fx + fw, fy); g.scale(-1, 1); g.drawImage(video, 0, 0, fw, fh); }
    else g.drawImage(video, fx, fy, fw, fh);
    g.restore();
    g.strokeStyle = 'rgba(255,255,255,0.6)';
    g.lineWidth = 2;
    g.strokeRect(fx, fy, fw, fh);

    // Tracking crop (zoom).
    const c = isPhone ? { x: (1 - 1 / prefs.zoom) / 2, y: (1 - 1 / prefs.zoom) / 2, w: 1 / prefs.zoom, h: 1 / prefs.zoom } : tracker.crop;
    if (c.w < 1) {
      const a = toFeed({ x: c.x, y: c.y }), b = toFeed({ x: c.x + c.w, y: c.y + c.h });
      g.setLineDash([8, 6]); g.strokeStyle = '#ffe14d';
      g.strokeRect(Math.min(a.x, b.x), a.y, Math.abs(b.x - a.x), b.y - a.y);
      g.setLineDash([]);
    }

    // Landmarks: raw (small red) vs smoothed (skeleton in hand colour).
    for (const hand of hands.hands) {
      const col = HAND_COLORS[hand.side] || '#ccc';
      if (hand.raw && hand.present) {
        g.fillStyle = 'rgba(255,60,60,0.9)';
        for (const p of hand.raw) { const q = toFeed(p); g.fillRect(q.x - 2, q.y - 2, 4, 4); }
      }
      g.strokeStyle = col; g.globalAlpha = hand.present ? 1 : 0.35; g.lineWidth = 2;
      g.beginPath();
      for (const [a, b] of CONNECTIONS) {
        const p = toFeed(hand.lm[a]), q = toFeed(hand.lm[b]);
        g.moveTo(p.x, p.y); g.lineTo(q.x, q.y);
      }
      g.stroke();
      const tip = toFeed(hand.lm[4]), idx = toFeed(hand.lm[8]);
      g.strokeStyle = hand.pinched ? '#5cff7a' : '#ffffff';
      g.setLineDash([4, 4]); g.beginPath(); g.moveTo(tip.x, tip.y); g.lineTo(idx.x, idx.y); g.stroke(); g.setLineDash([]);
      const wr = toFeed(hand.lm[0]);
      g.fillStyle = col; g.font = 'bold 16px system-ui, sans-serif';
      g.fillText(`#${hand.id} ${hand.side}`, wr.x + 8, wr.y + 18);
      g.globalAlpha = 1;
    }

    // Stats text block.
    const f1 = (v, d = 0) => (v === null || v === undefined ? '–' : Number(v).toFixed(d));
    const lines = isPhone ? [
      `Render ${renderFps.toFixed(0)} fps   Source: iPhone   Link: ${phone.state.toUpperCase()} ${phone.transport ? '(' + phone.transport + ')' : ''}   Room ${phone.code || '–'}   Relay: ${phone.relayStatus}, ${phone.relaySent} sent / ${phone.relayReceived} received`,
      `Messages ${f1(ps.msgsPerSec)}/s   Phone tracking ${f1(ps.phoneFps, 1)} fps   Phone inference ${f1(ps.phoneInferMs, 1)} ms   Lost (direct) ${ps.lost}/${ps.received + ps.lost}`,
      `Round trip ${f1(ps.rttMs, 1)} ms   Capture→PC latency ${f1(ps.latencyMs, 1)} ms   Path ${phone.diag?.path || '–'}   Phone video ${vw}x${vh}   Zoom ${prefs.zoom}x${prefs.lowLightBoost ? '  Boost' : ''}`,
      `Mode: ${prefs.mode}   Mirror: ${mirror}   Hands: ${hands.visible.length}   Smoothing min ${prefs.filter.minCutoff} beta ${prefs.filter.beta}`,
    ] : [
      `Render ${renderFps.toFixed(0)} fps   Tracking ${tracker.stats.fps.toFixed(1)} fps   Inference ${tracker.stats.inferMs.toFixed(1)} ms   (${tracker.delegate})`,
      `Camera: ${camInfo?.label || '?'}  ${vw}x${vh}${camInfo?.fps ? ' @' + camInfo.fps : ''}   Track input ${tracker.inputSize.w}x${tracker.inputSize.h}   Zoom ${prefs.zoom}x${prefs.lowLightBoost ? '  Boost' : ''}`,
      `Mode: ${prefs.mode}   Mirror: ${mirror}   Hands: ${hands.visible.length}   Smoothing min ${prefs.filter.minCutoff} beta ${prefs.filter.beta}`,
    ];
    const bars = [];
    for (const hand of hands.hands) {
      const th = hands.pinchThresholds(hand.player);
      lines.push(
        `#${hand.id} ${hand.side.padEnd(5)} conf ${hand.score.toFixed(2)}  pinch ${hand.pinchRatio.toFixed(3)} (raw ${hand.pinchRaw.toFixed(3)})  ` +
        `on<${th.on.toFixed(2)} off>${th.off.toFixed(2)}  ${hand.pinched ? 'PINCHED' : 'open'}  speed ${hand.speed.toFixed(0)} px/s${hand.present ? '' : '  (lost)'}`,
      );
      bars.push({ hand, th });
    }
    g.font = '15px ui-monospace, Consolas, monospace';
    const lh = 20, pad = 10;
    const bw = Math.min(w - 24, Math.max(...lines.map((l) => g.measureText(l).width)) + pad * 2);
    const bh = lines.length * lh + pad * 2 + bars.length * 22;
    const bx = 12, by = 64;
    g.fillStyle = 'rgba(0,0,0,0.72)';
    g.fillRect(bx, by, bw, bh);
    g.fillStyle = '#e8f0ff';
    lines.forEach((l, i) => g.fillText(l, bx + pad, by + pad + 15 + i * lh));

    // Pinch bars: ratio 0..1.2 with threshold markers.
    let y = by + pad + lines.length * lh + 4;
    const barW = Math.min(420, bw - pad * 2), scale = barW / 1.2;
    for (const { hand, th } of bars) {
      const x0 = bx + pad;
      g.fillStyle = '#333'; g.fillRect(x0, y, barW, 12);
      g.fillStyle = hand.pinched ? '#5cff7a' : (HAND_COLORS[hand.side] || '#ccc');
      g.fillRect(x0, y, Math.min(barW, hand.pinchRatio * scale), 12);
      g.fillStyle = '#ff5050'; g.fillRect(x0 + th.on * scale - 1, y - 3, 3, 18);
      g.fillStyle = '#ffffff'; g.fillRect(x0 + th.off * scale - 1, y - 3, 3, 18);
      y += 22;
    }
  }
}

function getPath(o, path) { return path.split('.').reduce((a, k) => a?.[k], o); }
function setPath(o, path, v) {
  const ks = path.split('.');
  const last = ks.pop();
  ks.reduce((a, k) => a[k], o)[last] = v;
}
