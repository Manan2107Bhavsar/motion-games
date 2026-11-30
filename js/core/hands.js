// Hand state built on top of raw MediaPipe results:
//  - persistent hand IDs (MediaPipe has none) by nearest-palm matching between frames
//  - One Euro smoothing of all 21 landmarks
//  - pinch ratio (thumb-index distance / palm size, using 3D world landmarks, so it is
//    the same whether you stand 1.5 m or 3 m away) with hysteresis + debounce
//  - screen mapping through the Mapper and the owning player's reach box
//  - players[]: today one player owns every hand; multiplayer splits by screen region
//
// Events (subscribe with hands.on(type, fn) -> unsubscribe fn):
//   'frame'      (hands)           after every tracking frame
//   'pinchstart' (hand)            'pinchend' (hand)
//   'handenter'  (hand)            'handleave' (hand)

import { OneEuro } from './filters.js';

export const LM = {
  WRIST: 0, THUMB_TIP: 4, INDEX_MCP: 5, INDEX_TIP: 8, MIDDLE_MCP: 9, RING_MCP: 13, PINKY_MCP: 17,
};
const PALM_IDX = [0, 5, 9, 13, 17];
const MATCH_DIST = 0.22;        // max palm jump between frames (normalized camera units)
const DUP_DIST = 0.04;          // two detections this close are the same hand
const LOST_MS = 250;            // keep a vanished hand alive this long (grace for flicker)
const PINCH_FRAMES = 2;         // consecutive frames needed to change pinch state
const PINCH_FILTER = { minCutoff: 3, beta: 2, dCutoff: 1 };

let nextId = 1;

const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const dist3 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
function palmOf(lm) {
  let x = 0, y = 0;
  for (const i of PALM_IDX) { x += lm[i].x; y += lm[i].y; }
  return { x: x / PALM_IDX.length, y: y / PALM_IDX.length };
}

export class Hand {
  constructor(filterParams, now) {
    this.id = nextId++;
    this.filters = Array.from({ length: 63 }, () => new OneEuro(filterParams));
    this.pinchFilter = new OneEuro(PINCH_FILTER);
    this.raw = null;                       // last raw landmarks (camera normalized)
    this.lm = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));  // smoothed
    this.side = '?';                       // the user's real hand: 'left' | 'right'
    this.score = 0;                        // handedness confidence
    this.present = true;
    this.firstSeen = now;
    this.lastSeen = now;
    this.player = 0;
    this.palmCam = { x: 0, y: 0 };
    this.view = { x: 0, y: 0 };            // palm in view coords (mirrored / projector-mapped)
    this.tipView = { x: 0, y: 0 };
    this.screen = { x: 0, y: 0 };          // palm on screen (CSS px)
    this.predScreen = { x: 0, y: 0 };      // palm extrapolated prefs.predictMs ahead (hides latency for fast swipes)
    this.tipScreen = { x: 0, y: 0 };       // index fingertip on screen
    this.vel = { x: 0, y: 0 };             // palm screen velocity px/s
    this.speed = 0;
    this.pinchRatio = 1;
    this.pinchRaw = 1;
    this.pinched = false;
    this._pinchCount = 0;
    this._t = null;
  }
}

export class HandManager {
  constructor(mapper, prefs) {
    this.mapper = mapper;
    this.prefs = prefs;
    this.hands = [];
    this.players = [{ index: 0, reach: null, pinch: null, hands: [] }];
    this._listeners = {};
  }

  on(type, fn) {
    (this._listeners[type] ||= new Set()).add(fn);
    return () => this._listeners[type].delete(fn);
  }
  _emit(type, arg) { this._listeners[type]?.forEach((fn) => { try { fn(arg); } catch (e) { console.error(e); } }); }

  // calib: { players: [{ reach, pinch }] } or null
  setCalibration(calib) {
    const profiles = calib?.players?.length ? calib.players : [{}];
    this.players = profiles.map((p, i) => ({ index: i, reach: p.reach || null, pinch: p.pinch || null, hands: [] }));
  }

  pinchThresholds(playerIndex = 0) {
    return this.players[playerIndex]?.pinch || this.prefs.pinchDefault;
  }

  get visible() { return this.hands.filter((h) => h.present); }

  // Drop every hand immediately (source switched / phone disconnected).
  clear() {
    for (const h of this.hands) {
      if (h.pinched) { h.pinched = false; this._emit('pinchend', h); }
      this._emit('handleave', h);
    }
    this.hands = [];
    this.players.forEach((p) => { p.hands = []; });
  }

  update(res, tSec) {
    const now = tSec * 1000;
    const dets = this._detections(res);

    // Greedy nearest matching of detections to existing hands.
    const pairs = [];
    for (let di = 0; di < dets.length; di++) {
      for (let hi = 0; hi < this.hands.length; hi++) {
        const d = dist2(dets[di].palm, this.hands[hi].palmCam);
        if (d < MATCH_DIST) pairs.push([d, di, hi]);
      }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const usedD = new Set(), usedH = new Set();
    for (const [, di, hi] of pairs) {
      if (usedD.has(di) || usedH.has(hi)) continue;
      usedD.add(di); usedH.add(hi);
      this._apply(this.hands[hi], dets[di], tSec);
    }
    dets.forEach((det, di) => {
      if (usedD.has(di)) return;
      const h = new Hand(this.prefs.filter, now);
      this.hands.push(h);
      this._apply(h, det, tSec);
      this._emit('handenter', h);
    });

    // Hands not seen this frame: mark absent, drop after grace period.
    this.hands.forEach((h, hi) => { if (!usedH.has(hi) && h.lastSeen < now) h.present = false; });
    this.hands = this.hands.filter((h) => {
      if (!h.present && now - h.lastSeen > LOST_MS) {
        if (h.pinched) { h.pinched = false; this._emit('pinchend', h); }
        this._emit('handleave', h);
        return false;
      }
      return true;
    });

    this._assignPlayers();
    for (const h of this.hands) if (h.present) this._mapAndPinch(h, tSec);
    this._emit('frame', this.hands);
  }

  _detections(res) {
    const out = [];
    (res.landmarks || []).forEach((lm, i) => {
      const cat = (res.handedness || res.handednesses || [])[i]?.[0];
      // MediaPipe labels assume a mirrored (selfie) image; we feed the raw camera frame,
      // so its "Left" is the user's right hand.
      const side = cat ? (cat.categoryName === 'Left' ? 'right' : 'left') : '?';
      out.push({ lm, world: res.worldLandmarks?.[i] || null, side, score: cat?.score ?? 0, palm: palmOf(lm) });
    });
    // Drop duplicates (MediaPipe sometimes reports one hand twice).
    out.sort((a, b) => b.score - a.score);
    return out.filter((d, i) => !out.slice(0, i).some((o) => dist2(o.palm, d.palm) < DUP_DIST));
  }

  _apply(h, det, tSec) {
    h.raw = det.lm;
    for (let i = 0; i < 21; i++) {
      const p = det.lm[i], o = h.lm[i];
      o.x = h.filters[i * 3].filter(p.x, tSec);
      o.y = h.filters[i * 3 + 1].filter(p.y, tSec);
      o.z = h.filters[i * 3 + 2].filter(p.z, tSec);
    }
    h.palmCam = palmOf(h.lm);
    h.side = det.side;
    h.score = det.score;
    h.present = true;
    h.lastSeen = tSec * 1000;
    h._world = det.world;
  }

  _assignPlayers() {
    const n = this.players.length;
    this.players.forEach((p) => { p.hands = []; });
    for (const h of this.hands) {
      h.view = this.mapper.camToView(h.palmCam.x, h.palmCam.y);
      // Single player owns every hand. With N players the view is split into N columns.
      h.player = n === 1 ? 0 : Math.min(n - 1, Math.max(0, Math.floor(h.view.x * n)));
      this.players[h.player].hands.push(h);
    }
  }

  _mapAndPinch(h, tSec) {
    const reach = this.players[h.player]?.reach || null;
    const m = this.mapper;
    const tip = h.lm[LM.INDEX_TIP];
    h.tipView = m.camToView(tip.x, tip.y);
    const s = m.viewToScreen(h.view, reach);
    if (h._t !== null) {
      const dt = Math.max(1e-3, tSec - h._t);
      const k = 0.5;
      h.vel.x = h.vel.x * (1 - k) + ((s.x - h.screen.x) / dt) * k;
      h.vel.y = h.vel.y * (1 - k) + ((s.y - h.screen.y) / dt) * k;
      h.speed = Math.hypot(h.vel.x, h.vel.y);
    }
    h._t = tSec;
    h.screen = s;
    h.tipScreen = m.viewToScreen(h.tipView, reach);

    // Latency compensation: extrapolate along the smoothed velocity. The look-ahead offset is capped
    // so a sudden stop can't throw the predicted point far past the real hand.
    const ahead = (this.prefs.predictMs || 0) / 1000;
    const maxOff = 0.12 * Math.min(m.width, m.height);
    let ox = h.vel.x * ahead, oy = h.vel.y * ahead;
    const len = Math.hypot(ox, oy);
    if (len > maxOff) { ox *= maxOff / len; oy *= maxOff / len; }
    h.predScreen = { x: s.x + ox, y: s.y + oy };

    // Pinch ratio: thumb-tip to index-tip, divided by wrist to middle-MCP (palm length).
    const w = h._world;
    const L = w && w.length === 21 ? w : h.lm;
    const d = w ? dist3 : dist2;
    const palmLen = d(L[LM.WRIST], L[LM.MIDDLE_MCP]) || 1e-6;
    h.pinchRaw = d(L[LM.THUMB_TIP], L[LM.INDEX_TIP]) / palmLen;
    h.pinchRatio = h.pinchFilter.filter(h.pinchRaw, tSec);

    const th = this.pinchThresholds(h.player);
    const wantChange = h.pinched ? h.pinchRatio > th.off : h.pinchRatio < th.on;
    h._pinchCount = wantChange ? h._pinchCount + 1 : 0;
    if (h._pinchCount >= PINCH_FRAMES) {
      h._pinchCount = 0;
      h.pinched = !h.pinched;
      this._emit(h.pinched ? 'pinchstart' : 'pinchend', h);
    }
  }
}
