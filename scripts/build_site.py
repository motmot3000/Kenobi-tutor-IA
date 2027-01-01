#!/usr/bin/env python3
"""Assemble the web version (static files only) into a folder, ready for any static hosting.

    python3 scripts/build_site.py              # → _site/
    python3 scripts/build_site.py --out DIR

DIR is emptied before the copy, so the script only replaces a folder that it built itself (it holds the marker file
.kenobi-site), or an empty one; --force also replaces another non-empty folder. It never erases the repository, a
folder that contains it, the data folder (KENOBI_DATA_DIR) or anything in it, and inside the repository it only writes
_site/.

Used by the GitHub Pages workflow. The site holds the interface, the in-browser backend (browser/), the assets, the
built-in course, and the two bridges that the page offers for download (terminal and local voice). Nothing else:
no Python server code, no tests, no data of the computer that builds it.
"""
import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FILES = ("index.html", "config.js", "styles.css", "core.js", "editor.js", "terminal.js", "vad.js", "settings.js",
         "sounds.js", "call.js", "vad-worklet.js", "tour.js", "app.js", "terminal_bridge.py", "voice_bridge.py", "LICENSE")
FOLDERS = ("assets", "browser")
MARKER = ".kenobi-site"
DATA = ("data/default-state.json", "data/plan-formation-python.md", "data/plan-formation-linux.md",
        "data/plan-formation-git.md", "data/plan-formation-javascript.md", "data/plan-formation-cpp.md",
        "account/account.js", "account/account.css")  # « Mon compte » : inactif dans la version web


def check_target(out, force=False):
    """Stop before anything is erased when `out` is not a folder this script may empty."""
    data_dir = Path(os.environ.get("KENOBI_DATA_DIR") or ROOT / "data").resolve()
    for folder in (ROOT, data_dir):
        if out == folder or out in folder.parents:
            raise SystemExit(f"{out} is, or contains, {folder}: this script never erases it. Choose another --out.")
    site = ROOT / "_site"
    in_site = out == site or site in out.parents
    if ROOT in out.parents and not in_site:
        raise SystemExit(f"{out} is inside the repository: only _site/ may be built there. Choose another --out.")
    if data_dir in out.parents and not (in_site and data_dir in site.parents):  # it may hold the repository itself
        raise SystemExit(f"{out} is inside the data folder, {data_dir}: this script never erases anything there. "
                         "Choose another --out.")
    if out.exists() and not out.is_dir():
        raise SystemExit(f"{out} is a file, not a folder.")
    if out.is_dir() and any(out.iterdir()) and not (out / MARKER).is_file() and not force:
        raise SystemExit(f"{out} is not empty and was not built by this script: nothing was erased. "
                         "Empty it yourself, or pass --force to replace it.")


def build(out, force=False):
    check_target(out, force)
    check = subprocess.run([sys.executable, str(ROOT / "scripts" / "build_browser.py"), "--check"], cwd=ROOT)
    if check.returncode:
        raise SystemExit("browser/shared.js is out of date: run python3 scripts/build_browser.py")
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    (out / MARKER).write_text("Built by scripts/build_site.py: this folder may be replaced by the next build.\n",
                              encoding="utf-8")
    for name in FILES:
        shutil.copy2(ROOT / name, out / name)
    for name in FOLDERS:
        shutil.copytree(ROOT / name, out / name, ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".DS_Store"))
    for name in DATA:
        (out / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / name, out / name)
    (out / ".nojekyll").write_text("", encoding="utf-8")  # serve every file as it is (GitHub Pages)
    config = (out / "config.js").read_text(encoding="utf-8")
    if 'window.KENOBI_BACKEND = "browser";' not in config:
        raise SystemExit("config.js must select the browser backend for a static site")
    count = sum(1 for path in out.rglob("*") if path.is_file())
    print(f"{out}: {count} files")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", default=str(ROOT / "_site"), help="output folder (default: _site)")
    parser.add_argument("--force", action="store_true",
                        help="also replace a non-empty output folder that this script did not build")
    args = parser.parse_args()
    build(Path(args.out).resolve(), args.force)


if __name__ == "__main__":
    main()
