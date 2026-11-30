// Supabase Realtime Broadcast relay for Phone camera mode.
// Used when the network blocks a direct WebRTC link. Both devices join the channel
// "mg-<room code>" over a normal HTTPS WebSocket, and the phone's landmark frames go through
// Supabase's server (about 60 ms extra on the school network).
//
// Message budget (free plan: 2M messages/month, 100/s): each relayed message counts twice
// (1 sent + 1 received), so the phone sends at full rate only while hands are visible.

import { SUPABASE_URL, SUPABASE_KEY } from '../config.js';

let libPromise = null;
function loadSupabase() {
  if (window.supabase?.createClient) return Promise.resolve(window.supabase);
  libPromise ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL('../../vendor/lib/supabase.js', import.meta.url).href;
    s.onload = () => resolve(window.supabase);
    s.onerror = () => { libPromise = null; reject(new Error('Could not load the Supabase library')); };
    document.head.appendChild(s);
  });
  return libPromise;
}

function bufToB64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function b64ToBuf(b64) {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes.buffer;
}

export class Relay {
  // role: 'pc' | 'phone'. handlers: { onFrame(buf), onControl(msg), onStatus(status, detail) }
  constructor(code, role, handlers) {
    this.code = code;
    this.role = role;
    this.h = handlers;
    this.status = 'idle';        // idle | joining | ready | error | closed
    this.client = null;
    this.ch = null;
    this.sent = 0;               // messages sent this session (for the debug overlay)
    this.received = 0;
  }

  get ready() { return this.status === 'ready'; }

  async open() {
    this._set('joining');
    let sb;
    try {
      sb = await loadSupabase();
    } catch (e) {
      this._set('error', e.message);
      return;
    }
    if (this.status === 'closed') return;
    this.client = sb.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    this.ch = this.client.channel(`mg-${this.code}`, { config: { broadcast: { self: false, ack: false } } });
    this.ch.on('broadcast', { event: 'f' }, ({ payload }) => {
      if (!payload || payload.r === this.role) return;
      this.received++;
      try { this.h.onFrame?.(b64ToBuf(payload.d)); } catch (e) { console.error(e); }
    });
    this.ch.on('broadcast', { event: 'c' }, ({ payload }) => {
      if (!payload || payload.r === this.role) return;
      this.received++;
      this.h.onControl?.(payload.m);
    });
    this.ch.subscribe((status, err) => {
      if (this.status === 'closed') return;
      if (status === 'SUBSCRIBED') this._set('ready');
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') this._set('error', err?.message || status);
      // supabase-js re-joins by itself after errors; 'ready' is reported again when it succeeds.
    });
  }

  _set(status, detail = '') {
    this.status = status;
    this.h.onStatus?.(status, detail);
  }

  sendFrame(buf) {
    if (!this.ready) return false;
    this.sent++;
    this.ch.send({ type: 'broadcast', event: 'f', payload: { r: this.role, d: bufToB64(buf) } });
    return true;
  }

  sendControl(msg) {
    if (!this.ready) return false;
    this.sent++;
    this.ch.send({ type: 'broadcast', event: 'c', payload: { r: this.role, m: msg } });
    return true;
  }

  close() {
    this._set('closed');
    try { this.client?.removeAllChannels(); } catch { /* ignore */ }
    try { this.client?.realtime?.disconnect(); } catch { /* ignore */ }
    this.client = null;
    this.ch = null;
  }
}
