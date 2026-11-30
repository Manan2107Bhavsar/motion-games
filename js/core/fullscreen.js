// Fullscreen toggle. While fullscreen we ask Chrome/Edge for a keyboard lock on Escape,
// so a short Esc press reaches the app ("back to menu") instead of leaving fullscreen.
// Hold Esc (or press F) to leave fullscreen.

export function isFullscreen() { return !!document.fullscreenElement; }

export async function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      try { await navigator.keyboard?.lock?.(['Escape']); } catch { /* not supported */ }
    } else {
      try { navigator.keyboard?.unlock?.(); } catch { /* ignore */ }
      await document.exitFullscreen();
    }
  } catch (e) {
    console.warn('Fullscreen failed', e);
  }
}
