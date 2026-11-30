// Main menu: game tiles (with high scores), hand test, recalibrate, display mode, fullscreen.

import { getHighScore } from '../core/settings.js';
import { button, el, sceneRoot, drawBackdrop } from '../core/ui.js';
import { toggleFullscreen, isFullscreen } from '../core/fullscreen.js';
import { GAMES } from '../games/registry.js';

export default {
  enter(app) {
    const root = sceneRoot(app, 'menu');
    root.append(
      el('h1', 'title small', 'Motion Games'),
      el('p', 'subtitle', 'Choose a game — hover or pinch on a tile'),
    );

    const tiles = el('div', 'tiles');
    for (const game of GAMES) {
      const best = getHighScore(game.id);
      const ready = !!game.load;
      const t = button(
        `<span class="tile-icon">${game.icon}</span><span class="tile-title">${game.title}</span>`
          + `<span class="tile-blurb">${game.blurb}</span>`
          + `<span class="tile-best">${ready ? `Best: ${best}` : `Coming in ${game.comingIn}`}</span>`,
        () => app.go('game', { id: game.id }),
        { className: 'tile', disabled: !ready },
      );
      t.style.setProperty('--tile-color', game.color);
      tiles.appendChild(t);
    }
    const test = button(
      '<span class="tile-icon">✋</span><span class="tile-title">Hand test</span>'
        + '<span class="tile-blurb">See tracking, trails and pinches.</span><span class="tile-best">Tuning</span>',
      () => app.go('test'),
      { className: 'tile' },
    );
    test.style.setProperty('--tile-color', '#7ee081');
    tiles.appendChild(test);
    root.appendChild(tiles);

    const row = el('div', 'btn-row');
    row.append(
      button('↺ Recalibrate', () => app.go('calibrate', { next: 'menu' }), { className: 'small' }),
      button(`Mode: ${app.prefs.mode === 'tv' ? '📺 TV' : '📽 Projector'}`, () => {
        app.toast('Projector mode (corner calibration) arrives in Phase 5 — staying in TV mode.');
      }, { className: 'small' }),
      button(isFullscreen() ? '⛶ Exit fullscreen' : '⛶ Fullscreen', async () => {
        const before = isFullscreen();
        await toggleFullscreen();
        // Browsers only allow fullscreen from a real click or key press, not a hand gesture.
        if (isFullscreen() === before) app.toast('Press F (or click) to go fullscreen — browsers block it from hand gestures.');
        else app.go('menu');   // refresh the button label
      }, { className: 'small' }),
    );
    root.appendChild(row);
    root.appendChild(el('p', 'hint', 'Esc returns here from any game · D debug · F fullscreen'));
  },

  draw(g, app) { drawBackdrop(g, app.width, app.height); },
};
