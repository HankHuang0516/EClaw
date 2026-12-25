"""The assistant only talks: no tools reach the CLI, and the prompt offers none."""
import asyncio
import base64
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

with mock.patch.dict(os.environ, {"SUPPORT_API_KEY": "test", "DATABASE_URL": ""}):
    import proxy

# Stands in for the CLI: reports the arguments and the prompt it was given, encoded
# so that /chat does not take the action tags in the prompt for the assistant's own.
FAKE_CLI = """#!/usr/bin/env python3
import base64, json, sys
seen = json.dumps({"args": sys.argv[1:], "prompt": sys.stdin.read()})
print(json.dumps({"type": "result", "subtype": "success", "num_turns": 1,
                  "result": base64.b64encode(seen.encode()).decode()}))
"""


def decode(text):
    return json.loads(base64.b64decode(text))


class ChatOnlyTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        cli = Path(tmp.name) / "claude"
        cli.write_text(FAKE_CLI)
        cli.chmod(0o755)
        self.enterContext(mock.patch.object(proxy, "CLAUDE_BIN", str(cli)))
        self.enterContext(mock.patch.object(proxy, "SUPPORT_API_KEY", "test"))
        self.enterContext(mock.patch.object(proxy, "DATABASE_URL", "postgres://configured"))
        self.enterContext(mock.patch.object(proxy.DB_FRESHNESS, "status", return_value={"state": "live"}))
        self.enterContext(mock.patch.object(proxy.DB_FRESHNESS, "cached", return_value={"state": "live"}))

    def assertNoTools(self, args):
        self.assertEqual(args[args.index("--tools") + 1], "")
        self.assertIn("--strict-mcp-config", args)
        self.assertIn("--disable-slash-commands", args)
        self.assertNotIn("--allowedTools", args)

    def test_every_cli_run_starts_without_tools(self):
        """/chat, /analyze and the warm-up all go through run_claude_stream."""
        result = asyncio.run(proxy.run_claude_stream("hi", ["--model", "haiku"], 10))
        self.assertNoTools(decode(result["events"][-1]["result"])["args"])

    def test_chat_offers_no_tools_and_fetches_no_code(self):
        request = SimpleNamespace(headers={"authorization": "Bearer test"}, query_params={})
        image = {"data": "AAAA", "mimeType": "image/png"}
        for role in ("user", "admin"):
            with self.subTest(role=role), \
                    mock.patch.object(proxy, "_resolve_repo_auth_for_request") as auth, \
                    mock.patch.object(proxy.REPO_COPIES, "refresh_soon") as refresh:
                reply = asyncio.run(proxy.chat(
                    proxy.ChatRequest(message="hello", images=[image], device_context={"role": role}), request))
                auth.assert_not_called()
                refresh.assert_not_called()
                seen = decode(reply["response"])
                self.assertNoTools(seen["args"])
                self.assertIn("You have no tools", seen["prompt"])
                self.assertIn("which you cannot see", seen["prompt"])
                for offer in ("Bash", "Read tool", "Glob", "db_query", "DATABASE ACCESS", "use tools directly"):
                    self.assertNotIn(offer, seen["prompt"])
                self.assertIn("create_issue", seen["prompt"], "recording feedback still works")


if __name__ == "__main__":
    unittest.main()
