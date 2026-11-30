// Hand cursors drawn on the overlay canvas (above the UI layer).

export const HAND_COLORS = { left: '#3fd2ff', right: '#ffb02e', '?': '#d0d0d0' };

export function cursorRadius(w, h) { return Math.max(14, Math.min(w, h) * 0.028); }

export function drawCursors(g, hands, w, h, { dwell = null } = {}) {
  const r = cursorRadius(w, h);
  for (const hand of hands) {
    if (!hand.present) continue;
    const x = Math.min(w - 4, Math.max(4, hand.screen.x));
    const y = Math.min(h - 4, Math.max(4, hand.screen.y));
    const col = HAND_COLORS[hand.side] || HAND_COLORS['?'];
    g.save();
    g.lineWidth = Math.max(3, r * 0.18);
    g.strokeStyle = col;
    g.shadowColor = 'rgba(0,0,0,0.6)';
    g.shadowBlur = 8;
    g.beginPath();
    g.arc(x, y, hand.pinched ? r * 0.6 : r, 0, Math.PI * 2);
    if (hand.pinched) { g.fillStyle = col; g.fill(); }
    g.stroke();
    // Dwell progress ring (filled in by the gesture input system).
    const p = dwell?.get(hand.id);
    if (p > 0) {
      g.strokeStyle = '#ffffff';
      g.lineWidth = Math.max(4, r * 0.25);
      g.beginPath();
      g.arc(x, y, r * 1.35, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * p);
      g.stroke();
    }
    g.restore();
  }
}
