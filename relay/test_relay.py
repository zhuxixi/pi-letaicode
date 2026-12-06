#!/usr/bin/env python3
"""Unit tests for relay.route() — no socket, no curl."""
import importlib.util
import os
import pathlib
import unittest
from unittest import mock

_HERE = pathlib.Path(__file__).resolve().parent
_SPEC = importlib.util.spec_from_file_location("letaicode_relay", _HERE / "relay.py")
relay = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(relay)


class RouteTests(unittest.TestCase):
    def env(self, **overrides):
        base = {
            "LETAICODE_UPSTREAM": "https://gw.example.com/codex",
            "LETAICODE_CLAUDE_UPSTREAM": "https://gw.example.com/claude",
        }
        base.update(overrides)
        return mock.patch.dict(os.environ, base, clear=False)

    def test_a6_claude_prefix_is_stripped(self):
        with self.env():
            self.assertEqual(relay.route("/claude/v1/messages"), "https://gw.example.com/claude/v1/messages")

    def test_a6_other_paths_go_to_openai_upstream_unchanged(self):
        with self.env():
            self.assertEqual(relay.route("/chat/completions"), "https://gw.example.com/codex/chat/completions")
            self.assertEqual(relay.route("/models"), "https://gw.example.com/codex/models")

    def test_a6_never_doubles_the_claude_prefix(self):
        with self.env():
            self.assertNotIn("/claude/claude/", relay.route("/claude/v1/messages"))

    def test_a6_env_overrides_change_the_upstream(self):
        with self.env(LETAICODE_CLAUDE_UPSTREAM="https://other.example.com/anthropic"):
            self.assertEqual(relay.route("/claude/v1/messages"), "https://other.example.com/anthropic/v1/messages")

    def test_review_focus_1_trailing_slash_in_env_is_trimmed(self):
        with self.env(LETAICODE_CLAUDE_UPSTREAM="https://gw.example.com/claude/"):
            self.assertEqual(relay.route("/claude/v1/messages"), "https://gw.example.com/claude/v1/messages")

    def test_review_focus_2_bare_prefix_does_not_raise(self):
        with self.env():
            self.assertEqual(relay.route("/claude"), "https://gw.example.com/claude")
            self.assertEqual(relay.route("/claude/"), "https://gw.example.com/claude/")

    def test_a6_defaults_match_the_gateway(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("LETAICODE_")}
        with mock.patch.dict(os.environ, env, clear=True):
            self.assertEqual(relay.route("/claude/v1/messages"), "https://callyouai.com/claude/v1/messages")
            self.assertEqual(relay.route("/chat/completions"), "https://callyouai.com/codex/chat/completions")


class HealthTests(unittest.TestCase):
    def test_healthz_advertises_the_claude_route(self):
        import json
        self.assertEqual(json.loads(relay.health_body()), {"ok": True, "claude": True})


if __name__ == "__main__":
    unittest.main()
