"""/chat answers from the repo copy it has; it never waits for git."""
import asyncio
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

_tmp = tempfile.TemporaryDirectory()
ROOT = Path(_tmp.name)
# proxy.py reads its settings when imported.
with mock.patch.dict(os.environ, {
    "SUPPORT_API_KEY": "test", "GITHUB_TOKEN": "test", "DATABASE_URL": "",
    "HOME": str(ROOT), "REPO_BASE_DIR": str(ROOT / "repos"),
}):
    import proxy

GIT_SECONDS = 3


class ChatRepoCopyTests(unittest.TestCase):
    def setUp(self):
        bin_dir = ROOT / "bin"
        bin_dir.mkdir(exist_ok=True)
        self.calls = ROOT / "git-calls"
        self.calls.unlink(missing_ok=True)
        (bin_dir / "git").write_text(f'#!/bin/sh\necho "$@" >> "{self.calls}"\nsleep {GIT_SECONDS}\nexit 1\n')
        (bin_dir / "git").chmod(0o755)
        self.enterContext(mock.patch.dict(os.environ, {"PATH": f"{bin_dir}:{os.environ['PATH']}"}))
        self.addCleanup(self.wait_for_refreshes)

    def wait_for_refreshes(self):
        for thread in threading.enumerate():
            if thread.name.startswith("repo-"):
                thread.join(30)

    def chat(self, **fields):
        """Returns (seconds taken, the arguments Claude was started with)."""
        run = mock.AsyncMock(return_value={"events": [], "stderr": "", "timedOut": False})
        request = SimpleNamespace(headers={"authorization": "Bearer test"}, query_params={})
        started = time.monotonic()
        with mock.patch.object(proxy, "run_claude_stream", run):
            asyncio.run(proxy.chat(proxy.ChatRequest(message="hello", **fields), request))
        return time.monotonic() - started, run.await_args

    def test_chat_uses_the_copy_it_has_while_git_is_still_busy(self):
        copy = ROOT / "repos" / proxy._resolve_repo_auth_for_request().caller_id
        (copy / ".git").mkdir(parents=True)
        seconds, claude = self.chat()
        self.assertLess(seconds, GIT_SECONDS / 2, "the chat waited for git")
        self.assertEqual(claude.kwargs["cwd"], str(copy))
        self.assertIn("Read,Glob,Grep", claude.args[1][-1])
        self.assertEqual(claude.kwargs["env"]["GIT_NO_LAZY_FETCH"], "1")
        self.assertIn("This copy may be months old", claude.args[0], "a full copy has no refresh time")

        self.chat()
        self.wait_for_refreshes()
        self.assertEqual(len(self.calls.read_text().splitlines()), 1, "two chats, one refresh")

    def test_first_chat_answers_without_a_copy_instead_of_waiting(self):
        seconds, claude = self.chat(caller_device_id="new-device")
        self.assertLess(seconds, GIT_SECONDS / 2, "the chat waited for git")
        self.assertEqual(claude.kwargs["cwd"], str(Path(proxy.__file__).parent))
        self.assertNotIn("Glob", claude.args[1][-1])
        self.assertIn("SOURCE CODE: not available for this message", claude.args[0])
        self.assertNotIn("Read, Glob, Grep", claude.args[0])

    def test_admin_without_a_copy_is_not_told_to_read_the_code(self):
        _, claude = self.chat(caller_device_id="new-admin", device_context={"role": "admin"})
        self.assertIn("SOURCE CODE: not available for this message", claude.args[0])
        self.assertNotIn("Read, Glob, Grep", claude.args[0])

    def test_prompt_says_when_the_light_copy_was_fetched_and_what_git_cannot_do(self):
        copy = ROOT / "repos" / proxy._resolve_repo_auth_for_request(caller_device_id="light").caller_id
        (copy / ".git").mkdir(parents=True)
        mark = proxy.REPO_COPIES._mark_file(copy)
        mark.write_text("private")
        fetched = time.time() - 600
        os.utime(mark, (fetched, fetched))
        _, claude = self.chat(caller_device_id="light")
        self.assertIn(f"fetched {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime(fetched))}", claude.args[0])
        for command in ("git show --stat", "git log --stat", "git blame"):
            self.assertIn(command, claude.args[0])


if __name__ == "__main__":
    unittest.main()
