"""Cache LLM (hit, uszkodzony plik, pomijanie) i ponowienia klienta Gemini. Bez sieci."""
import io
import json
import urllib.error
from email.message import Message

import pytest

from tender_explorer import llm
from tender_explorer.llm import CachedProvider, GeminiProvider, LLMError, Usage


class Counting:
    name = "fake:m"

    def __init__(self):
        self.calls = 0

    def generate_json(self, system, prompt, schema):
        self.calls += 1
        return {"n": self.calls}, Usage(1, 1)


def cache_files(d):
    return sorted(p.name for p in d.iterdir())


def test_second_call_hits_cache(tmp_path):
    inner = Counting()
    c = CachedProvider(inner, tmp_path)
    first, u1 = c.generate_json("s", "p", {})
    second, u2 = c.generate_json("s", "p", {})
    assert first == second == {"n": 1} and inner.calls == 1 and u2.cached and not u1.cached


def test_corrupt_cache_file_is_a_miss_and_gets_repaired(tmp_path):
    inner = Counting()
    c = CachedProvider(inner, tmp_path)
    c.generate_json("s", "p", {})
    (entry,) = list(tmp_path.glob("*.json"))
    entry.write_text('{"n": 1', encoding="utf-8")  # przerwany zapis
    result, usage = c.generate_json("s", "p", {})
    assert result == {"n": 2} and not usage.cached and inner.calls == 2
    assert json.loads(entry.read_text(encoding="utf-8")) == {"n": 2}


def test_bypass_cache_always_asks_and_never_touches_entries(tmp_path):
    inner = Counting()
    normal = CachedProvider(inner, tmp_path)
    normal.generate_json("s", "p", {})
    before = {p.name: p.read_text(encoding="utf-8") for p in tmp_path.iterdir()}
    fresh = CachedProvider(inner, tmp_path, bypass_cache=True)
    assert fresh.generate_json("s", "p", {})[0] == {"n": 2}
    assert fresh.generate_json("s", "p", {})[0] == {"n": 3}
    assert {p.name: p.read_text(encoding="utf-8") for p in tmp_path.iterdir()} == before


def test_write_leaves_no_temp_files(tmp_path):
    CachedProvider(Counting(), tmp_path).generate_json("s", "p", {})
    assert all(name.endswith(".json") for name in cache_files(tmp_path))


def test_failed_write_does_not_leave_temp_file(tmp_path, monkeypatch):
    c = CachedProvider(Counting(), tmp_path)
    monkeypatch.setattr(llm.os, "replace", lambda *a: (_ for _ in ()).throw(OSError("dysk pełny")))
    with pytest.raises(OSError):
        c.generate_json("s", "p", {})
    assert cache_files(tmp_path) == []


# --- ponowienia Gemini --------------------------------------------------------------------------

def http_error(code, retry_after=None):
    headers = Message()
    if retry_after is not None:
        headers["Retry-After"] = retry_after
    return urllib.error.HTTPError("http://x", code, "err", headers, io.BytesIO(b"{}"))


class Resp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def ok_body():
    body = {"candidates": [{"content": {"parts": [{"text": '{"ok": true}'}]}}], "usageMetadata": {}}
    return Resp(json.dumps(body).encode())


def gemini_with(monkeypatch, outcomes):
    sleeps, messages = [], []
    queue = list(outcomes)

    def fake_urlopen(req, timeout=None):
        item = queue.pop(0)
        if isinstance(item, Exception):
            raise item
        return item

    monkeypatch.setattr(llm.urllib.request, "urlopen", fake_urlopen)
    monkeypatch.setattr(llm.time, "sleep", sleeps.append)
    g = GeminiProvider("m", "klucz-testowy", max_retries=3)
    g.set_notifier(messages.append)
    return g, sleeps, messages


def test_retry_announces_itself_and_succeeds(monkeypatch):
    g, sleeps, messages = gemini_with(monkeypatch, [http_error(429), http_error(503), ok_body()])
    assert g.generate_json("s", "p", {})[0] == {"ok": True}
    assert sleeps == [5, 10]
    assert len(messages) == 2 and "429" in messages[0] and "5 s" in messages[0] and "2/4" in messages[0]
    assert "klucz-testowy" not in " ".join(messages)


def test_retry_after_header_is_respected_but_capped(monkeypatch):
    g, sleeps, _ = gemini_with(monkeypatch, [http_error(429, "40"), http_error(429, "9999"), ok_body()])
    g.generate_json("s", "p", {})
    assert sleeps == [40, GeminiProvider.MAX_RETRY_AFTER]


def test_gives_up_after_max_retries_with_clear_error(monkeypatch):
    g, sleeps, messages = gemini_with(monkeypatch, [http_error(503)] * 4)
    with pytest.raises(LLMError, match="HTTP 503"):
        g.generate_json("s", "p", {})
    assert len(sleeps) == 3 and len(messages) == 3


def test_non_retryable_error_fails_immediately(monkeypatch):
    g, sleeps, messages = gemini_with(monkeypatch, [http_error(400)])
    with pytest.raises(LLMError, match="HTTP 400"):
        g.generate_json("s", "p", {})
    assert sleeps == [] and messages == []


def test_cached_provider_forwards_notifier(tmp_path, monkeypatch):
    g, _, messages = gemini_with(monkeypatch, [http_error(429), ok_body()])
    cached = CachedProvider(g, tmp_path)
    got = []
    cached.set_notifier(got.append)  # podmienia notifier ustawiony w gemini_with
    cached.generate_json("s", "p", {})
    assert len(got) == 1 and messages == []
