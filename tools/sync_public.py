"""Publish the current working tree to the public CreativelabsStudio repository.

The public repo has its own clean history; this copies a snapshot of the project (tracked files plus new,
not-ignored files, uncommitted changes included), checks it for personal data and secrets, then commits and
pushes it. Nothing from the private repo's history is published.

    python tools/sync_public.py --dry-run            # show what would change, publish nothing
    python tools/sync_public.py -m "Describe the change"

The public clone lives in ~/.creativelabs-public/CreativelabsStudio (created on first run).
"""
from __future__ import annotations

import argparse
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REMOTE = "https://github.com/NicoFromCreativeLabs/CreativelabsStudio.git"
DEFAULT_DEST = Path.home() / ".creativelabs-public" / "CreativelabsStudio"
TRAILER = "Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>"

# Anything matching these must never be published.
def _personal_terms() -> list[str]:
    """The maintainer's own identifiers, read from git and the OS at run time (never written into this file)."""
    terms = {Path.home().name}
    for key in ("user.email", "user.name"):
        val = subprocess.run(["git", "config", key], capture_output=True, text=True).stdout.strip()
        if val:
            terms.add(val)
            terms.update(p for p in re.split(r"[@.\s]+", val) if len(p) >= 5)
    terms.discard("noreply")
    return sorted(t for t in terms if len(t) >= 4)


_PERSONAL = _personal_terms()
FORBIDDEN = [
    (re.compile("|".join(re.escape(t) for t in _PERSONAL), re.I), "personal name / email / user folder"),
    (re.compile(r"[A-Za-z]:\\Users\\", re.I), "absolute Windows user path"),
    (re.compile(r"hf_[A-Za-z0-9]{20,}"), "Hugging Face token"),
    (re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}"), "GitHub token"),
    (re.compile(r"\bsk-[A-Za-z0-9]{20,}"), "API key"),
    (re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----"), "private key"),
]
BINARY_EXT = {".png", ".jpg", ".jpeg", ".ico", ".gif", ".zip", ".webp", ".glb", ".fbx", ".pth", ".safetensors"}


def run(args: list[str], cwd: Path, check: bool = True) -> str:
    r = subprocess.run(args, cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and r.returncode != 0:
        sys.exit(f"`{' '.join(args)}` failed:\n{r.stdout}\n{r.stderr}")
    return r.stdout


def project_files() -> list[str]:
    out = run(["git", "ls-files", "-co", "--exclude-standard", "-z"], ROOT)
    return sorted(f for f in out.split("\0") if f and (ROOT / f).is_file())


def scan(files: list[str]) -> list[str]:
    problems = []
    for rel in files:
        p = ROOT / rel
        if p.suffix.lower() in BINARY_EXT or p.name == "package-lock.json":
            continue
        text = p.read_text(encoding="utf-8", errors="ignore")
        for rx, what in FORBIDDEN:
            for m in rx.finditer(text):
                line = text.count("\n", 0, m.start()) + 1
                problems.append(f"{rel}:{line}: {what} ({m.group(0)[:24]!r})")
    return problems


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("-m", "--message", help="commit message for the public repo")
    ap.add_argument("--dest", type=Path, default=DEFAULT_DEST, help="where the public clone lives")
    ap.add_argument("--dry-run", action="store_true", help="copy and report, but do not commit or push")
    args = ap.parse_args()
    if not args.dry_run and not args.message:
        sys.exit("Give a commit message with -m (or use --dry-run).")

    files = project_files()
    problems = scan(files)
    if problems:
        print("Refusing to publish. Remove these first:")
        print("\n".join("  " + p for p in problems))
        sys.exit(1)
    print(f"Checked {len(files)} files: no personal data or secrets found.")

    dest: Path = args.dest
    if not (dest / ".git").exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        run(["git", "clone", REMOTE, str(dest)], dest.parent)
    else:
        run(["git", "pull", "--ff-only", "-q"], dest)

    keep = set(files)
    for rel in run(["git", "ls-files", "-z"], dest).split("\0"):
        if rel and rel not in keep:
            (dest / rel).unlink(missing_ok=True)
    for rel in files:
        target = dest / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / rel, target)

    run(["git", "add", "-A"], dest)
    status = run(["git", "status", "--short"], dest)
    if not status.strip():
        print("The public repo is already up to date.")
        return
    print(status)
    if args.dry_run:
        print("Dry run: nothing committed. Review the clone at", dest)
        return
    run(["git", "commit", "-q", "-m", f"{args.message}\n\n{TRAILER}"], dest)
    run(["git", "push", "-q", "origin", "HEAD:main"], dest)
    print("Published:", run(["git", "log", "--oneline", "-1"], dest).strip())


if __name__ == "__main__":
    main()
