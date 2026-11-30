// Persistent settings in localStorage.
//   mg.prefs            global preferences (camera, mirror, filter tuning, ...)
//   mg.calib.<mode>     calibration per display mode ("tv" | "projector"):
//                       { version, players: [{ reach, pinch }], corners? }
//                       Stored per player so multiplayer can add more profiles later.
//   mg.scores           high score per game id

const PREFIX = 'mg.';

const PREF_DEFAULTS = {
  mode: 'tv',                         // 'tv' | 'projector'
  source: 'camera',                   // 'camera' (this PC's webcam) | 'phone' (iPhone over WebRTC)
  camera: { deviceId: null, label: null },
  mirror: true,
  captureRes: '640x480',              // requested camera resolution
  zoom: 1,                            // centre crop before tracking (helps when standing far away)
  lowLightBoost: false,               // brighten frames before tracking
  numHands: 2,                        // raise to 4 for two players later
  filter: { minCutoff: 1.2, beta: 4, dCutoff: 1 },   // One Euro, in normalized camera units
  detect: {
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  },
  pinchDefault: { on: 0.33, off: 0.48 }, // used until pinch calibration exists
  predictMs: 60,                      // latency compensation for fast actions (slicing): look-ahead in ms
  muted: false,
  dominantHand: 'right',
  debugLargeFeed: false,
};

function read(key) {
  try { return JSON.parse(localStorage.getItem(PREFIX + key)); } catch { return null; }
}
function write(key, value) {
  try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch (e) { console.warn('save failed', e); }
}
function merge(def, saved) {
  if (saved === null || saved === undefined) return structuredClone(def);
  if (typeof def !== 'object' || def === null || Array.isArray(def)) return saved;
  const out = {};
  for (const k of Object.keys(def)) out[k] = merge(def[k], saved[k]);
  for (const k of Object.keys(saved)) if (!(k in out)) out[k] = saved[k];
  return out;
}

export const prefs = merge(PREF_DEFAULTS, read('prefs'));
export function savePrefs() { write('prefs', prefs); }

export function getCalib(mode = prefs.mode) { return read('calib.' + mode); }
export function setCalib(mode, calib) { write('calib.' + mode, { version: 1, ...calib, savedAt: Date.now() }); }
export function clearCalib(mode) { localStorage.removeItem(PREFIX + 'calib.' + mode); }

export function getHighScore(gameId) { return (read('scores') || {})[gameId] || 0; }
export function submitScore(gameId, score) {
  const scores = read('scores') || {};
  const best = scores[gameId] || 0;
  const isNew = score > best;
  if (isNew) { scores[gameId] = score; write('scores', scores); }
  return { best: Math.max(best, score), isNew };
}
