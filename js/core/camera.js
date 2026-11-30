// Camera discovery / opening. Remembers choice by deviceId, falls back to matching the label
// (deviceIds can change between sessions or USB ports; "Camo" keeps its label).

let stream = null;

export async function listCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'videoinput')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
}

export function pickCamera(list, saved) {
  if (!list.length) return null;
  if (saved) {
    return list.find((d) => saved.deviceId && d.deviceId === saved.deviceId)
      || list.find((d) => saved.label && d.label === saved.label)
      || list[0];
  }
  return list[0];
}

export function stopCamera() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
}

export async function openCamera(video, { deviceId = null, facingMode = null, width = 640, height = 480 } = {}) {
  stopCamera();
  const videoC = {
    width: { ideal: width },
    height: { ideal: height },
    frameRate: { ideal: 30 },
  };
  if (deviceId) videoC.deviceId = { exact: deviceId };
  else if (facingMode) videoC.facingMode = { ideal: facingMode };
  stream = await navigator.mediaDevices.getUserMedia({ video: videoC, audio: false });
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();
  if (!video.videoWidth) await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
  const track = stream.getVideoTracks()[0];
  const s = track.getSettings();
  return {
    deviceId: s.deviceId || deviceId,
    label: track.label,
    width: video.videoWidth,
    height: video.videoHeight,
    fps: s.frameRate ? Math.round(s.frameRate) : null,
  };
}

export function describeCameraError(err) {
  switch (err && err.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera permission was blocked. Click the camera icon in the address bar, allow access, then reload.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'That camera was not found. Plug it in (or start Camo) and pick it from the Camera list.';
    case 'NotReadableError':
    case 'AbortError':
      return 'The camera is busy. Close other apps using it (Teams, Zoom, Camera app, OBS) and reload.';
    default:
      return `Camera error: ${err && (err.message || err.name)}`;
  }
}
