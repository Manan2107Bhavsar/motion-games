# Motion Games

Webcam hand-tracking games that run in the browser (Chrome or Edge). The hand tracking uses MediaPipe Hand Landmarker, and all of its files are stored in `vendor/`, so the local version works **offline**.

> Status: Phases 1–3 are done: camera, tracking, phone camera mode, calibration, the menu and **Orchard Slash**. Archery (Phase 4) is next.

## Orchard Slash (slice game)

- Fruit is tossed up from the bottom. **Swipe a hand fast through it** to slice it. Either hand works, and each one leaves a glowing trail.
- **Avoid the bombs.** Slicing a bomb costs a life, and so does letting a fruit fall back down unsliced. You have 3 lives.
- **Combos:** slice 3 or more fruit in one quick swipe (each within 0.25 s of the last) for bonus points. The rare golden *Gilded Glowfruit* is worth 3.
- It speeds up over about 2 minutes, with more fruit, shorter gaps and more bombs. Bombs only start after the first 10 seconds.
- If your hands leave the camera view, the game pauses until they return.
- Your best score is shown in the menu. Esc returns to the menu.
- A swipe only counts if it's fast enough, so moving your hand slowly into place won't slice anything. The bright ring is your blade tip.
- **Latency:** the blade is drawn slightly ahead of your hand to make up for camera and network delay. Tune it with **Prediction (ms)** in the debug panel (D). Raise it if slices feel late, as on the relay. Lower it if the trail overshoots when you stop.

## Calibration (first launch, or Recalibrate in the menu)

1. **Wave:** wave one hand side to side. This confirms the camera can see you where you'll play.
2. **Reach:** for about 6 seconds, slowly move both hands to the edges of your *comfortable* reach: up, down, left and right. That box is mapped to the whole screen. Then touch the 4 corner targets to check, and choose **Next**.
3. **Pinch:** pinch thumb and index together 3 times, opening your hand wide in between. The app learns your personal pinch thresholds and uses a gap between them, so a pinch doesn't flicker on and off. Test it on the next screen, then **pinch on Save**.

Calibration is saved separately for TV mode and projector mode. The next launch shows a big **Use last calibration** button. If you change camera or where you stand, recalibrate.

**Buttons with your hands:** hold your hand over a button until its bar fills (about 1 s), or pinch while over it. The mouse, and the arrow keys plus Enter, also work. During the wave, reach and pinch steps the buttons are mouse/keyboard only, so moving your hands can't press them. Keys there: **S** skips a step, **R** redoes it, **Enter** continues.

---

## 1. Run it on your own laptop (offline)

Double-click **`start.bat`**. It starts a small local server and opens `http://localhost:8765`.

Or run it from a terminal in this folder:

```
python serve.py
```

Leave the black server window open while you play. Close it, or press Ctrl+C, to stop.

`serve.py` uses only the Python standard library, so there's nothing to install. You need it instead of opening `index.html` directly, because browsers only allow the camera and these JavaScript modules on an `http://localhost` or `https://` page.

## 2. Phone camera mode (iPhone as the camera)

Use this on PCs with no webcam, or with no admin rights (for example a school PC).

- Hand tracking runs **on the iPhone**. Only the hand positions are sent to the PC (about 1 KB, 30 times a second). No video is sent.
- The connection is WebRTC. PeerJS's free cloud server is used only to introduce the two devices to each other, and Google's public STUN servers help them find a direct route.
- The iPhone only allows camera access on an `https://` page. So for phone mode, open the app from **GitHub Pages**: see "Publish to GitHub Pages" below.

**How to connect:**

1. On the PC, open the GitHub Pages address, e.g. `https://YOUR-NAME.github.io/motion-games/`.
2. Move the mouse to the top of the screen. Set **Source → iPhone (phone camera)**.
3. A QR code and a room code appear. On the iPhone, open the **Camera** app and scan the QR code. If scanning doesn't work, open `…/phone.html` and type the room code.
4. On the phone, tap **Start** and allow the camera. The phone keeps its screen awake while streaming (Wake Lock).
5. Stand the phone on or under the TV, facing you. The PC switches to the game as soon as data arrives.

On the phone you can tap **🔄 Switch camera** to swap between the back and front cameras. The back camera is sharper; the small preview shows what is being tracked.

**If it won't connect:**

- The PC shows the reason. The most common one is that school or office networks block direct device-to-device connections. **Try connecting the PC to the iPhone hotspot** (iPhone: Settings › Personal Hotspot; PC: pick it in the Wi-Fi list). Then retry.
- Both screens show which step is stuck: (1) connection server, (2) finding the PC, (3) direct link. They also show what each device "offers": *local network* and/or *internet (STUN)*.

**Automatic relay (for school and other locked-down networks):** some networks block device-to-device links completely. The school Wi-Fi does: we measured the PC getting zero replies from the phone. For those, the app also connects both devices to a **Supabase Realtime** channel over ordinary HTTPS, and sends the hand data through it.
- Nothing to set up: the phone tries the direct link and the relay at the same time and uses whichever works. It switches to direct if that becomes possible.
- The PC toolbar shows `● iPhone (direct)` or `● iPhone (via relay)`.
- Extra delay through the relay is about 60–70 ms. It's measured on the school network; the debug overlay (D) shows the live value.
- Free-plan budget: 2 million relay messages a month, and every relayed frame counts twice (sent + received). The phone therefore sends at full rate (30/s) only while it sees a hand, and 1/s otherwise. That gives roughly **9 hours of active play per month** on the relay. Direct links don't count. The relay project is `motion-games-relay` (Canada Central); its address and browser-safe key are in `js/config.js`.
- If the phone screen locks, the stream stops. Wake Lock normally prevents this; if it doesn't, set iPhone Settings › Display & Brightness › Auto-Lock to **Never** while playing.

## 3. Publish to GitHub Pages (no install needed)

### Option A: one command (recommended)

1. Create a GitHub token at https://github.com/settings/tokens. Choose **Tokens (classic) → Generate new token (classic)**, tick the scope **`repo`**, set an expiry, and copy the token.
2. Store it in your user account. This doesn't need admin rights. Open the Start menu, search **"environment variables"**, and open **Edit environment variables for your account**. Under *User variables*, click **New…**. Set Name to `GITHUB_PERSONAL_ACCESS_TOKEN` and Value to your token, then click **OK**.
   The GitHub MCP server in Claude Code uses the same variable; restart Claude Code to pick it up.
3. Run:

   ```
   python tools/publish_github.py
   ```

   This creates the public repo `motion-games` the first time, uploads the files, turns on Pages and prints the site address. Run the same command again to publish updates. Only changed files are sent.

### Option B: upload by hand in the browser

This only needs a web browser and a free GitHub account.

1. Sign in at https://github.com. Click **+ → New repository**.
   - Name: `motion-games` (or anything you like).
   - Choose **Public**. Free GitHub Pages needs a public repository, unless you have GitHub Pro or Education.
   - Click **Create repository**.
2. On the new, empty repository page, click the **"uploading an existing file"** link. Or use **Add file → Upload files**.
3. In File Explorer, open this project folder. Select **everything inside it**: `index.html`, `phone.html`, `styles.css`, `.nojekyll`, `serve.py`, `start.bat`, `README.md`, and the folders `js`, `vendor` and `tools`. Drag them into the upload area.
   - Drag the folders themselves, so the folder structure is kept. Chrome and Edge both support this.
   - The two largest files, about 14 MB and 7.5 MB, are under GitHub's 25 MB web-upload limit.
4. Wait until every file shows in the list. Then click **Commit changes**.
5. Go to **Settings → Pages**. Under "Build and deployment", set **Source: Deploy from a branch**, **Branch: `main`**, folder **`/ (root)`**, and click **Save**.
6. Wait 1–2 minutes and refresh the Pages settings page. It shows **"Your site is live at https://YOUR-NAME.github.io/motion-games/"**.

**Updating later:** use **Add file → Upload files** again with the changed files, then commit. Files with the same name are replaced. The site updates within a minute or two; press Ctrl+F5 to reload past the browser cache.

The GitHub Pages copy works with the PC's own webcam too, but it needs internet the first time it loads. For fully offline play, use `start.bat`.

## 4. Controls

| Key | Action |
| --- | --- |
| **F** | Fullscreen on/off (also the *Fullscreen* button) |
| **D** | Debug overlay: camera view, landmarks, pinch value, FPS, phone connection stats, tuning sliders |
| **Esc** / Backspace | Back to the menu. In fullscreen, a short press goes back; *hold* Esc to leave fullscreen. |
| **Arrows + Enter** | Move between buttons and press one. |

Fullscreen needs a real key press or click: browsers block it from hand gestures. Press **F** once at the start.

Move the mouse to the **top edge** to show the toolbar: source, camera, resolution, mirror, debug and fullscreen.

## 5. Switching cameras

- **Laptop or USB webcam:** Toolbar → **Camera** list. Your choice is remembered, and if the device ID changes it is matched again by name.
- **Camo (iPhone as a USB webcam):** start the Camo app first. "Camo" then appears in the Camera list. If it was plugged in after the page loaded, the list updates by itself.
- **iPhone over Wi-Fi (no install):** Toolbar → **Source → iPhone (phone camera)**, as described in section 2.
- **Resolution:** 640×480 is the fastest. Use 1280×720 if your hands are lost when you stand far back. You can also raise **Zoom (centre crop)** in the debug panel.

## 6. Tuning with the debug overlay (D)

- **Pinch bar:** the red marker is the "pinch on" threshold and the white marker is "pinch off". The bar turns green while pinched. Phase 2 adds pinch calibration, which sets these for you.
- **Smoothing:** *min cutoff* lower means steadier but laggier; *beta* higher means less lag on fast moves.
- **Detection confidence:** lower it in a dim room if hands aren't found. Raise it if you see ghost hands.
- **Low-light boost:** brightens the frames before tracking.
- **Phone mode stats:** link state, messages/s (~30 is ideal), round trip, capture→PC latency, and lost frames.

## Project layout

```
index.html / styles.css   PC app
phone.html                iPhone page (Phone camera mode)
serve.py / start.bat      local server
js/main.js                boot, source switching, scene manager, render loop
js/core/                  camera, tracker (MediaPipe), hands (smoothing, pinch), mapping, settings, debug
js/net/                   phone link: protocol, PC receiver, pairing screen
js/phone/                 phone page logic
js/core/input.js          hand/mouse/keyboard buttons (hover-dwell + pinch)
js/core/gestures.js       wave detector, pinch learner
js/scenes/                launch, calibrate, menu, hand test
js/games/registry.js      list of games shown in the menu (add a game = new file + one line here)
vendor/                   MediaPipe, PeerJS and QR code libraries (offline copies)
tools/fetch_deps.py       re-downloads vendor/ (only needed to update libraries)
```
