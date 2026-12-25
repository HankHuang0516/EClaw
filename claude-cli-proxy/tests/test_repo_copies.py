"""Light repo copies: what gets downloaded, how often, and what happens when it fails.

Runs real git against a throwaway repo on disk; no network.
"""
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import repo_copies
from repo_auth import ResolvedRepoAuth, build_git_auth_env, validate_repo_scope
from repo_copies import MB, RepoCopies

SCOPE = validate_repo_scope("github.com/HankHuang0516/EClaw.git")
SOURCE = ["README.md", "backend/index.js", "backend/public/AiHankApps/kids/index.html"]
MEDIA = [
    "backend/public/AiHankApps/kids/cover.webp",
    "backend/public/AiHankApps/kids/voice/a.mp3",
    "backend/public/AiHankApps/kids/film.mp4",
    "backend/public/AiHankApps/kids/b/0123abcd/content/words.json",
    "docs/shot.png",
]
HOUR = 3600


def git(*args, cwd):
    env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_NO_LAZY_FETCH": "1"}
    return subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
        cwd=cwd, env=env, check=True, capture_output=True, text=True,
    ).stdout


class RepoCopiesTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.origin = Path(tmp.name) / "origin"
        self.base = Path(tmp.name) / "repos"
        self.origin.mkdir()
        git("init", "-q", "-b", "main", cwd=self.origin)
        git("config", "uploadpack.allowFilter", "true", cwd=self.origin)
        git("config", "uploadpack.allowAnySHA1InWant", "true", cwd=self.origin)
        for path in SOURCE + MEDIA:
            self.write(path, f"first {path}")
        self.commit()

    def write(self, path, text):
        file = self.origin / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)

    def commit(self):
        git("add", "-A", cwd=self.origin)
        git("commit", "-q", "-m", "change", cwd=self.origin)

    def copies(self, **options):
        options.setdefault("keep_old_for", 0)
        return RepoCopies(self.base, lambda token: build_git_auth_env(os.environ, token, "/bin/false"), **options)

    def caller(self, token="token", url=None):
        return ResolvedRepoAuth(
            scope=SCOPE, url=url or self.origin.as_uri(), token=token, source="test", caller_id="caller-1",
        )

    def refresh(self, copies, caller):
        thread = copies.refresh_soon(caller)
        self.assertIsNotNone(thread, "a refresh was due")
        thread.join(30)
        self.assertFalse(thread.is_alive())

    def full_copy(self):
        """What the previous version of the proxy left on the volume."""
        self.base.mkdir(exist_ok=True)
        git("clone", "-q", self.origin.as_uri(), str(self.base / "caller-1"), cwd=self.base)
        return self.base / "caller-1"

    def files(self):
        copy = self.base / "caller-1"
        return sorted(str(f.relative_to(copy)) for f in copy.rglob("*") if f.is_file() and ".git" not in f.parts)

    # ── What is downloaded ──
    def test_source_is_there_and_media_is_never_downloaded(self):
        copies = self.copies()
        self.refresh(copies, self.caller())
        self.assertEqual(self.files(), sorted(SOURCE))
        copy = copies.current(self.caller())
        have = git("cat-file", "--batch-all-objects", "--batch-check=%(objectname)", cwd=copy).split()
        for path in SOURCE:
            self.assertIn(git("rev-parse", f"HEAD:{path}", cwd=self.origin).strip(), have)
        for path in MEDIA:
            self.assertNotIn(git("rev-parse", f"HEAD:{path}", cwd=self.origin).strip(), have, path)

    def test_git_commands_work_or_fail_as_the_chat_prompt_says(self):
        """Keep in step with build_code_block() in proxy.py."""
        self.write("README.md", "second")
        self.commit()
        copies = self.copies()
        self.refresh(copies, self.caller())
        copy = copies.current(self.caller())
        self.assertIn("change", git("log", "--oneline", cwd=copy))
        self.assertIn("README.md", git("log", "--name-status", "--no-renames", cwd=copy))
        for command in (["show", "--stat"], ["log", "--stat"], ["log", "-p"], ["blame", "README.md"]):
            with self.assertRaises(subprocess.CalledProcessError, msg=command):
                git(*command, cwd=copy)

    def test_full_copy_is_replaced_by_a_light_one_and_then_deleted(self):
        self.full_copy()
        self.assertIn(MEDIA[0], self.files())
        copies = self.copies()
        self.refresh(copies, self.caller())
        self.assertEqual(self.files(), sorted(SOURCE))
        self.assertEqual([p.name for p in self.base.iterdir()], ["caller-1"])

    def test_local_edits_cannot_block_a_refresh(self):
        (self.full_copy() / "README.md").write_text("edited in the copy")
        self.write("README.md", "second")
        self.commit()
        self.refresh(self.copies(), self.caller())
        self.assertEqual((self.base / "caller-1" / "README.md").read_text(), "second")

    # ── How often ──
    def test_refreshes_are_spaced_out_even_across_a_restart(self):
        copies = self.copies(refresh_every=6 * HOUR)
        self.refresh(copies, self.caller())
        self.write("README.md", "second")
        self.commit()
        self.assertIsNone(copies.refresh_soon(self.caller()))
        after_restart = self.copies(refresh_every=6 * HOUR)
        self.assertIsNone(after_restart.refresh_soon(self.caller()))

        with mock.patch.object(repo_copies.time, "time", return_value=time.time() + 7 * HOUR):
            self.refresh(copies, self.caller())
        self.assertEqual((self.base / "caller-1" / "README.md").read_text(), "second")

    def test_only_one_refresh_runs_for_a_caller(self):
        copies = self.copies(keep_old_for=1)
        self.full_copy()
        first = copies.refresh_soon(self.caller())
        self.assertIsNone(copies.refresh_soon(self.caller()))
        first.join(30)

    # ── When it fails ──
    def test_failed_refresh_keeps_the_old_copy_and_waits_before_retrying(self):
        copy = self.full_copy()
        before = self.files()
        gone = self.caller(url=(self.base / "no-such-repo").as_uri())
        copies = self.copies(retry_after=HOUR)
        self.refresh(copies, gone)
        self.assertEqual(copies.current(gone), copy)
        self.assertEqual(self.files(), before)
        self.assertEqual([p.name for p in self.base.iterdir()], ["caller-1"])
        self.assertIsNone(copies.refresh_soon(gone))
        with mock.patch.object(repo_copies.time, "time", return_value=time.time() + 2 * HOUR):
            self.refresh(copies, self.caller())
        self.assertEqual(self.files(), sorted(SOURCE))

    def test_failed_swap_puts_the_old_copy_back(self):
        copy = self.full_copy()
        before = self.files()
        rename = Path.rename

        def fail_for_the_new_copy(path, target):
            if path.name.startswith(".new-"):
                raise OSError("disk trouble")
            return rename(path, target)

        copies = self.copies()
        with mock.patch.object(Path, "rename", fail_for_the_new_copy):
            self.refresh(copies, self.caller())
        self.assertEqual(copies.current(self.caller()), copy)
        self.assertEqual(self.files(), before)

    def test_too_little_space_downloads_nothing(self):
        self.full_copy()
        before = self.files()
        copies = self.copies(free_to_start=300 * MB)
        with mock.patch.object(repo_copies.shutil, "disk_usage", return_value=mock.Mock(free=299 * MB)), \
                mock.patch.object(repo_copies.subprocess, "Popen") as popen:
            self.refresh(copies, self.caller())
        popen.assert_not_called()
        self.assertEqual(self.files(), before)

    def test_disk_filling_up_stops_the_download(self):
        self.full_copy()
        before = self.files()
        free = iter([mock.Mock(free=400 * MB)])
        with self.slow_git(), mock.patch.object(
                repo_copies.shutil, "disk_usage", side_effect=lambda _: next(free, mock.Mock(free=100 * MB))):
            self.refresh(self.copies(), self.caller())
        self.assertStopped()
        self.assertEqual(self.files(), before)

    def test_timeout_also_stops_what_git_started(self):
        self.full_copy()
        with self.slow_git():
            self.refresh(self.copies(git_timeout=0.5), self.caller())
        self.assertStopped()

    def slow_git(self):
        """A git whose download runs in a child process, as the real one does."""
        bin_dir = self.origin.parent / "bin"
        bin_dir.mkdir()
        self.finished = self.origin.parent / "download-finished"
        (bin_dir / "git").write_text(f'#!/bin/sh\n(sleep 2; touch "{self.finished}") &\nwait\n')
        (bin_dir / "git").chmod(0o755)
        return mock.patch.dict(os.environ, {"PATH": f"{bin_dir}:{os.environ['PATH']}"})

    def assertStopped(self):
        time.sleep(2.5)
        self.assertFalse(self.finished.exists(), "the download carried on after git was stopped")

    def test_restart_between_the_two_renames_loses_nothing(self):
        copy = self.full_copy()
        copy.rename(self.base / ".old-caller-1")
        (self.base / ".new-caller-2").mkdir()
        copies = self.copies()
        copies.tidy()
        self.assertEqual(copies.current(self.caller()), copy)
        for _ in range(50):
            if [p.name for p in self.base.iterdir()] == ["caller-1"]:
                break
            time.sleep(0.05)
        self.assertEqual([p.name for p in self.base.iterdir()], ["caller-1"])

    # ── Who may read it ──
    def test_no_token_only_gets_a_copy_fetched_without_one(self):
        copies = self.copies(refresh_every=0)
        self.refresh(copies, self.caller(token="token"))
        self.assertIsNone(copies.current(self.caller(token=None)))
        self.refresh(copies, self.caller(token=None))
        self.assertIsNotNone(copies.current(self.caller(token=None)))

    def test_denied_access_takes_the_copy_away_but_a_network_error_does_not(self):
        copies = self.copies(retry_after=0)
        self.refresh(self.copies(), self.caller())
        with mock.patch.object(copies, "_git", side_effect=repo_copies.CopyError("Could not resolve host")), \
                mock.patch.object(copies, "_due_at", return_value=0):
            self.refresh(copies, self.caller())
            self.assertIsNotNone(copies.current(self.caller()))
        with mock.patch.object(copies, "_git", side_effect=repo_copies.CopyError("remote: Repository not found.")), \
                mock.patch.object(copies, "_due_at", return_value=0):
            self.refresh(copies, self.caller())
        self.assertIsNone(copies.current(self.caller()))
        self.refresh(copies, self.caller())
        self.assertIsNotNone(copies.current(self.caller()))


if __name__ == "__main__":
    unittest.main()
