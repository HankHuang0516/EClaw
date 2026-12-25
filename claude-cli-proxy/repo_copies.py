"""Light repository copies that never hold up a chat.

A chat reads whatever copy is already on disk. Bringing that copy up to date
happens on a background thread, at most once per `refresh_every`, and always
the same way: build a fresh light copy next to the current one, check it, swap
the two by renaming, then delete the old one. There is no `git pull`, so a copy
cannot get stuck on a conflict or keep growing, and a full copy left by an
older version of this proxy is replaced by the first refresh.

A light copy has the source and docs, not the media. Git downloads only the
files it checks out (`--filter=blob:none` plus sparse checkout), so images,
audio, video and the built app versions never reach the volume.

Dependency-free so it can be unit-tested without the FastAPI app.
"""

from __future__ import annotations

import logging
import os
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Callable, Optional

from repo_auth import ResolvedRepoAuth

log = logging.getLogger("claude-proxy")

MB = 1024 * 1024

# Never useful for answering a question about the code, and most of the repo's size.
MEDIA_EXTENSIONS = (
    "mp3 wav m4a ogg flac aac mp4 mov webm "
    "webp png jpg jpeg gif bmp ico icns psd pdf "
    "ttf otf woff woff2 "
    "b64 zip tgz gz jar apk aab ipa keystore"
).split()

SPARSE_PATTERNS = "\n".join([
    "/*",
    *(f"!*.{ext}" for ext in MEDIA_EXTENSIONS),
    # Built versions of the kids apps: generated output, a full set per release.
    "!/backend/public/AiHankApps/*/b/",
]) + "\n"

# What git says when the token may not read the repo, as opposed to a network
# problem. GitHub answers "not found" for a private repo.
_ACCESS_DENIED = re.compile(
    r"Authentication failed|Repository not found|could not read (?:Username|Password)|returned error: 40[13]",
    re.I,
)


class CopyError(RuntimeError):
    """A refresh could not finish. The copy in use is untouched."""


class RepoCopies:
    def __init__(
        self,
        base_dir: Path,
        git_env: Callable[[Optional[str]], dict],
        *,
        refresh_every: float = 6 * 3600,
        retry_after: float = 30 * 60,
        keep_old_for: float = 5 * 60,   # longer than any chat may run, so none loses its working directory
        git_timeout: float = 5 * 60,
        free_to_start: int = 300 * MB,  # a light copy of this repo is about 100 MB
        free_floor: int = 150 * MB,     # the volume also holds the Claude CLI's own files
    ):
        self.base_dir = base_dir
        self._git_env = git_env
        self._refresh_every = refresh_every
        self._retry_after = retry_after
        self._keep_old_for = keep_old_for
        self._git_timeout = git_timeout
        self._free_to_start = free_to_start
        self._free_floor = free_floor
        self._lock = threading.Lock()        # guards the state below and the swap; never held across git
        self._one_build = threading.Lock()   # one download at a time, whoever it is for
        self._next_try: dict[str, float] = {}
        self._running: set[str] = set()
        self._denied: set[tuple[str, bool]] = set()   # (caller, had a token)

    # ── What a chat calls ────────────────────
    def current(self, resolved: ResolvedRepoAuth) -> Optional[Path]:
        """The copy this caller may read right now, or None. Never touches the network."""
        caller, target = resolved.caller_id, self.base_dir / resolved.caller_id
        with self._lock:
            if (caller, bool(resolved.token)) in self._denied or not (target / ".git").exists():
                return None
            # The old `git pull` on every chat also proved the caller could still
            # read the repo. Without it, a caller with no token only gets a copy
            # that was itself fetched without one.
            if not resolved.token and self._mark(target) != "public":
                return None
            return target

    def refreshed_at(self, copy: Path) -> Optional[float]:
        """When this light copy was fetched. None for a full copy from an older version."""
        try:
            return self._mark_file(copy).stat().st_mtime
        except OSError:
            return None

    def refresh_soon(self, resolved: ResolvedRepoAuth) -> Optional[threading.Thread]:
        """Start a background refresh if one is due. Returns at once."""
        caller = resolved.caller_id
        with self._lock:
            if caller in self._running or time.time() < self._due_at(caller):
                return None
            self._running.add(caller)
        thread = threading.Thread(target=self._refresh, args=(resolved,), name=f"repo-{caller}", daemon=True)
        thread.start()
        return thread

    # ── Startup ──────────────────────────────
    def tidy(self) -> None:
        """Clear what a restart interrupted. Call before serving: no chat is running yet."""
        for old in self.base_dir.glob(".old-*"):
            target = self.base_dir / old.name.removeprefix(".old-")
            if not target.exists():   # stopped between the two renames
                old.rename(target)
                log.info(f"[Repo] Put back the previous copy for caller={target.name}")

        leftovers = [*self.base_dir.glob(".old-*"), *self.base_dir.glob(".new-*")]

        def delete():
            with self._one_build:
                for leftover in leftovers:
                    shutil.rmtree(leftover, ignore_errors=True)

        if leftovers:
            threading.Thread(target=delete, name="repo-tidy", daemon=True).start()

    # ── Background work ──────────────────────
    def _due_at(self, caller: str) -> float:
        if caller not in self._next_try:
            mark = self._mark_file(self.base_dir / caller)
            # No mark: no copy yet, or a full one from an older version. Due now.
            self._next_try[caller] = mark.stat().st_mtime + self._refresh_every if mark.exists() else 0
        return self._next_try[caller]

    def _refresh(self, resolved: ResolvedRepoAuth) -> None:
        caller = resolved.caller_id
        wait = self._retry_after
        try:
            with self._one_build:
                started = time.time()
                old = self._build_and_swap(resolved)
                log.info(f"[Repo] Refreshed caller={caller} in {time.time() - started:.0f}s (auth={resolved.source})")
                wait = self._refresh_every
            if old:
                time.sleep(self._keep_old_for)
                shutil.rmtree(old, ignore_errors=True)
        except Exception as e:
            log.warning(f"[Repo] Refresh failed for caller={caller}: {str(e)[:300]}")
        finally:
            with self._lock:
                self._next_try[caller] = time.time() + wait
                self._running.discard(caller)

    def _build_and_swap(self, resolved: ResolvedRepoAuth) -> Optional[Path]:
        """Returns the replaced copy, for the caller to delete."""
        caller = resolved.caller_id
        target, new, old = (self.base_dir / f"{prefix}{caller}" for prefix in ("", ".new-", ".old-"))
        self.base_dir.mkdir(parents=True, exist_ok=True)
        shutil.rmtree(new, ignore_errors=True)
        shutil.rmtree(old, ignore_errors=True)
        free = shutil.disk_usage(self.base_dir).free
        if free < self._free_to_start:
            raise CopyError(f"only {free // MB} MB free, need {self._free_to_start // MB} MB")

        try:
            try:
                self._git(resolved, "clone", "--quiet", "--no-checkout", "--depth", "50",
                          "--filter=blob:none", resolved.url, str(new))
            except CopyError as e:
                if _ACCESS_DENIED.search(str(e)):
                    with self._lock:
                        self._denied.add((caller, bool(resolved.token)))
                raise
            (new / ".git" / "info").mkdir(exist_ok=True)
            (new / ".git" / "info" / "sparse-checkout").write_text(SPARSE_PATTERNS)
            self._git(resolved, "-C", str(new), "config", "core.sparseCheckout", "true")
            self._git(resolved, "-C", str(new), "checkout", "--quiet")
            if not any(entry.name != ".git" for entry in new.iterdir()):
                raise CopyError("the new copy has no files")
            self._mark_file(new).write_text("private" if resolved.token else "public")

            with self._lock:
                had_copy = target.exists()
                if had_copy:
                    target.rename(old)
                try:
                    new.rename(target)
                except OSError:
                    if had_copy:
                        old.rename(target)
                    raise
                self._denied.discard((caller, bool(resolved.token)))
            return old if had_copy else None
        finally:
            shutil.rmtree(new, ignore_errors=True)   # already gone after a successful swap

    def _git(self, resolved: ResolvedRepoAuth, *args: str) -> None:
        """Run git, and stop it and its children on a timeout or a filling disk.

        `subprocess.run(timeout=…)` stops only git itself: the download it
        started carries on, and that is how a "timed out" pull still wrote
        gigabytes.
        """
        env = {**self._git_env(resolved.token), "LC_ALL": "C"}
        with tempfile.TemporaryFile() as err:
            proc = subprocess.Popen(
                ["git", "-c", "gc.auto=0", "-c", "maintenance.auto=false", *args],
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=err,
                env=env, start_new_session=True,
            )
            deadline = time.monotonic() + self._git_timeout
            stopped = ""
            while proc.poll() is None:
                if time.monotonic() > deadline:
                    stopped = f"git took longer than {self._git_timeout:.0f}s"
                elif shutil.disk_usage(self.base_dir).free < self._free_floor:
                    stopped = f"less than {self._free_floor // MB} MB left on the disk"
                if stopped:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
                    raise CopyError(stopped)
                time.sleep(0.1)
            if proc.returncode:
                err.seek(0)
                raise CopyError(f"git exited {proc.returncode}: {err.read().decode(errors='replace').strip()[-250:]}")

    @staticmethod
    def _mark_file(copy: Path) -> Path:
        """Marks a light copy: how it was fetched, and (mtime) when."""
        return copy / ".git" / "eclaw-light-copy"

    def _mark(self, copy: Path) -> str:
        try:
            return self._mark_file(copy).read_text()
        except OSError:
            return ""
