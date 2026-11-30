"""Publish this folder to GitHub and GitHub Pages - no git install needed.

    python tools/publish_github.py                       # repo "motion-games", public
    python tools/publish_github.py --repo my-games
    python tools/publish_github.py --message "Phase 2"

What it does (GitHub REST API, Python standard library only):
  1. creates the repository if it doesn't exist (public, so free GitHub Pages works)
  2. uploads every project file as one commit - files that haven't changed are not re-sent
  3. turns on GitHub Pages (branch main, root folder) and prints the site address

Token: set a GitHub personal access token in the user environment variable
GITHUB_PERSONAL_ACCESS_TOKEN (the same one the GitHub MCP server uses). The token is never printed.
Classic token: scope "repo". Fine-grained: All repositories + Administration, Contents, Pages = read/write.
"""
import argparse
import base64
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
API = "https://api.github.com"
SKIP_DIRS = {".git", "__pycache__", ".claude", ".vscode", "node_modules"}
SKIP_FILES = {"desktop.ini", "Thumbs.db", ".DS_Store"}
SKIP_SUFFIXES = {".pyc", ".tmp"}


def get_token() -> str:
    for name in ("GITHUB_PERSONAL_ACCESS_TOKEN", "GITHUB_TOKEN"):
        if os.environ.get(name):
            return os.environ[name].strip()
    if sys.platform == "win32":  # set via setx / the Environment Variables dialog, not yet in this process
        import winreg
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
                for name in ("GITHUB_PERSONAL_ACCESS_TOKEN", "GITHUB_TOKEN"):
                    try:
                        value, _ = winreg.QueryValueEx(key, name)
                        if value:
                            return value.strip()
                    except FileNotFoundError:
                        pass
        except OSError:
            pass
    sys.exit("No token found. Set the user environment variable GITHUB_PERSONAL_ACCESS_TOKEN (see README).")


TOKEN = None


def api(method: str, path: str, body=None, ok404=False):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(API + path, data=data, method=method, headers={
        "Authorization": f"Bearer {TOKEN}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "motion-games-publisher",
        **({"Content-Type": "application/json"} if data else {}),
    })
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        if e.code == 404 and ok404:
            return None
        detail = e.read().decode(errors="replace")[:500]
        if e.code == 401:
            sys.exit("GitHub rejected the token (401). Check it hasn't expired and was copied fully.")
        if e.code == 403:
            sys.exit(f"GitHub refused ({method} {path}): the token lacks a permission. {detail}")
        sys.exit(f"GitHub API error {e.code} on {method} {path}: {detail}")


def project_files():
    for p in sorted(ROOT.rglob("*")):
        rel = p.relative_to(ROOT)
        if any(part in SKIP_DIRS for part in rel.parts):
            continue
        if p.is_file() and p.name not in SKIP_FILES and p.suffix not in SKIP_SUFFIXES:
            yield rel.as_posix(), p


def git_blob_sha(data: bytes) -> str:
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def main() -> None:
    global TOKEN
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default="motion-games")
    ap.add_argument("--message", default="Publish Motion Games")
    args = ap.parse_args()
    TOKEN = get_token()

    login = api("GET", "/user")["login"]
    full = f"{login}/{args.repo}"
    print(f"GitHub user: {login}")

    repo = api("GET", f"/repos/{full}", ok404=True)
    if repo is None:
        print(f"Creating public repository {full} ...")
        repo = api("POST", "/user/repos", {
            "name": args.repo,
            "description": "Webcam / iPhone hand-tracking motion games that run in the browser",
            "private": False,
            "auto_init": True,  # gives the repo a first commit so files can be added via the API
        })
        time.sleep(2)
    branch = repo.get("default_branch") or "main"

    ref = None
    for _ in range(5):  # a brand-new repo can take a moment to get its first commit
        ref = api("GET", f"/repos/{full}/git/ref/heads/{branch}", ok404=True)
        if ref:
            break
        time.sleep(2)
    if not ref:
        sys.exit(f"Branch {branch} not found in {full}.")
    parent_sha = ref["object"]["sha"]
    parent = api("GET", f"/repos/{full}/git/commits/{parent_sha}")
    existing = api("GET", f"/repos/{full}/git/trees/{parent['tree']['sha']}?recursive=1")
    remote = {e["path"]: e["sha"] for e in existing.get("tree", []) if e["type"] == "blob"}

    entries, uploaded, total_bytes = [], 0, 0
    for rel, path in project_files():
        data = path.read_bytes()
        sha = git_blob_sha(data)
        if remote.get(rel) != sha:
            print(f"  upload {rel} ({len(data) / 1024:.0f} KB)")
            blob = api("POST", f"/repos/{full}/git/blobs",
                       {"content": base64.b64encode(data).decode(), "encoding": "base64"})
            sha = blob["sha"]
            uploaded += 1
            total_bytes += len(data)
        entries.append({"path": rel, "mode": "100644", "type": "blob", "sha": sha})

    tree = api("POST", f"/repos/{full}/git/trees", {"tree": entries})  # full tree: removed files disappear
    if tree["sha"] == parent["tree"]["sha"]:
        print("No changes since the last publish.")
    else:
        commit = api("POST", f"/repos/{full}/git/commits",
                     {"message": args.message, "tree": tree["sha"], "parents": [parent_sha]})
        api("PATCH", f"/repos/{full}/git/refs/heads/{branch}", {"sha": commit["sha"]})
        print(f"Committed {len(entries)} files ({uploaded} uploaded, {total_bytes / 1048576:.1f} MB).")

    pages = api("GET", f"/repos/{full}/pages", ok404=True)
    if pages is None:
        print("Turning on GitHub Pages ...")
        pages = api("POST", f"/repos/{full}/pages", {"source": {"branch": branch, "path": "/"}})
    url = pages.get("html_url") or f"https://{login.lower()}.github.io/{args.repo}/"
    print(f"\nRepository: https://github.com/{full}")
    print(f"Site:       {url}")
    print("The site can take 1-2 minutes to update after each publish.")


if __name__ == "__main__":
    main()
