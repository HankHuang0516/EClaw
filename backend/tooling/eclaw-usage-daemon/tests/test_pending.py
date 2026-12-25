"""The pending queue: old or refused snapshots must not block the newer ones."""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest

import daemon


@pytest.fixture
def queue(tmp_path: Path, monkeypatch):
    pending = tmp_path / "pending"
    pending.mkdir()
    monkeypatch.setattr(daemon, "PENDING_DIR", pending)
    monkeypatch.setattr(daemon, "SET_ASIDE_DIR", tmp_path / "pending-set-aside")

    def add(name: str, age_seconds: float) -> str:
        path = pending / f"{int((time.time() - age_seconds) * 1000)}-1.json"
        path.write_text(json.dumps({"name": name}), encoding="utf-8")
        return path.name

    return add


def _server(monkeypatch, answers: dict[str, int]) -> list[str]:
    sent: list[str] = []

    def post(_url, body):
        sent.append(body["name"])
        return answers.get(body["name"], 200), None

    monkeypatch.setattr(daemon, "_post_snapshot", post)
    return sent


def _names(path: Path) -> list[str]:
    return sorted(p.name for p in path.iterdir()) if path.is_dir() else []


def test_older_than_a_day_is_set_aside_unsent(queue, monkeypatch) -> None:
    old = [queue(f"old{i}", 30 * 86400 + i) for i in range(50)]
    queue("new", 60)
    sent = _server(monkeypatch, {})
    assert daemon._drain_pending("x") == 1
    assert sent == ["new"]
    assert _names(daemon.PENDING_DIR) == []
    assert _names(daemon.SET_ASIDE_DIR) == sorted(old)


def test_refused_for_good_does_not_block_the_rest(queue, monkeypatch) -> None:
    big = queue("big", 300)
    queue("next", 200)
    sent = _server(monkeypatch, {"big": 413})
    assert daemon._drain_pending("x") == 1
    assert sent == ["big", "next"]
    assert _names(daemon.SET_ASIDE_DIR) == [big]


@pytest.mark.parametrize("status", [0, 401, 429, 500, 503])
def test_a_passing_failure_keeps_the_queue_and_its_order(queue, monkeypatch, status) -> None:
    first, second = queue("first", 300), queue("second", 200)
    sent = _server(monkeypatch, {"first": status})
    assert daemon._drain_pending("x") == 0
    assert sent == ["first"]
    assert _names(daemon.PENDING_DIR) == sorted([first, second])
    assert _names(daemon.SET_ASIDE_DIR) == []
