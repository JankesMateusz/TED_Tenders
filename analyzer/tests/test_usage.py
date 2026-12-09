"""Dziennik zużycia modelu i szacunek kosztu. Bez sieci."""
import json
from datetime import datetime

from fastapi.testclient import TestClient

from tender_explorer.llm import CachedProvider, Usage
from tender_explorer.usage import cost_usd, record_usage, summarize
from tender_explorer.web import create_app

NOW = datetime(2026, 11, 4, 12, 0)


class Fake:
    name = "gemini:gemini-3.5-flash-lite"

    def generate_json(self, system, prompt, schema):
        return {"ok": True}, Usage(1_000_000, 100_000, thinking_tokens=300_000)


def write(path, *records):
    path.write_text("".join(json.dumps(r) + "\n" for r in records), encoding="utf-8")


def test_only_real_requests_are_logged_not_cache_hits(tmp_path):
    log = tmp_path / "usage.jsonl"
    c = CachedProvider(Fake(), tmp_path / "cache", usage_log=log)
    c.generate_json("s", "p", {})
    c.generate_json("s", "p", {})  # z cache: bez kosztu, bez wpisu
    assert len(log.read_text(encoding="utf-8").splitlines()) == 1


def test_bypass_cache_is_logged_every_time(tmp_path):
    log = tmp_path / "usage.jsonl"
    c = CachedProvider(Fake(), tmp_path / "cache", bypass_cache=True, usage_log=log)
    c.generate_json("s", "p", {})
    c.generate_json("s", "p", {})
    assert len(log.read_text(encoding="utf-8").splitlines()) == 2


def test_no_log_by_default(tmp_path):
    CachedProvider(Fake(), tmp_path / "cache").generate_json("s", "p", {})
    assert not (tmp_path / "usage.jsonl").exists()


def test_thinking_tokens_are_billed_as_output(tmp_path):
    log = tmp_path / "usage.jsonl"
    record_usage(log, Fake.name, Usage(1_000_000, 100_000, thinking_tokens=300_000))
    total = summarize(log, NOW)["total"]
    assert total["input"] == 1_000_000 and total["output"] == 400_000
    assert total["cost_usd"] == round(0.30 + 0.4 * 2.50, 4)  # 1 mln wejścia + 0,4 mln wyjścia


def test_periods_split_by_day_and_month(tmp_path):
    log = tmp_path / "usage.jsonl"
    rec = {"provider": Fake.name, "input": 1000, "output": 10, "thinking": 0}
    write(log, {**rec, "at": "2026-11-04T09:00:00"}, {**rec, "at": "2026-11-01T09:00:00"}, {**rec, "at": "2026-10-31T23:59:00"})
    s = summarize(log, NOW)
    assert (s["today"]["requests"], s["month"]["requests"], s["total"]["requests"]) == (1, 2, 3)


def test_unknown_model_counts_tokens_but_not_cost(tmp_path):
    log = tmp_path / "usage.jsonl"
    record_usage(log, "inny:model", Usage(500, 5))
    total = summarize(log, NOW)["total"]
    assert cost_usd("inny:model", 500, 5) is None
    assert total["input"] == 500 and total["unpriced_requests"] == 1 and total["cost_usd"] == 0.0


def test_corrupt_lines_are_skipped(tmp_path):
    log = tmp_path / "usage.jsonl"
    good = json.dumps({"at": "2026-11-04T09:00:00", "provider": Fake.name, "input": 10, "output": 1, "thinking": 0})
    log.write_text(f'{{"at": "2026-11-04\nnie json\n{good}\n{{"at": "x"}}\n', encoding="utf-8")
    assert summarize(log, NOW)["total"]["requests"] == 1


def test_missing_log_is_zero(tmp_path):
    assert summarize(tmp_path / "brak.jsonl", NOW)["total"]["requests"] == 0


def test_usage_endpoint_and_optional_budget(tmp_path, monkeypatch):
    now = datetime.now().isoformat(timespec="seconds")
    write(tmp_path / "usage.jsonl", {"at": now, "provider": Fake.name, "input": 1_000_000, "output": 0, "thinking": 0})
    app = create_app(data_dir=tmp_path, provider_factory=Fake, samples_dir=tmp_path / "s")
    client = TestClient(app, base_url="http://localhost:8000")
    monkeypatch.delenv("TENDER_MONTHLY_BUDGET_USD", raising=False)
    body = client.get("/api/usage").json()
    assert body["today"]["requests"] == 1 and body["total"]["cost_usd"] == 0.3 and body["monthly_budget_usd"] is None
    monkeypatch.setenv("TENDER_MONTHLY_BUDGET_USD", "5")
    assert client.get("/api/usage").json()["monthly_budget_usd"] == 5.0
    monkeypatch.setenv("TENDER_MONTHLY_BUDGET_USD", "abc")
    assert client.get("/api/usage").json()["monthly_budget_usd"] is None
