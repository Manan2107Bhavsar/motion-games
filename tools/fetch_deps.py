"""One-time download of MediaPipe Tasks Vision (JS + WASM) and the hand model into vendor/.

Run from the project root:   python tools/fetch_deps.py
After this the app runs fully offline. Re-run only to update MediaPipe.
"""
import io
import json
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VENDOR = ROOT / "vendor" / "mediapipe"
PKG = "@mediapipe/tasks-vision"
# Pin a version here to make re-fetches reproducible ("latest" resolves on the npm registry).
VERSION = sys.argv[1] if len(sys.argv) > 1 else "latest"
MODELS = {
    "hand_landmarker.task": "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task",
}
# Small browser libraries for Phone camera mode: (npm package, file inside package, output name)
LIBS = [
    ("peerjs", "dist/peerjs.min.js", "peerjs.min.js"),
    ("qrcode-generator", "dist/qrcode.mjs", "qrcode.mjs"),
    ("@supabase/supabase-js", "dist/umd/supabase.js", "supabase.js"),  # Realtime relay fallback
]
# Only the classic (non-"module") WASM build is used; skipping the other halves the size.
WASM_FILES = {"wasm/vision_wasm_internal.js", "wasm/vision_wasm_internal.wasm"}


def fetch_npm_file(pkg: str, inner: str) -> tuple[str, bytes]:
    meta = json.loads(get(f"https://registry.npmjs.org/{pkg}/latest"))
    data = get(meta["dist"]["tarball"])
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        for m in tar.getmembers():
            if m.isfile() and m.name.split("/", 1)[-1] == inner:
                return meta["version"], tar.extractfile(m).read()
    raise SystemExit(f"{inner} not found in {pkg}")


def get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "motion-games-fetch/1.0"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def main() -> None:
    meta = json.loads(get(f"https://registry.npmjs.org/{PKG}/{VERSION}"))
    version, tarball = meta["version"], meta["dist"]["tarball"]
    print(f"{PKG} {version}: {tarball}")
    data = get(tarball)

    js_dir = VENDOR / "tasks-vision"
    # Overwrite files in place (OneDrive can lock folders, so never delete directories).
    (js_dir / "wasm").mkdir(parents=True, exist_ok=True)
    for old in (js_dir / "wasm").iterdir():
        if old.is_file() and f"wasm/{old.name}" not in WASM_FILES:
            old.unlink()

    wanted = 0
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tar:
        for m in tar.getmembers():
            if not m.isfile():
                continue
            name = m.name.removeprefix("package/")
            # Only take the ES module bundle and the vision wasm files; never trust archive paths.
            if name == "vision_bundle.mjs" or name in WASM_FILES:
                out = js_dir / name
                out.write_bytes(tar.extractfile(m).read())
                wanted += 1
                print("  ", name)
    if wanted < 1 + len(WASM_FILES):
        sys.exit("Unexpected package layout; nothing usable extracted.")

    (VENDOR / "models").mkdir(parents=True, exist_ok=True)
    for fname, url in MODELS.items():
        print("model", fname)
        (VENDOR / "models" / fname).write_bytes(get(url))

    versions = [f"{PKG} {version}"]
    lib_dir = ROOT / "vendor" / "lib"
    lib_dir.mkdir(parents=True, exist_ok=True)
    for pkg, inner, out in LIBS:
        v, content = fetch_npm_file(pkg, inner)
        (lib_dir / out).write_bytes(content)
        versions.append(f"{pkg} {v}")
        print("lib", pkg, v)

    (VENDOR / "VERSION.txt").write_text("\n".join(versions) + "\n", encoding="utf-8")
    print("Done ->", VENDOR)


if __name__ == "__main__":
    main()
