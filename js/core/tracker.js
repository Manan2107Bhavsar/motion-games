// MediaPipe Hand Landmarker wrapper. Runs once per new camera frame.
// Optional pre-processing before detection:
//   zoom   - centre crop so far-away hands look bigger to the palm detector
//   boost  - brighten/contrast for dim rooms
//   size   - big frames are downscaled to ~640 px wide for speed
// Landmarks are converted back to full-frame normalized coordinates, so the rest of the
// app never needs to know about the crop.

import { FilesetResolver, HandLandmarker } from '../../vendor/mediapipe/tasks-vision/vision_bundle.mjs';

const WASM_DIR = new URL('../../vendor/mediapipe/tasks-vision/wasm', import.meta.url).href;
const MODEL = new URL('../../vendor/mediapipe/models/hand_landmarker.task', import.meta.url).href;
const MAX_TRACK_WIDTH = 960;

export class Tracker {
  constructor() {
    this.landmarker = null;
    this.delegate = null;
    this.video = null;
    this.onResult = null;
    this.running = false;
    this.lastTs = 0;
    this.lastVideoTime = -1;
    this.zoom = 1;
    this.boost = false;
    this.crop = { x: 0, y: 0, w: 1, h: 1 };     // normalized crop of the camera frame
    this.inputSize = { w: 0, h: 0 };
    this.stats = { fps: 0, inferMs: 0, frames: 0 };
    this._fpsCount = 0;
    this._fpsT = performance.now();
    this._canvas = document.createElement('canvas');
    this._ctx = this._canvas.getContext('2d', { willReadFrequently: false });
  }

  async init({ numHands = 2, detect = {} } = {}) {
    const fileset = await FilesetResolver.forVisionTasks(WASM_DIR);
    let lastErr;
    for (const delegate of ['GPU', 'CPU']) {
      try {
        this.landmarker = await HandLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: MODEL, delegate },
          runningMode: 'VIDEO',
          numHands,
          ...detect,
        });
        this.delegate = delegate;
        return;
      } catch (e) {
        console.warn(`HandLandmarker ${delegate} delegate failed`, e);
        lastErr = e;
      }
    }
    throw lastErr;
  }

  setOptions(opts) { if (this.landmarker) this.landmarker.setOptions(opts); }

  start(video, onResult) {
    this.video = video;
    this.onResult = onResult;
    if (this.running) return;
    this.running = true;
    this._gen = (this._gen || 0) + 1;   // a stale loop from before stop() must not continue
    this._schedule(this._gen);
  }

  stop() { this.running = false; }

  _schedule(gen) {
    const v = this.video;
    const cb = () => { if (gen === this._gen) this._tick(gen); };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(cb);
    else requestAnimationFrame(cb);
  }

  _source() {
    const v = this.video;
    const vw = v.videoWidth, vh = v.videoHeight;
    const z = Math.max(1, this.zoom || 1);
    const cw = 1 / z, ch = 1 / z;
    this.crop = { x: (1 - cw) / 2, y: (1 - ch) / 2, w: cw, h: ch };
    const needCanvas = z > 1.001 || this.boost || vw > MAX_TRACK_WIDTH;
    if (!needCanvas) { this.inputSize = { w: vw, h: vh }; return v; }
    const sw = vw * cw, sh = vh * ch;
    const scale = Math.min(1, MAX_TRACK_WIDTH / sw);
    const tw = Math.round(sw * scale), th = Math.round(sh * scale);
    if (this._canvas.width !== tw || this._canvas.height !== th) {
      this._canvas.width = tw; this._canvas.height = th;
    }
    const g = this._ctx;
    g.filter = this.boost ? 'brightness(1.45) contrast(1.15)' : 'none';
    g.drawImage(v, vw * this.crop.x, vh * this.crop.y, sw, sh, 0, 0, tw, th);
    this.inputSize = { w: tw, h: th };
    return this._canvas;
  }

  _tick(gen) {
    if (!this.running) return;
    const v = this.video;
    const fresh = v.currentTime !== this.lastVideoTime;
    if (this.landmarker && v.readyState >= 2 && v.videoWidth > 0 && fresh) {
      this.lastVideoTime = v.currentTime;
      const ts = Math.max(this.lastTs + 1, Math.round(performance.now()));
      this.lastTs = ts;
      const t0 = performance.now();
      let res = null;
      try {
        res = this.landmarker.detectForVideo(this._source(), ts);
      } catch (e) {
        console.error('detectForVideo failed', e);
      }
      const ms = performance.now() - t0;
      this.stats.inferMs = this.stats.inferMs ? this.stats.inferMs * 0.9 + ms * 0.1 : ms;
      if (res) {
        this._uncrop(res);
        this.onResult?.(res, ts / 1000);
      }
      this.stats.frames++;
      this._fpsCount++;
      const now = performance.now();
      if (now - this._fpsT >= 500) {
        this.stats.fps = (this._fpsCount * 1000) / (now - this._fpsT);
        this._fpsCount = 0;
        this._fpsT = now;
      }
    }
    this._schedule(gen);
  }

  _uncrop(res) {
    const c = this.crop;
    if (c.w === 1 && c.h === 1) return;
    for (const hand of res.landmarks) {
      for (const p of hand) { p.x = c.x + p.x * c.w; p.y = c.y + p.y * c.h; p.z *= c.w; }
    }
  }
}
