// PC screen shown in Phone camera mode until the phone is streaming:
// QR code + room code + live status, with clear errors and the hotspot tip.

import qrcode from '../../vendor/lib/qrcode.mjs';
import { describeIce } from './link.js';

const STATE_TEXT = {
  idle: '',
  starting: 'Getting a room code…',
  waiting: 'Waiting for the phone… (it connects directly, or through the relay if this network blocks that)',
  connecting: 'Phone found — connecting…',
  connected: 'Phone connected',
  reconnecting: 'Lost the phone — waiting for it to come back (is its screen still on?)…',
  error: '',
};

export class PairPanel {
  constructor({ onUseLocalCamera, onRetry }) {
    this.el = document.createElement('div');
    this.el.id = 'pairPanel';
    this.el.hidden = true;
    this.el.innerHTML = `
      <h2>Phone camera</h2>
      <div class="pair-body">
        <div class="pair-qr"></div>
        <div class="pair-info">
          <ol>
            <li>On the iPhone, open the <b>Camera</b> app and scan this code.</li>
            <li>Tap <b>Start</b> and allow the camera.</li>
            <li>Stand the phone on or under the TV, facing you.</li>
          </ol>
          <div class="pair-code">Room code <b></b></div>
          <div class="pair-url"></div>
          <div class="pair-status"></div>
          <div class="pair-diag"></div>
          <div class="pair-error" hidden></div>
          <div class="pair-actions">
            <button type="button" class="pair-retry">Retry</button>
            <button type="button" class="pair-local">Use this PC's camera instead</button>
          </div>
        </div>
      </div>
      <p class="pair-warn" hidden></p>`;
    document.body.appendChild(this.el);
    this.$ = (s) => this.el.querySelector(s);
    this.$('.pair-local').addEventListener('click', () => onUseLocalCamera());
    this.$('.pair-retry').addEventListener('click', () => onRetry());
    this._lastUrl = null;

    if (location.protocol !== 'https:') {
      const w = this.$('.pair-warn');
      w.hidden = false;
      w.textContent = 'This PC page runs locally (' + location.origin + '). The QR code opens the phone page on the '
        + 'GitHub Pages (https) copy, which works the same - just keep the PC and GitHub copies up to date.';
    }
  }

  show(visible) { this.el.hidden = !visible; }

  update(src) {
    this.$('.pair-code b').textContent = src.code || '…';
    const url = src.code ? src.pairingUrl : null;
    if (url && url !== this._lastUrl) {
      this._lastUrl = url;
      const qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      this.$('.pair-qr').innerHTML = qr.createSvgTag({ cellSize: 6, margin: 12, scalable: true });
      this.$('.pair-url').textContent = url;
    }
    let text = STATE_TEXT[src.state] ?? src.state;
    if (src.state === 'connecting' && src.attempts > 1) text += ` (attempt ${src.attempts})`;
    this.$('.pair-status').textContent = text;
    const showDiag = src.diag && ['connecting', 'error', 'reconnecting'].includes(src.state);
    this.$('.pair-diag').textContent = showDiag ? describeIce(src.diag) : '';
    const err = this.$('.pair-error');
    err.hidden = src.state !== 'error';
    err.textContent = src.error;
    this.$('.pair-retry').hidden = src.state !== 'error';
  }
}
