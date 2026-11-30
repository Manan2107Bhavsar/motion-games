// App entry: hand-landmark source (this PC's camera or an iPhone), scene manager, render loop.
//
// Both sources produce identical MediaPipe-style results that go into HandManager, so
// calibration and games work the same whichever camera is used.
//
// Scene interface (all optional):
//   enter(app), exit(app), update(dt, app), draw(g, app), onBack(app) -> true if handled,
//   onKey(e, app), resize(app), showCursors (default true)

import { prefs, savePrefs, getCalib } from './core/settings.js';
import { listCameras, pickCamera, openCamera, stopCamera, describeCameraError } from './core/camera.js';
import { Tracker } from './core/tracker.js';
import { Mapper } from './core/mapping.js';
import { HandManager } from './core/hands.js';
import { DebugOverlay } from './core/debug.js';
import { drawCursors } from './core/cursors.js';
import { toggleFullscreen } from './core/fullscreen.js';
import { PhoneSource } from './net/phone-source.js';
import { PairPanel } from './net/pair-panel.js';
import { GestureInput } from './core/input.js';
import launch from './scenes/launch.js';
import menu from './scenes/menu.js';
import calibrate from './scenes/calibrate.js';
import trackingTest from './scenes/tracking-test.js';
import { GAMES } from './games/registry.js';

const SCENES = { launch, menu, calibrate, test: trackingTest };

const $ = (id) => document.getElementById(id);
const HAND_TIMEOUT_MS = 300;   // no results for this long -> hands are gone (e.g. phone locked)

const app = {
  prefs,
  video: $('cam'),
  stage: $('stage'),
  overlay: $('overlay'),
  ui: $('ui'),
  g: null,
  og: null,
  width: innerWidth,
  height: innerHeight,
  mapper: new Mapper(),
  tracker: new Tracker(),
  phone: null,
  hands: null,
  debug: null,
  camInfo: null,
  scene: null,
  dwell: null,          // Map(handId -> 0..1), filled by the gesture input system
  lastResultAt: 0,
  input: null,
  setScene,
  go,
  back,
  reloadCalibration,
  applyTrackingPrefs,
  setSource,
  toast,
};
app.hands = new HandManager(app.mapper, prefs);
app.g = app.stage.getContext('2d');
app.og = app.overlay.getContext('2d');
app.debug = new DebugOverlay(app);
app.input = new GestureInput(app);
window.app = app; // handy for poking at things from the DevTools console

function onResult(res, tSec) {
  app.lastResultAt = performance.now();
  app.hands.update(res, tSec);
}

// ---------------- scenes ----------------
function setScene(scene, params = {}) {
  if (app.scene?.exit) app.scene.exit(app);
  app.ui.innerHTML = '';
  app.input.reset();
  app.scene = scene;
  scene?.enter?.(app, params);
}

// Navigate by name: 'launch' | 'menu' | 'calibrate' | 'test' | 'game' (params.id)
async function go(name, params = {}) {
  if (name === 'game') {
    const game = GAMES.find((g) => g.id === params.id);
    if (!game?.load) { toast('That game is not built yet.'); return; }
    const mod = await game.load();
    setScene(mod.default.create(app), params);
    return;
  }
  const scene = SCENES[name];
  if (scene) setScene(scene, params);
}

// Esc / Backspace: the scene may handle it; otherwise return to the menu.
function back() {
  if (app.scene?.onBack?.(app)) return;
  if (app.scene !== menu) go(getCalib(prefs.mode) ? 'menu' : 'launch');
}

function reloadCalibration() {
  app.mapper.mirror = prefs.mode === 'tv' ? prefs.mirror : false;
  const calib = getCalib(prefs.mode);
  app.mapper.H = prefs.mode === 'projector' ? calib?.homography || null : null;
  app.hands.setCalibration(calib);
}

// ---------------- canvas sizing ----------------
function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  app.width = innerWidth;
  app.height = innerHeight;
  for (const c of [app.stage, app.overlay]) {
    c.width = Math.round(innerWidth * dpr);
    c.height = Math.round(innerHeight * dpr);
  }
  app.g.setTransform(dpr, 0, 0, dpr, 0, 0);
  app.og.setTransform(dpr, 0, 0, dpr, 0, 0);
  app.mapper.width = innerWidth;
  app.mapper.height = innerHeight;
  app.scene?.resize?.(app);
}
addEventListener('resize', resize);
resize();

// ---------------- main loop ----------------
let last = performance.now();
let fps = 60, fpsFrames = 0, fpsT = last;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  fpsFrames++;
  if (now - fpsT >= 500) { fps = (fpsFrames * 1000) / (now - fpsT); fpsFrames = 0; fpsT = now; }

  // Results stopped arriving (camera unplugged, phone locked or disconnected): drop hands.
  // The internet relay has more jitter, so it gets a longer grace period.
  const handTimeout = prefs.source === 'phone' && app.phone.transport === 'relay' ? 700 : HAND_TIMEOUT_MS;
  if (app.hands.hands.length && now - app.lastResultAt > handTimeout) app.hands.clear();

  const { g, og, width: w, height: h } = app;
  app.input.update(now);
  app.scene?.update?.(dt, app);
  g.clearRect(0, 0, w, h);
  app.scene?.draw?.(g, app);

  og.clearRect(0, 0, w, h);
  if (app.scene?.showCursors !== false) drawCursors(og, app.hands.hands, w, h, { dwell: app.dwell });
  app.debug.draw(og, w, h, fps);
  requestAnimationFrame(frame);
}

// ---------------- keyboard ----------------
addEventListener('keydown', (e) => {
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT') {
    if (e.key === 'Escape') e.target.blur();
    return;
  }
  if (e.repeat) return;
  const k = e.key.toLowerCase();
  if (k === 'f') { toggleFullscreen(); e.preventDefault(); }
  else if (k === 'd') { app.debug.toggle(); }
  else if (e.key === 'Escape' || e.key === 'Backspace') { back(); e.preventDefault(); }
  else if (app.input.onKey(e)) e.preventDefault();
  else app.scene?.onKey?.(e, app);
});

// ---------------- toast ----------------
let toastTimer = 0;
function toast(text, ms = 2500) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

// ---------------- toolbar ----------------
const toolbar = $('toolbar');
const sourceSelect = $('sourceSelect');
const camSelect = $('camSelect');
const resSelect = $('resSelect');
const mirrorChk = $('mirrorChk');
let toolbarTimer = 0;
// The toolbar stays pinned until a source is actually delivering hands (camera running or
// phone connected), so you can always switch source. After that it auto-hides.
let sourceConnected = false;
function showToolbar() {
  toolbar.classList.add('visible');
  clearTimeout(toolbarTimer);
  if (!sourceConnected) return;
  toolbarTimer = setTimeout(() => {
    if (!toolbar.matches(':hover') && !toolbar.contains(document.activeElement)) toolbar.classList.remove('visible');
    else showToolbar();
  }, 3500);
}
function setConnected(connected, label = '') {
  sourceConnected = connected;
  toolbar.classList.toggle('connected', connected);
  $('tbState').textContent = label;
  showToolbar();
}
addEventListener('mousemove', (e) => { if (e.clientY < 120) showToolbar(); });
showToolbar();

$('fsBtn').addEventListener('click', () => toggleFullscreen());
$('dbgBtn').addEventListener('click', () => app.debug.toggle());
sourceSelect.addEventListener('change', () => setSource(sourceSelect.value));
resSelect.value = prefs.captureRes;
resSelect.addEventListener('change', async () => {
  prefs.captureRes = resSelect.value;
  savePrefs();
  await startCamera(app.camInfo?.deviceId).catch(showCameraError);
});
mirrorChk.checked = prefs.mirror;
mirrorChk.addEventListener('change', () => {
  prefs.mirror = mirrorChk.checked;
  savePrefs();
  reloadCalibration();
});
camSelect.addEventListener('change', async () => {
  await startCamera(camSelect.value).catch(showCameraError);
});
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  if (prefs.source === 'camera') refreshCameraList().catch(() => {});
});

async function refreshCameraList() {
  const list = await listCameras();
  camSelect.innerHTML = '';
  for (const c of list) {
    const o = document.createElement('option');
    o.value = c.deviceId;
    o.textContent = c.label;
    camSelect.appendChild(o);
  }
  if (!list.length) camSelect.innerHTML = '<option value="">(no camera found)</option>';
  if (app.camInfo) camSelect.value = app.camInfo.deviceId;
  return list;
}

// ---------------- status / errors ----------------
function setStatus(text, isError = false) {
  const s = $('status');
  s.classList.remove('hidden');
  s.classList.toggle('error', isError);
  $('statusText').textContent = text;
  $('retryBtn').hidden = !isError;
  $('usePhoneBtn').hidden = !(isError && prefs.source === 'camera');
}
function hideStatus() { $('status').classList.add('hidden'); }
function showCameraError(e) {
  console.error(e);
  let msg = describeCameraError(e);
  if (e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError') {
    msg += ' No camera on this PC? Choose "iPhone (phone camera)" under Source at the top of the screen.';
  }
  setStatus(msg, true);
  setConnected(false, 'No camera');
  refreshCameraList().catch(() => {});
}
$('retryBtn').addEventListener('click', () => setSource(prefs.source));
$('usePhoneBtn').addEventListener('click', () => setSource('phone'));

// ---------------- tracking settings ----------------
function trackingConfig() {
  return { zoom: prefs.zoom, boost: prefs.lowLightBoost, detect: { ...prefs.detect }, numHands: prefs.numHands };
}
function applyTrackingPrefs() {
  if (prefs.source === 'phone') { app.phone?.sendConfig(trackingConfig()); return; }
  app.tracker.setOptions({ ...prefs.detect });
  app.tracker.zoom = prefs.zoom;
  app.tracker.boost = prefs.lowLightBoost;
}

// ---------------- source: this PC's camera ----------------
async function startCamera(deviceId) {
  const [width, height] = prefs.captureRes.split('x').map(Number);
  let info;
  try {
    info = await openCamera(app.video, { deviceId, width, height });
  } catch (e) {
    if (!deviceId) throw e;
    // deviceIds can change (different USB port, Camo restarted): retry by label, then default.
    console.warn('Saved camera failed, trying by label / default', e);
    const byLabel = pickCamera(await listCameras().catch(() => []), { label: prefs.camera.label });
    const retryId = byLabel && byLabel.deviceId && byLabel.deviceId !== deviceId ? byLabel.deviceId : null;
    info = await openCamera(app.video, { deviceId: retryId, width, height })
      .catch(() => openCamera(app.video, { width, height }));
  }
  app.camInfo = info;
  prefs.camera = { deviceId: info.deviceId, label: info.label };
  savePrefs();
  await refreshCameraList();
  if (app.tracker.landmarker) hideStatus();
  return info;
}

let trackerReady = null;
async function startLocal() {
  setStatus('Starting camera… allow camera access if the browser asks.');
  if (!trackerReady) {
    trackerReady = app.tracker.init({ numHands: prefs.numHands, detect: { ...prefs.detect } });
    trackerReady.catch(() => { trackerReady = null; });
  }
  try {
    // Labels/deviceIds are only reliable after permission: pick the saved one if it exists.
    const list = await listCameras().catch(() => []);
    const saved = pickCamera(list, prefs.camera);
    await startCamera(saved?.deviceId || prefs.camera.deviceId);
  } catch (e) {
    showCameraError(e);
    return;
  }
  if (prefs.source !== 'camera') return;
  setStatus('Loading hand tracking…');
  try {
    await trackerReady;
  } catch (e) {
    console.error(e);
    setStatus(`Hand tracking failed to load: ${e?.message || e}. Use Chrome or Edge, and start the app with start.bat.`, true);
    return;
  }
  if (prefs.source !== 'camera') return;
  applyTrackingPrefs();
  app.tracker.start(app.video, onResult);
  hideStatus();
  setConnected(true, `● ${app.camInfo?.label || 'Camera'}`);
}

function stopLocal() {
  app.tracker.stop();
  stopCamera();
  app.camInfo = null;
}

// ---------------- source: iPhone ----------------
const pairPanel = new PairPanel({
  onUseLocalCamera: () => setSource('camera'),
  onRetry: () => app.phone.start(),
});

let wasConnected = false;
let lastTransport = null;
app.phone = new PhoneSource({
  onResult,
  onState: (src) => {
    pairPanel.update(src);
    const connected = src.state === 'connected';
    const via = src.transport === 'relay' ? 'via relay' : 'direct';
    pairPanel.show(prefs.source === 'phone' && !connected);
    if (prefs.source === 'phone') setConnected(connected, connected ? `● iPhone (${via})` : 'Waiting for iPhone…');
    if (connected && (!wasConnected || src.transport !== lastTransport)) {
      toast(`📱 Phone connected — ${via}`);
      applyTrackingPrefs();
    }
    if (!connected && wasConnected) { app.hands.clear(); if (src.state !== 'idle') toast('Phone disconnected'); }
    wasConnected = connected;
    lastTransport = connected ? src.transport : null;
  },
});

// ---------------- switching sources ----------------
function setSource(src) {
  prefs.source = src;
  savePrefs();
  sourceSelect.value = src;
  document.body.classList.toggle('source-phone', src === 'phone');
  app.hands.clear();
  setConnected(false, src === 'phone' ? 'Waiting for iPhone…' : 'Starting camera…');
  if (src === 'phone') {
    stopLocal();
    hideStatus();
    pairPanel.show(true);
    app.phone.start();
  } else {
    app.phone.stop();
    pairPanel.show(false);
    startLocal();
  }
}

// ---------------- boot ----------------
reloadCalibration();
go('launch');
requestAnimationFrame(frame);
setSource(prefs.source === 'phone' ? 'phone' : 'camera');
