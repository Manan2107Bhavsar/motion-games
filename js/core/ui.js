// Tiny DOM helpers for scenes. Any element with [data-gesture] can be "clicked" by a hand
// (hover-dwell or pinch), by the mouse, or by the keyboard (arrows + Enter).

export function el(tag, className = '', html = '') {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (html) e.innerHTML = html;
  return e;
}

// gesture: false makes a mouse/keyboard-only button (used while the hands are busy, e.g. during
// a calibration step, so waving or pinching can't press it by accident).
export function button(label, onClick, { primary = false, sub = '', className = '', disabled = false, gesture = true } = {}) {
  const b = el('button', `gbtn${primary ? ' primary' : ''}${className ? ' ' + className : ''}${gesture ? '' : ' no-gesture'}`);
  b.type = 'button';
  b.innerHTML = sub ? `<span>${label}<small>${sub}</small></span>` : label;
  if (disabled) {
    b.disabled = true;
  } else {
    if (gesture) b.dataset.gesture = '';
    b.addEventListener('click', onClick);
  }
  return b;
}

// Shared animated background for menus and calibration.
export function drawBackdrop(g, w, h, t = performance.now() / 1000) {
  const grad = g.createLinearGradient(0, 0, w, h);
  grad.addColorStop(0, '#101530');
  grad.addColorStop(1, '#1b0f2e');
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  const blobs = [['#ff6b4a', 0.2, 0.3], ['#4ab8ff', 0.8, 0.25], ['#ffb02e', 0.65, 0.8], ['#9b6bff', 0.3, 0.75]];
  g.save();
  g.globalCompositeOperation = 'lighter';
  blobs.forEach(([c, bx, by], i) => {
    const x = (bx + 0.05 * Math.sin(t * 0.3 + i * 1.7)) * w;
    const y = (by + 0.05 * Math.cos(t * 0.25 + i)) * h;
    const r = Math.min(w, h) * 0.35;
    const rg = g.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, c + '22');
    rg.addColorStop(1, c + '00');
    g.fillStyle = rg;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  });
  g.restore();
}

export function timeAgo(ms) {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 90) return 'just now';
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

// Full-screen scene container appended to the app's UI layer.
export function sceneRoot(app, className = '') {
  const root = el('div', `scene ${className}`);
  app.ui.appendChild(root);
  return root;
}
