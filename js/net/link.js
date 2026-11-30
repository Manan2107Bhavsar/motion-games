// Shared bits for "Phone camera" mode (used by both the PC page and the phone page).
//
// Transport:
//   - PeerJS (free cloud signaling server) sets up a WebRTC connection.
//   - A PeerJS DataConnection (reliable, JSON) carries small control messages:
//       hello / config / ping / pong / status.
//   - Landmarks go over our own *negotiated* RTCDataChannel on the same peer connection,
//     unordered with maxRetransmits 0 (PeerJS's own "unreliable" option only disables ordering,
//     it still retransmits). A lost frame is simply skipped - the next one is 33 ms away.

export const PEER_PREFIX = 'mgames-v1-';
export const LM_CHANNEL_ID = 100;            // fixed SCTP stream id agreed by both sides
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

const GOOGLE_STUN = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];
// Note: PeerJS's old free TURN relay (eu-0/us-0.turn.peerjs.com) no longer exists in DNS, so no
// relay is configured. Direct (STUN) connections only.
export function iceConfig() {
  return { iceServers: GOOGLE_STUN };
}

// ---------------- connection diagnostics ----------------
// Watches an RTCPeerConnection and reports which ICE candidate types each side found
// (host = same network, srflx = public address via STUN, relay = TURN) and the ICE state.
export function watchIce(pc, onUpdate) {
  const local = new Set(), remote = new Set();
  const t0 = performance.now();
  let path = null;
  const emit = () => onUpdate({
    ice: pc.iceConnectionState,
    seconds: Math.round((performance.now() - t0) / 1000),
    local: [...local], remote: [...remote], path,
  });
  pc.addEventListener('icecandidate', (e) => { if (e.candidate?.type) { local.add(e.candidate.type); emit(); } });
  pc.addEventListener('iceconnectionstatechange', emit);
  const timer = setInterval(async () => {
    if (pc.connectionState === 'closed' || pc.signalingState === 'closed') { clearInterval(timer); return; }
    try {
      const stats = await pc.getStats();
      const byId = new Map();
      stats.forEach((r) => byId.set(r.id, r));
      stats.forEach((r) => {
        if (r.type === 'local-candidate' && r.candidateType) local.add(r.candidateType);
        if (r.type === 'remote-candidate' && r.candidateType) remote.add(r.candidateType);
        if (r.type === 'candidate-pair' && r.state === 'succeeded' && (r.nominated || r.selected)) {
          const l = byId.get(r.localCandidateId), rm = byId.get(r.remoteCandidateId);
          path = `${l?.candidateType || '?'}→${rm?.candidateType || '?'}`;
        }
      });
    } catch { /* ignore */ }
    emit();
  }, 1000);
  emit();
  return () => clearInterval(timer);
}

const NICE = { host: 'local network', srflx: 'internet (STUN)', prflx: 'internet', relay: 'relay' };
export function describeIce(d) {
  if (!d) return '';
  const list = (a) => (a.length ? a.map((t) => NICE[t] || t).join(' + ') : 'nothing yet');
  return `Direct link: ${d.ice} (${d.seconds}s) · this device offers: ${list(d.local)} · other device offers: ${list(d.remote)}`;
}

// Plain-language reason after a failed attempt, from what the candidates show.
export function iceAdvice(d) {
  if (!d) return '';
  if (!d.local.includes('srflx')) return 'This device could not reach the Google STUN server, so its network is blocking direct connections.';
  if (!d.remote.length) return 'No connection details arrived from the other device.';
  if (!d.remote.includes('srflx') && !d.remote.includes('prflx')) return 'The other device could not reach the STUN server, so its network is blocking direct connections.';
  return 'Both devices are online, but their networks would not let them connect directly (strict firewall or NAT, e.g. phone on mobile data, or Wi-Fi that isolates devices).';
}

export function newRoomCode(len = 5) {
  const a = new Uint32Array(len);
  crypto.getRandomValues(a);
  return Array.from(a, (v) => CODE_ALPHABET[v % CODE_ALPHABET.length]).join('');
}
export function normalizeCode(s) {
  return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

let peerJsPromise = null;
export function loadPeerJs() {
  if (window.Peer) return Promise.resolve(window.Peer);
  peerJsPromise ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL('../../vendor/lib/peerjs.min.js', import.meta.url).href;
    s.onload = () => resolve(window.Peer);
    s.onerror = () => { peerJsPromise = null; reject(new Error('Could not load PeerJS')); };
    document.head.appendChild(s);
  });
  return peerJsPromise;
}

// Both peers call this on the same RTCPeerConnection once the PeerJS connection is open.
export function openLandmarkChannel(pc) {
  const ch = pc.createDataChannel('landmarks', {
    negotiated: true,
    id: LM_CHANNEL_ID,
    ordered: false,
    maxRetransmits: 0,
  });
  ch.binaryType = 'arraybuffer';
  return ch;
}

// ---------------- binary landmark frames ----------------
// Float32 layout:
//   [0] version(1) [1] seq [2] phone timestamp ms (capture) [3] videoW [4] videoH
//   [5] inference ms [6] hand count
//   per hand: [label 0=Left 1=Right (MediaPipe's raw label)] [score]
//             [63 floats image landmarks x,y,z] [hasWorld 0/1] [63 floats world landmarks]
const HEADER = 7;
const PER_HAND = 2 + 63 + 1 + 63;

export function encodeFrame(res, { seq, ts, videoW, videoH, inferMs }) {
  const n = Math.min(4, res.landmarks?.length || 0);
  const f = new Float32Array(HEADER + n * PER_HAND);
  f[0] = 1; f[1] = seq; f[2] = ts; f[3] = videoW; f[4] = videoH; f[5] = inferMs; f[6] = n;
  let o = HEADER;
  for (let i = 0; i < n; i++) {
    const cat = (res.handedness || res.handednesses)?.[i]?.[0];
    f[o++] = cat?.categoryName === 'Right' ? 1 : 0;
    f[o++] = cat?.score ?? 0;
    for (const p of res.landmarks[i]) { f[o++] = p.x; f[o++] = p.y; f[o++] = p.z; }
    const w = res.worldLandmarks?.[i];
    f[o++] = w && w.length === 21 ? 1 : 0;
    if (w && w.length === 21) for (const p of w) { f[o++] = p.x; f[o++] = p.y; f[o++] = p.z; }
    else o += 63;
  }
  return f.buffer;
}

export function decodeFrame(buf) {
  const f = new Float32Array(buf);
  if (f.length < HEADER || f[0] !== 1) return null;
  const n = f[6];
  if (f.length !== HEADER + n * PER_HAND) return null;
  const landmarks = [], worldLandmarks = [], handedness = [];
  let o = HEADER;
  for (let i = 0; i < n; i++) {
    const label = f[o++] === 1 ? 'Right' : 'Left';
    const score = f[o++];
    const lm = [];
    for (let k = 0; k < 21; k++) { lm.push({ x: f[o], y: f[o + 1], z: f[o + 2] }); o += 3; }
    const hasWorld = f[o++] === 1;
    const w = [];
    for (let k = 0; k < 21; k++) { w.push({ x: f[o], y: f[o + 1], z: f[o + 2] }); o += 3; }
    landmarks.push(lm);
    worldLandmarks.push(hasWorld ? w : []);
    handedness.push([{ categoryName: label, displayName: label, score, index: label === 'Right' ? 1 : 0 }]);
  }
  return {
    seq: f[1], ts: f[2], videoW: f[3], videoH: f[4], inferMs: f[5],
    res: { landmarks, worldLandmarks, handedness },
  };
}

export const HOTSPOT_TIP = 'Try connecting the PC to the iPhone hotspot.';

export function describePeerError(err) {
  const t = err?.type || '';
  if (t === 'peer-unavailable') return 'The PC was not found. Check the room code, and keep the PC page open on the Phone camera screen.';
  if (t === 'unavailable-id') return 'That room code is already in use.';
  if (t === 'browser-incompatible') return 'This browser does not support WebRTC data channels.';
  if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') {
    return 'Could not reach the PeerJS signaling server (the network may block it).';
  }
  if (t === 'webrtc' || t === 'negotiation-failed') return 'The direct connection between the phone and the PC failed.';
  return `Connection error: ${err?.message || t || err}`;
}
