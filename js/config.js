// Public HTTPS address of this app (GitHub Pages). The phone QR code always points here, because
// iPhones only allow the camera on https:// pages - even when the PC runs the app from localhost.
// Change this if you publish to a different repository name.
export const PUBLIC_SITE_URL = 'https://manan2107bhavsar.github.io/motion-games/';

// Supabase Realtime relay: used automatically in Phone camera mode when the network blocks a
// direct phone<->PC link (e.g. school Wi-Fi). Project "motion-games-relay" (ca-central-1).
// The publishable key is meant to be public (browser-safe); only Realtime Broadcast is used.
export const SUPABASE_URL = 'https://kfmomqutqzangdqsdxrb.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_sh1UJC94rk_0-98aj9NJcg_iGqr3G7a';
