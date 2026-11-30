// Phone page: run MediaPipe Hand Landmarker on the iPhone and stream landmarks to the PC.

import { Tracker } from '../core/tracker.js';
import { openCamera, stopCamera } from '../core/camera.js';
import {
  PEER_PREFIX, iceConfig, loadPeerJs, openLandmarkChannel, encodeFrame, normalizeCode,
  describePeerError, HOTSPOT_TIP, watchIce, describeIce, iceAdvice,
} from '../net/link.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const video = $('cam');
const preview = $('preview');
const pg = preview.getContext('2d');
const tracker = new Tracker();

const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [0, 17], [17, 18], [18, 19], [19, 20],
];
const MAX_BUFFERED = 16 * 1024;   // skip frames rather than queue them if the link is slow
const RETRY_MS = 3000;
const SIGNAL_TIMEOUT_MS = 12000;  // reaching the PeerJS server
const LINK_TIMEOUT_MS = 20000;    // direct link to the PC

let code = normalizeCode(params.get('room'));
let facing = localStorage.getItem('mg.phone.facing') || 'environment';
let running = false;
let peer = null, conn = null, lm = null;
let seq = 0;
let sent = 0, sentPerSec = 0;
let retryTimer = 0;
let wakeLock = null;
let camInfo = null;
let attempts = 0;
let diag = null;
let stopIceWatch = null;

$('code').value = code;

// ---------------- UI helpers ----------------
function status(text, kind = '') {
  const s = $('status');
  s.textContent = text;
  s.className = kind;
}
function showError(text, tip = true) {
  $('error').hidden = !text;
  $('errText').textContent = text || '';
  $('tip').textContent = text && tip ? HOTSPOT_TIP : '';
}

function phoneCameraError(e) {
  switch (e?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera access was denied. In Safari tap "aA" (or the camera icon) in the address bar › Website Settings › Camera › Allow, then reload this page.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found on this device.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is busy. Close other apps using it (FaceTime, Camera, Camo) and try again.';
    default:
      return `Camera error: ${e?.message || e?.name || e}`;
  }
}

if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
  showError('The camera only works on a secure https:// page. Open this page from the GitHub Pages link (scan the QR code on the PC).', false);
  $('startBtn').disabled = true;
}

// ---------------- wake lock ----------------
async function keepAwake() {
  if (!('wakeLock' in navigator)) {
    $('awake').textContent = 'Screen wake lock not supported — set Settings › Display › Auto-Lock to Never.';
    return;
  }
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    $('awake').textContent = '🔆 Screen will stay on while streaming';
    wakeLock.addEventListener('release', () => {
      if (running) $('awake').textContent = 'Screen wake lock released — tap the screen to restore.';
    });
  } catch (e) {
    $('awake').textContent = `Could not keep the screen on (${e.name}). Set Auto-Lock to Never.`;
  }
}
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !running) return;
  if (!wakeLock || wakeLock.released) keepAwake();
  if (video.paused) { try { await video.play(); } catch { /* ignore */ } }
});
document.addEventListener('click', () => { if (running && (!wakeLock || wakeLock.released)) keepAwake(); });

// ---------------- camera + tracking ----------------
async function startCamera() {
  camInfo = await openCamera(video, { facingMode: facing, width: 640, height: 480 });
  preview.width = 480;
  preview.height = Math.round((480 * camInfo.height) / camInfo.width);
}

function drawPreview(res) {
  const w = preview.width, h = preview.height;
  const mirror = facing === 'user';
  pg.save();
  if (mirror) { pg.translate(w, 0); pg.scale(-1, 1); }
  pg.drawImage(video, 0, 0, w, h);
  const c = tracker.crop;
  if (c.w < 1) {
    pg.setLineDash([6, 5]); pg.strokeStyle = '#ffe14d'; pg.lineWidth = 2;
    pg.strokeRect(c.x * w, c.y * h, c.w * w, c.h * h); pg.setLineDash([]);
  }
  res.landmarks.forEach((hand, i) => {
    const label = res.handedness?.[i]?.[0]?.categoryName;
    pg.strokeStyle = label === 'Left' ? '#ffb02e' : '#3fd2ff';   // raw label "Left" = user's right hand
    pg.lineWidth = 3;
    pg.beginPath();
    for (const [a, b] of CONNECTIONS) {
      pg.moveTo(hand[a].x * w, hand[a].y * h);
      pg.lineTo(hand[b].x * w, hand[b].y * h);
    }
    pg.stroke();
  });
  pg.restore();
}

function onResult(res, tSec) {
  drawPreview(res);
  if (lm && lm.readyState === 'open' && lm.bufferedAmount < MAX_BUFFERED) {
    lm.send(encodeFrame(res, {
      seq: ++seq, ts: tSec * 1000, videoW: camInfo.width, videoH: camInfo.height, inferMs: tracker.stats.inferMs,
    }));
    sent++;
  }
}

setInterval(() => {
  sentPerSec = sent; sent = 0;
  if (!running) return;
  $('stats').textContent = `Tracking ${tracker.stats.fps.toFixed(0)} fps · ${tracker.stats.inferMs.toFixed(0)} ms (${tracker.delegate}) · `
    + `sending ${sentPerSec}/s · ${camInfo ? camInfo.width + '×' + camInfo.height : ''}`;
  if (conn?.open) conn.send({ t: 'status', fps: tracker.stats.fps, facing });
}, 1000);

// ---------------- connection ----------------
function scheduleRetry() {
  clearTimeout(retryTimer);
  if (running) retryTimer = setTimeout(connect, RETRY_MS);
}

function closeLink() {
  stopIceWatch?.();
  stopIceWatch = null;
  if (lm) { try { lm.close(); } catch { /* ignore */ } }
  lm = null;
  if (conn) { try { conn.close(); } catch { /* ignore */ } }
  conn = null;
  if (peer) { try { peer.destroy(); } catch { /* ignore */ } }
  peer = null;
}

// Steps: 1) reach the PeerJS server  2) find the PC's room  3) direct WebRTC link  4) streaming.
// Each step has a timeout and a plain-language error; errors stay on screen while retrying.
async function connect() {
  closeLink();
  if (!running) return;
  attempts++;
  const tries = attempts > 1 ? ` — attempt ${attempts}` : '';
  status(`1/3 Reaching the connection server${tries}…`);
  $('diag').textContent = '';
  const Peer = await loadPeerJs();
  const p = new Peer({ config: iceConfig(), debug: 1 });
  peer = p;
  let failed = false;
  const fail = (statusText, errText, tip = true) => {
    if (peer !== p || failed) return;
    failed = true;
    status(`${statusText} — retrying in ${RETRY_MS / 1000} s…`, 'bad');
    showError(errText, tip);
    scheduleRetry();
  };

  const signalTimer = setTimeout(() => {
    if (!p.open) fail('Could not reach the connection server', 'The phone could not reach the PeerJS server (0.peerjs.com). Check the phone has internet.', false);
  }, SIGNAL_TIMEOUT_MS);

  p.on('open', () => {
    if (peer !== p) return;
    clearTimeout(signalTimer);
    status(`2/3 Looking for the PC (room ${code})${tries}…`);
    const c = p.connect(PEER_PREFIX + code, {
      reliable: true,
      serialization: 'json',
      metadata: { device: navigator.platform || 'phone', facing },
    });
    conn = c;
    const linkTimer = setTimeout(() => {
      if (conn === c && !c.open) {
        fail('Direct connection failed', `Found the PC, but a direct connection could not be made. ${iceAdvice(diag)}`);
      }
    }, LINK_TIMEOUT_MS);

    const watch = () => {
      const pc = c.peerConnection;
      if (!pc || pc._mgWatched) return;
      pc._mgWatched = true;
      status(`3/3 Connecting directly to the PC${tries}…`);
      stopIceWatch = watchIce(pc, (d) => {
        if (conn !== c) return;
        diag = d;
        $('diag').textContent = describeIce(d) + (d.path ? ` · path ${d.path}` : '');
      });
      pc.addEventListener('iceconnectionstatechange', () => {
        if (conn !== c) return;
        if (pc.iceConnectionState === 'failed') {
          fail('Direct connection failed', `The connection to the PC failed. ${iceAdvice(diag)}`);
        }
      });
    };
    // PeerJS creates the RTCPeerConnection right after connect(); watch it as soon as it exists.
    setTimeout(watch, 0);

    c.on('open', () => {
      if (conn !== c) return;
      clearTimeout(linkTimer);
      watch();
      lm = openLandmarkChannel(c.peerConnection);
      attempts = 0;
      showError('');
      status('✅ Connected — streaming hand tracking to the PC', 'ok');
      c.send({ t: 'hello', device: navigator.platform || 'phone', facing, videoW: camInfo?.width, videoH: camInfo?.height });
    });
    c.on('data', (msg) => onControl(c, msg));
    c.on('close', () => {
      if (conn !== c) return;
      lm = null;
      fail('PC disconnected', 'The PC page closed the connection (page reloaded, or switched to another source).', false);
    });
    c.on('error', (err) => {
      if (conn !== c) return;
      fail('Connection problem', describePeerError(err));
    });
  });

  p.on('error', (err) => {
    if (peer !== p) return;
    clearTimeout(signalTimer);
    if (err.type === 'peer-unavailable') {
      fail('PC not found', `No PC is waiting with room code ${code}. Check the code, and keep the PC page open on the Phone camera screen.`, false);
    } else {
      fail('Connection problem', describePeerError(err));
    }
  });
  p.on('disconnected', () => {
    // Lost the signaling server; an already-open data connection keeps working.
    if (peer === p && !conn?.open) fail('Lost the connection server', 'The phone lost its connection to the PeerJS server.', false);
  });
}

function onControl(c, msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.t === 'ping') {
    c.send({ t: 'pong', id: msg.id, pc: msg.pc, phone: performance.now() });
  } else if (msg.t === 'config') {
    if (typeof msg.zoom === 'number') tracker.zoom = msg.zoom;
    if (typeof msg.boost === 'boolean') tracker.boost = msg.boost;
    const opts = { ...(msg.detect || {}) };
    if (msg.numHands) opts.numHands = msg.numHands;
    tracker.setOptions(opts);
  }
}

// ---------------- start / stop ----------------
async function start() {
  code = normalizeCode($('code').value);
  if (code.length < 4) { $('code').focus(); return; }
  history.replaceState(null, '', `?room=${code}`);
  attempts = 0;
  $('setup').hidden = true;
  $('live').hidden = false;
  running = true;
  keepAwake();   // must be called from the tap

  try {
    status('Starting camera…');
    await startCamera();
  } catch (e) {
    console.error(e);
    stop();
    status('Camera problem', 'bad');
    showError(phoneCameraError(e), false);
    return;
  }
  try {
    status('Loading hand tracking (first time can take ~10 s)…');
    if (!tracker.landmarker) await tracker.init({ numHands: 2 });
  } catch (e) {
    console.error(e);
    status('Hand tracking failed to load', 'bad');
    showError(`${e?.message || e}. Update iOS / Safari and try again.`, false);
    return;
  }
  tracker.start(video, onResult);
  connect();
}

function stop() {
  running = false;
  clearTimeout(retryTimer);
  closeLink();
  tracker.stop();
  stopCamera();
  if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  $('live').hidden = true;
  $('setup').hidden = false;
  showError('');
}

$('startBtn').addEventListener('click', start);
$('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') start(); });
$('stopBtn').addEventListener('click', stop);
$('flipBtn').addEventListener('click', async () => {
  facing = facing === 'environment' ? 'user' : 'environment';
  localStorage.setItem('mg.phone.facing', facing);
  try { await startCamera(); } catch (e) { showError(phoneCameraError(e), false); }
});
