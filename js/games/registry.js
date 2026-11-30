// The list of games shown in the menu. To add a game: create js/games/<id>.js exporting
// `export default { create(app) -> { enter, exit, update, draw, onBack } }` (a scene),
// then add one entry here.

export const GAMES = [
  {
    id: 'slice',
    title: 'Orchard Slash',
    blurb: 'Swipe through flying fruit. Avoid the bombs!',
    color: '#ff6b4a',
    icon: '🍉',
    load: null,            // Phase 3: () => import('./slice.js')
    comingIn: 'Phase 3',
  },
  {
    id: 'archery',
    title: 'Skyline Archery',
    blurb: 'Draw the bow with a pinch and hit the targets.',
    color: '#4ab8ff',
    icon: '🏹',
    load: null,            // Phase 4: () => import('./archery.js')
    comingIn: 'Phase 4',
  },
];
