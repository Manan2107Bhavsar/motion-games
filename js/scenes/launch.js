// Launch screen. With a saved calibration for the current mode: big "Use last calibration"
// button (straight to the menu) + "Recalibrate". Without one: go straight into calibration,
// which starts with "wave to start".

import { getCalib } from '../core/settings.js';
import { button, el, sceneRoot, drawBackdrop, timeAgo } from '../core/ui.js';

export default {
  enter(app) {
    const calib = getCalib(app.prefs.mode);
    if (!calib?.players?.length) {
      queueMicrotask(() => app.go('calibrate', { next: 'menu', first: true }));
      return;
    }
    const root = sceneRoot(app, 'launch');
    root.append(
      el('h1', 'title', 'Motion Games'),
      el('p', 'subtitle', `${app.prefs.mode === 'tv' ? 'TV mode' : 'Projector mode'} · ${app.prefs.source === 'phone' ? 'iPhone camera' : 'PC camera'}`),
    );
    const row = el('div', 'btn-row');
    row.append(
      button('▶ Use last calibration', () => app.go('menu'), { primary: true, sub: `saved ${timeAgo(calib.savedAt || 0)}`, className: 'huge' }),
      button('↺ Recalibrate', () => app.go('calibrate', { next: 'menu' })),
    );
    root.append(row, el('p', 'hint', 'Hold your hand over a button until its bar fills, or pinch on it. Mouse and Enter work too.'));
  },

  draw(g, app) { drawBackdrop(g, app.width, app.height); },
};
