// PC side of Phone camera mode.
//
// Two transports, used automatically:
//   direct - WebRTC (PeerJS signaling + Google STUN). Lowest latency. Preferred.
//   relay  - Supabase Realtime Broadcast, used when the network blocks direct links
//            (e.g. school Wi-Fi). Adds ~60 ms.
// Incoming landmark frames become the same result objects the local MediaPipe tracker produces
// -> HandManager.update(res, tSec). Games never know which camera or transport is used.

import {
  PEER_PREFIX, iceConfig, newRoomCode, loadPeerJs, openLandmarkChannel, decodeFrame,
  describePeerError, HOTSPOT_TIP, watchIce, iceAdvice,
} from './link.js';
import { Relay } from './relay.js';
import { PUBLIC_SITE_URL } from '../config.js';

const CONNECT_TIMEOUT_MS = 20000;
const RELAY_SILENCE_MS = 4500;   // phone sends >= 1 frame/s on the relay; silence = phone gone

export class PhoneSource {
  constructor({ onResult, onState }) {
    this.onResult = onResult;
    this.onState = onState;
    this.state = 'idle';       // idle | starting | waiting | connecting | connected | reconnecting | error
    this.transport = null;     // null | 'direct' | 'relay'
    this.error = '';
    this.code = null;
    this.diag = null;          // ICE diagnostics of the current / last direct attempt
    this.attempts = 0;
    this.peer = null;
    this.conn = null;
    this.lm = null;
    this.relay = null;
    this.relayStatus = 'idle';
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

  get relaySent() { return this.relay?.sent || 0; }
  get relayReceived() { return this.relay?.received || 0; }

  async start() {
    this.stop();
    this._stopped = false;
    this.diag = null;
    this.attempts = 0;
    this.transport = null;
    this.stats = this._freshStats();
    this._resetTiming();
    this._set('starting');
    this.code = sessionStorage.getItem('mg.room') || newRoomCode();
    sessionStorage.setItem('mg.room', this.code);
    this._startRelay();
    this._startTimers();
    let Peer;
    try {
      Peer = await loadPeerJs();
    } catch (e) {
      if (!this.transport) this._set('error', 'Could not load the connection library (vendor/lib/peerjs.min.js).');
      return;
    }
    if (this._stopped) return;
    this._idRetries = 0;
    this._createPeer(Peer);
  }

  _resetTiming() {
    this._lastSeq = -1;
    this._lastT = 0;
    this._offset = null;
    this._offsetSamples = [];
    this._lastRelayFrame = 0;
  }

  // ---------------- relay (Supabase) ----------------
  _startRelay() {
    this.relay?.close();
    const relay = new Relay(this.code, 'pc', {
      onFrame: (buf) => this._onFrame(buf, 'relay'),
      onControl: (msg) => this._onControl(msg, 'relay'),
      onStatus: (status) => {
        if (this.relay !== relay) return;
        this.relayStatus = status;
        this.onState?.(this);
      },
    });
    this.relay = relay;
    relay.open();
  }

  _useRelay() {
    if (this.transport === 'relay') return;
    if (this.transport === 'direct' && this.lm?.readyState === 'open') return; // direct wins
    this.transport = 'relay';
    this._set('connected');
    this.sendConfig(this._lastConfig);
  }

  _relayLost() {
    if (this.transport !== 'relay') return;
    this.transport = null;
    this._set('waiting');
  }

  // ---------------- direct (PeerJS / WebRTC) ----------------
  _createPeer(Peer) {
    const peer = new Peer(PEER_PREFIX + this.code, { config: iceConfig(), debug: 1 });
    this.peer = peer;
    peer.on('open', () => { if (!this.transport && this.state !== 'connecting') this._set('waiting'); });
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
          this._startRelay();
        }
        setTimeout(() => !this._stopped && this._createPeer(Peer), 2000);
        if (!this.transport) this._set('starting');
        return;
      }
      if (err.type === 'peer-unavailable') return; // only relevant on the calling side
      this._directFailed(`${describePeerError(err)}`);
    });
  }

  // A direct-link problem only matters if the relay isn't carrying the phone.
  _directFailed(why) {
    if (this.transport === 'relay') return;
    this._set('error', `${why} ${iceAdvice(this.diag)} ${HOTSPOT_TIP}`);
  }

  _accept(conn) {
    if (this.conn) { try { this.conn.close(); } catch { /* ignore */ } }
    this._closeLm();
    this.conn = conn;
    this.attempts++;
    if (!this.transport) this._set('connecting');

    clearTimeout(this._connectTimer);
    this._connectTimer = setTimeout(() => {
      if (this.conn === conn && !conn.open) this._directFailed('The phone found this PC, but a direct connection could not be made.');
    }, CONNECT_TIMEOUT_MS);

    const watch = () => {
      const pc = conn.peerConnection;
      if (!pc || pc._mgWatched) return;
      pc._mgWatched = true;
      this._stopIceWatch?.();
      this._stopIceWatch = watchIce(pc, (d) => {
        if (this.conn !== conn) return;
        this.diag = d;
        this.onState?.(this);
      });
      pc.addEventListener('iceconnectionstatechange', () => {
        if (this.conn !== conn) return;
        const s = pc.iceConnectionState;
        if (s === 'failed') this._directFailed('Connection to the phone failed.');
        else if (s === 'disconnected' && this.transport === 'direct') this._set('reconnecting');
        else if ((s === 'connected' || s === 'completed') && this.transport === 'direct') this._set('connected');
      });
    };
    watch();

    conn.on('open', () => {
      if (this.conn !== conn) return;
      clearTimeout(this._connectTimer);
      watch();
      this.lm = openLandmarkChannel(conn.peerConnection);
      this.lm.onmessage = (e) => this._onFrame(e.data, 'direct');
      this.phoneInfo = conn.metadata || null;
      this.transport = 'direct';
      this._set('connected');
      this.sendConfig(this._lastConfig);
    });
    conn.on('data', (msg) => this._onControl(msg, 'direct'));
    conn.on('close', () => {
      if (this.conn !== conn) return;
      this.conn = null;
      this._closeLm();
      if (this.transport === 'direct') {
        this.transport = null;
        // The phone may carry on over the relay; otherwise wait for it to come back.
        if (performance.now() - this._lastRelayFrame < RELAY_SILENCE_MS) this._useRelay();
        else if (!this._stopped) this._set('waiting');
      }
    });
    conn.on('error', (err) => {
      if (this.conn === conn) this._directFailed(describePeerError(err));
    });
  }

  _closeLm() {
    if (this.lm) { try { this.lm.close(); } catch { /* ignore */ } }
    this.lm = null;
  }

  // ---------------- data ----------------
  _onFrame(buf, via) {
    if (via === 'relay') {
      this._lastRelayFrame = performance.now();
      if (this.transport !== 'direct') this._useRelay();
    }
    const fr = decodeFrame(buf);
    if (!fr) return;
    // Unordered delivery (and possibly two transports): drop frames older than the newest used.
    // A much smaller seq means the phone page restarted, so accept it and resync.
    if (fr.seq <= this._lastSeq) {
      if (this._lastSeq - fr.seq < 300) return;
      this._lastSeq = -1;
    }
    if (this._lastSeq >= 0 && via === 'direct') this.stats.lost += Math.max(0, fr.seq - this._lastSeq - 1);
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

  _onControl(msg, via) {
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
      if (via === 'relay') {
        this.relay.sendControl({ t: 'welcome' });
        this._lastRelayFrame = performance.now();
        this._resetTiming();
        this._lastRelayFrame = performance.now();
        if (this.transport !== 'direct') this._useRelay();
      }
      this.onState?.(this);
    } else if (msg.t === 'bye') {
      if (via === 'relay') this._relayLost();
    } else if (msg.t === 'status') {
      this.stats.phoneFps = msg.fps;
      if (msg.facing) this.phoneInfo = { ...(this.phoneInfo || {}), facing: msg.facing };
    }
  }

  _sendControl(msg) {
    if (this.conn?.open && this.transport === 'direct') { this.conn.send(msg); return true; }
    if (this.transport === 'relay') return this.relay?.sendControl(msg);
    return false;
  }

  _startTimers() {
    this._stopTimers();
    let id = 0, tick = 0;
    this._pingTimer = setInterval(() => {
      tick++;
      // Ping every second on direct; every 3 s on the relay (each relay message costs quota).
      if (this.transport === 'direct' || (this.transport === 'relay' && tick % 3 === 0)) {
        this._sendControl({ t: 'ping', id: ++id, pc: performance.now() });
      }
      if (this.transport === 'relay' && performance.now() - this._lastRelayFrame > RELAY_SILENCE_MS) this._relayLost();
      this.stats.msgsPerSec = this._msgCount || 0;
      this._msgCount = 0;
    }, 1000);
  }

  _stopTimers() { clearInterval(this._pingTimer); }

  // Tracking settings (zoom, low-light boost, confidences, hand count) run on the phone.
  sendConfig(cfg) {
    if (cfg) this._lastConfig = cfg;
    if (this._lastConfig) this._sendControl({ t: 'config', ...this._lastConfig });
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
    this.relay?.close();
    this.relay = null;
    this.transport = null;
    if (this.state !== 'idle') this._set('idle');
  }
}
