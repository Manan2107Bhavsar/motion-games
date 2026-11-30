// PC side of Phone camera mode. Registers a PeerJS id from a short room code, waits for the
// phone, and turns incoming landmark frames into the same result objects the local
// MediaPipe tracker produces -> HandManager.update(res, tSec). Games never know the difference.

import {
  PEER_PREFIX, iceConfig, newRoomCode, loadPeerJs, openLandmarkChannel, decodeFrame,
  describePeerError, HOTSPOT_TIP, watchIce, iceAdvice,
} from './link.js';
import { PUBLIC_SITE_URL } from '../config.js';

const CONNECT_TIMEOUT_MS = 15000;

export class PhoneSource {
  constructor({ onResult, onState }) {
    this.onResult = onResult;
    this.onState = onState;
    this.state = 'idle';       // idle | starting | waiting | connecting | connected | reconnecting | error
    this.error = '';
    this.code = null;
    this.diag = null;          // ICE diagnostics of the current / last phone attempt
    this.attempts = 0;
    this.peer = null;
    this.conn = null;
    this.lm = null;
    this.phoneInfo = null;
    this.stats = this._freshStats();
    this._idRetries = 0;
  }

  _freshStats() {
    return {
      msgsPerSec: 0, rttMs: null, latencyMs: null, phoneInferMs: null, phoneFps: null,
      videoW: 640, videoH: 480, lost: 0, received: 0,
    };
  }

  _set(state, error = '') {
    this.state = state;
    this.error = error;
    this.onState?.(this);
  }

  get pairingUrl() {
    // On https (GitHub Pages) use this same site; on localhost use the public https copy.
    const base = location.protocol === 'https:' ? location.href : PUBLIC_SITE_URL;
    const u = new URL('phone.html', base);
    u.search = '';
    u.hash = '';
    u.searchParams.set('room', this.code || '');
    return u.href;
  }

  async start() {
    this.stop();
    this._stopped = false;
    this.diag = null;
    this.attempts = 0;
    this._set('starting');
    let Peer;
    try {
      Peer = await loadPeerJs();
    } catch (e) {
      this._set('error', 'Could not load the connection library (vendor/lib/peerjs.min.js).');
      return;
    }
    if (this._stopped) return;
    this.code = sessionStorage.getItem('mg.room') || newRoomCode();
    sessionStorage.setItem('mg.room', this.code);
    this._idRetries = 0;
    this._createPeer(Peer);
  }

  _createPeer(Peer) {
    const peer = new Peer(PEER_PREFIX + this.code, { config: iceConfig(), debug: 1 });
    this.peer = peer;
    peer.on('open', () => { if (this.state !== 'connected') this._set('waiting'); });
    peer.on('connection', (conn) => this._accept(conn));
    peer.on('disconnected', () => {
      // Lost the signaling server (not the phone). Try to re-register the same code.
      if (!this._stopped && !peer.destroyed) setTimeout(() => !peer.destroyed && peer.reconnect(), 1500);
    });
    peer.on('error', (err) => {
      if (this._stopped) return;
      if (err.type === 'unavailable-id') {
        // Usually our own previous registration (page reload) that hasn't expired yet.
        peer.destroy();
        if (++this._idRetries > 3) {
          this.code = newRoomCode();
          sessionStorage.setItem('mg.room', this.code);
          this._idRetries = 0;
        }
        setTimeout(() => !this._stopped && this._createPeer(Peer), 2000);
        this._set('starting');
        return;
      }
      if (err.type === 'peer-unavailable') return; // only relevant on the calling side
      this._set('error', `${describePeerError(err)} ${HOTSPOT_TIP}`);
    });
  }

  _accept(conn) {
    if (this.conn) { try { this.conn.close(); } catch { /* ignore */ } }
    this._closeLm();
    this.conn = conn;
    this.stats = this._freshStats();
    this._lastSeq = -1;
    this._lastT = 0;
    this._offset = null;
    this._offsetSamples = [];
    this.attempts++;
    this._set('connecting');

    const failText = (why) => `${why} ${iceAdvice(this.diag)} ${HOTSPOT_TIP}`;
    clearTimeout(this._connectTimer);
    this._connectTimer = setTimeout(() => {
      if (this.conn === conn && this.state === 'connecting') {
        this._set('error', failText('The phone found this PC, but a direct connection could not be made.'));
      }
    }, CONNECT_TIMEOUT_MS);

    const watch = () => {
      const pc = conn.peerConnection;
      if (!pc || pc._mgWatched) return;
      pc._mgWatched = true;
      this._stopIceWatch?.();
      this._stopIceWatch = watchIce(pc, (d) => {
        if (this.conn !== conn) return;
        this.diag = d;
        this.onState?.(this);   // refresh the pairing screen's live diagnostics
      });
      pc.addEventListener('iceconnectionstatechange', () => {
        if (this.conn !== conn) return;
        if (pc.iceConnectionState === 'failed') {
          this._set('error', failText('Connection to the phone failed.'));
        } else if (pc.iceConnectionState === 'disconnected' && this.state === 'connected') {
          this._set('reconnecting'); // phone locked / out of Wi-Fi: may recover by itself
        } else if ((pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') && this.lm) {
          this._set('connected');
        }
      });
    };
    watch();

    conn.on('open', () => {
      if (this.conn !== conn) return;
      clearTimeout(this._connectTimer);
      watch();
      this.lm = openLandmarkChannel(conn.peerConnection);
      this.lm.onmessage = (e) => this._onFrame(e.data);
      this.phoneInfo = conn.metadata || null;
      this._set('connected');
      this.sendConfig(this._lastConfig);
      this._startTimers();
    });
    conn.on('data', (msg) => this._onControl(msg));
    conn.on('close', () => {
      if (this.conn !== conn) return;
      this.conn = null;
      this._closeLm();
      this._stopTimers();
      if (!this._stopped) this._set('waiting');
    });
    conn.on('error', (err) => {
      if (this.conn === conn) this._set('error', `${describePeerError(err)} ${HOTSPOT_TIP}`);
    });
  }

  _closeLm() {
    if (this.lm) { try { this.lm.close(); } catch { /* ignore */ } }
    this.lm = null;
  }

  _onFrame(buf) {
    const fr = decodeFrame(buf);
    if (!fr) return;
    // Unordered channel: drop frames older than the newest one we've used.
    // A much smaller seq means the phone page restarted, so accept it and resync.
    if (fr.seq <= this._lastSeq) {
      if (this._lastSeq - fr.seq < 300) return;
      this._lastSeq = -1;
    }
    if (this._lastSeq >= 0) this.stats.lost += Math.max(0, fr.seq - this._lastSeq - 1);
    this._lastSeq = fr.seq;
    this.stats.received++;
    this._msgCount = (this._msgCount || 0) + 1;
    this.stats.videoW = fr.videoW;
    this.stats.videoH = fr.videoH;
    this.stats.phoneInferMs = fr.inferMs;

    const now = performance.now();
    let t = now;
    if (this._offset !== null) {
      const captureOnPc = fr.ts - this._offset;       // phone capture time in PC clock
      const age = now - captureOnPc;
      this.stats.latencyMs = this.stats.latencyMs === null ? age : this.stats.latencyMs * 0.9 + age * 0.1;
      t = captureOnPc;                                 // smoother timing for the filters
    }
    t = Math.max(this._lastT + 1, t);
    this._lastT = t;
    this.onResult?.(fr.res, t / 1000);
  }

  _onControl(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'pong') {
      const now = performance.now();
      const rtt = now - msg.pc;
      this.stats.rttMs = this.stats.rttMs === null ? rtt : this.stats.rttMs * 0.7 + rtt * 0.3;
      // Clock offset estimate (phone clock - PC clock); keep the sample with the lowest RTT.
      this._offsetSamples.push({ rtt, off: msg.phone - (msg.pc + rtt / 2) });
      if (this._offsetSamples.length > 15) this._offsetSamples.shift();
      this._offset = this._offsetSamples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off;
    } else if (msg.t === 'hello') {
      this.phoneInfo = msg;
      this.onState?.(this);
    } else if (msg.t === 'status') {
      this.stats.phoneFps = msg.fps;
      if (msg.facing) this.phoneInfo = { ...(this.phoneInfo || {}), facing: msg.facing };
    }
  }

  _startTimers() {
    this._stopTimers();
    let id = 0;
    const ping = () => {
      if (this.conn?.open) this.conn.send({ t: 'ping', id: ++id, pc: performance.now() });
    };
    ping();
    this._pingTimer = setInterval(ping, 1000);
    this._msgCount = 0;
    this._rateTimer = setInterval(() => { this.stats.msgsPerSec = this._msgCount; this._msgCount = 0; }, 1000);
  }

  _stopTimers() {
    clearInterval(this._pingTimer);
    clearInterval(this._rateTimer);
  }

  // Tracking settings (zoom, low-light boost, confidences, hand count) run on the phone.
  sendConfig(cfg) {
    if (cfg) this._lastConfig = cfg;
    if (this.conn?.open && this._lastConfig) this.conn.send({ t: 'config', ...this._lastConfig });
  }

  stop() {
    this._stopped = true;
    clearTimeout(this._connectTimer);
    this._stopIceWatch?.();
    this._stopTimers();
    this._closeLm();
    if (this.conn) { try { this.conn.close(); } catch { /* ignore */ } }
    this.conn = null;
    if (this.peer) { try { this.peer.destroy(); } catch { /* ignore */ } }
    this.peer = null;
    if (this.state !== 'idle') this._set('idle');
  }
}
