"""Testy rdzenia manifest → wynik (TE-4) i kontraktu v1 (TE-7). Bez sieci i bez modelu."""
import json
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator

from tender_explorer import engine_version
from tender_explorer.analyze import prompt_version
from tender_explorer.llm import LLMError, Usage
from tender_explorer.manifest import (
    AnalysisError, DownloadError, Limits, ALLOWED_HOSTS, _check_host, analyze_manifest, compute_input_hash,
    http_fetch, safe_relpath,
)

CONTRACTS = Path(__file__).resolve().parents[1] / "contracts" / "v1"
REQUEST_SCHEMA = json.loads((CONTRACTS / "analyze-request.schema.json").read_text(encoding="utf-8"))
RESPONSE_SCHEMA = json.loads((CONTRACTS / "analyze-response.schema.json").read_text(encoding="utf-8"))
LIMITS = Limits(max_file_bytes=1000, max_total_bytes=1500)
URL = "https://ezamowienia.gov.pl/x/"

LAPTOPS = [{"category": "LAPTOP", "name": "Laptop", "quantity": 12, "part": "1", "spec_summary": "i5",
            "print_formats_mentioned": [], "confidence": "WYSOKA", "bundled_with_other_item": False,
            "source_file": "opz.txt", "quote": "12 szt."}]


class Model:
    name = "gemini:gemini-3.5-flash-lite"

    def __init__(self, items=(), error=None):
        self.items, self.error, self.calls = list(items), error, 0

    def generate_json(self, system, prompt, schema):
        self.calls += 1
        if self.error:
            raise self.error
        return {"procedure_type": "PRZETARG", "acquisition_form": "ZAKUP", "items": self.items, "warnings": []}, Usage(10, 5)


def manifest(*paths, **extra):
    m = {"contract_version": "1", "request_id": "r1", "files": [{"path": p, "url": URL + str(i)} for i, p in enumerate(paths)]}
    m.update(extra)
    return m


def fetcher(bodies, failing=()):
    def fetch(entry, limit):
        if entry["url"] in failing:
            raise DownloadError("HTTP 503", 503)
        return bodies[entry["url"]]
    return fetch


BODIES = {URL + "0": "Dostawa mebli biurowych.".encode(), URL + "1": "Formularz cenowy: krzesła.".encode()}


def valid(response):
    Draft202012Validator(RESPONSE_SCHEMA).validate(response)
    return response


# --- kontrakt ---

@pytest.mark.parametrize("name", sorted(p.name for p in (CONTRACTS / "examples").glob("response_*.json")))
def test_response_examples_match_schema(name):
    valid(json.loads((CONTRACTS / "examples" / name).read_text(encoding="utf-8")))


@pytest.mark.parametrize("name", sorted(p.name for p in (CONTRACTS / "examples").glob("request*.json")))
def test_request_examples_match_schema(name):
    Draft202012Validator(REQUEST_SCHEMA).validate(json.loads((CONTRACTS / "examples" / name).read_text(encoding="utf-8")))


def test_examples_cover_all_statuses():
    statuses = {json.loads(p.read_text(encoding="utf-8"))["status"] for p in (CONTRACTS / "examples").glob("response_*.json")}
    assert statuses == {"done", "unchanged", "failed"}


def test_schema_rejects_inconsistent_responses():
    ex = json.loads((CONTRACTS / "examples" / "response_unchanged.json").read_text(encoding="utf-8"))
    ex["result"] = {"verdict": "WPISAĆ"}
    with pytest.raises(Exception):
        valid(ex)


def test_request_schema_requires_exactly_one_source():
    bad = manifest("a.txt")
    bad["files"][0]["gcs_uri"] = "gs://b/a.txt"
    with pytest.raises(Exception):
        Draft202012Validator(REQUEST_SCHEMA).validate(bad)


# --- analyze_manifest ---

def test_done_response_matches_schema_and_has_versions():
    r = valid(analyze_manifest(manifest("SWZ/a.txt", "Część 1/b.txt"), Model(), fetcher(BODIES), LIMITS))
    assert r["status"] == "done" and r["request_id"] == "r1"
    assert r["engine_version"] == engine_version() and r["prompt_version"] == prompt_version("gemini:gemini-3.5-flash-lite")
    assert r["result"]["verdict"] == "ODPUŚCIĆ"
    assert [d["path"] for d in r["downloads"]] == ["SWZ/a.txt", "Część 1/b.txt"]  # struktura folderów i polskie znaki


def test_path_with_folders_reaches_the_model_prompt():
    seen = []

    class Spy(Model):
        def generate_json(self, system, prompt, schema):
            seen.append(prompt)
            return super().generate_json(system, prompt, schema)

    analyze_manifest(manifest("Część 2/Załącznik OPZ.txt", "b.txt"), Spy(), fetcher(BODIES), LIMITS)
    assert "Część 2/Załącznik OPZ.txt" in seen[0]


def test_partial_download_blocks_skip_but_not_enter():
    m = manifest("opz.txt", "formularz.txt")
    r = valid(analyze_manifest(m, Model(), fetcher(BODIES, failing={URL + "1"}), LIMITS))
    assert r["result"]["verdict"] == "SPRAWDŹ"
    assert r["result"]["coverage"]["missing_inputs"] == ["formularz.txt"]
    assert r["downloads"][1] == {"path": "formularz.txt", "status": "failed", "note": "HTTP 503", "http_status": 503}
    lap = {URL + "0": b"Dostawa 12 szt. laptopow", URL + "1": b"x"}
    r = analyze_manifest(m, Model(LAPTOPS), fetcher(lap, failing={URL + "1"}), LIMITS)
    assert r["result"]["verdict"] == "WPISAĆ"


def test_all_downloads_failed_is_retryable_error():
    r = valid(analyze_manifest(manifest("a.txt"), Model(), fetcher(BODIES, failing={URL + "0"}), LIMITS))
    assert r["status"] == "failed" and r["error"]["code"] == "DOWNLOAD_FAILED" and r["error"]["retryable"] is True
    assert r["downloads"] == [{"path": "a.txt", "status": "failed", "note": "HTTP 503", "http_status": 503}]


def test_file_over_limit_is_treated_as_missing():
    big = {URL + "0": b"x" * 2000, URL + "1": b"Dostawa mebli"}
    r = analyze_manifest(manifest("big.txt", "ok.txt"), Model(), fetcher(big), LIMITS)
    assert r["result"]["coverage"]["missing_inputs"] == ["big.txt"]


def test_total_over_limit_fails_without_model_call():
    big = {URL + "0": b"x" * 900, URL + "1": b"y" * 900}
    model = Model()
    r = valid(analyze_manifest(manifest("a.txt", "b.txt"), model, fetcher(big), LIMITS))
    assert r["error"]["code"] == "TOO_LARGE" and model.calls == 0


def test_skip_if_unchanged_hit_and_miss():
    m = manifest("a.txt", "b.txt")
    first = analyze_manifest(m, Model(), fetcher(BODIES), LIMITS)
    skip = {k: first[k] for k in ("input_hash", "engine_version", "prompt_version")}
    model = Model()
    hit = valid(analyze_manifest({**m, "skip_if_unchanged": skip}, model, fetcher(BODIES), LIMITS))
    assert hit["status"] == "unchanged" and hit["result"] is None and model.calls == 0
    for key, value in (("input_hash", "sha256:" + "0" * 64), ("engine_version", "0.0.0"), ("prompt_version", "deadbeef")):
        model = Model()
        miss = analyze_manifest({**m, "skip_if_unchanged": {**skip, key: value}}, model, fetcher(BODIES), LIMITS)
        assert miss["status"] == "done" and model.calls == 1, key
    changed = dict(BODIES, **{URL + "1": b"zmieniona tresc"})
    assert analyze_manifest({**m, "skip_if_unchanged": skip}, Model(), fetcher(changed), LIMITS)["status"] == "done"


def test_input_hash_is_order_independent_and_depends_on_path():
    a = compute_input_hash({"a.txt": b"1", "b.txt": b"2"})
    assert a == compute_input_hash({"b.txt": b"2", "a.txt": b"1"}) and a.startswith("sha256:")
    assert a != compute_input_hash({"a.txt": b"1", "c.txt": b"2"})


@pytest.mark.parametrize("llm_message, code, retryable", [
    ("HTTP 503: overloaded", "MODEL_UNAVAILABLE", True),
    ("HTTP 429: quota", "MODEL_UNAVAILABLE", True),
    ("Błąd sieci: timeout", "MODEL_UNAVAILABLE", True),
    ("Niepoprawna odpowiedź modelu (finishReason=SAFETY): x", "MODEL_ERROR", False),
    ("HTTP 400: bad request", "MODEL_ERROR", False),
])
def test_llm_errors_map_to_codes(llm_message, code, retryable):
    r = valid(analyze_manifest(manifest("a.txt"), Model(error=LLMError(llm_message)), fetcher(BODIES), LIMITS))
    assert r["error"]["code"] == code and r["error"]["retryable"] is retryable


def test_no_readable_documents_maps_to_code():
    r = valid(analyze_manifest(manifest("a.txt"), Model(), fetcher({URL + "0": b"   "}), LIMITS))
    assert r["error"]["code"] == "NO_READABLE_DOCS"


@pytest.mark.parametrize("bad", ["../x.txt", "/etc/passwd", "C:/x.txt", "a/../../b.txt", "..\\x.txt", ""])
def test_unsafe_paths_rejected(bad):
    assert analyze_manifest(manifest(bad), Model(), fetcher(BODIES), LIMITS)["error"]["code"] == "INVALID_REQUEST"
    with pytest.raises(AnalysisError):
        safe_relpath(bad)


@pytest.mark.parametrize("bad", [
    {"contract_version": "2", "files": [{"path": "a", "url": URL}]},
    {"contract_version": "1", "files": []},
    {"contract_version": "1", "files": [{"path": "a"}]},
    {"contract_version": "1", "files": [{"path": "a", "url": URL, "gcs_uri": "gs://b/a"}]},
    {"contract_version": "1", "files": [{"path": "a", "url": URL}, {"path": "a", "url": URL + "2"}]},
])
def test_invalid_manifests(bad):
    assert analyze_manifest(bad, Model(), fetcher(BODIES), LIMITS)["error"]["code"] == "INVALID_REQUEST"


def test_too_many_files():
    m = manifest(*[f"f{i}.txt" for i in range(201)])
    assert analyze_manifest(m, Model(), fetcher(BODIES), LIMITS)["error"]["code"] == "TOO_LARGE"


def test_host_allowlist():
    for ok in ALLOWED_HOSTS:
        _check_host(f"https://{ok}/x")
    for bad in ("https://evil.example/x", "http://ezamowienia.gov.pl/x", "https://ezamowienia.gov.pl.evil.com/x", "file:///etc/passwd"):
        with pytest.raises(DownloadError):
            _check_host(bad)
    with pytest.raises(DownloadError):
        http_fetch({"path": "a", "url": "https://evil.example/x"}, 100)
    with pytest.raises(DownloadError):
        http_fetch({"path": "a", "gcs_uri": "gs://b/a"}, 100)


def _flaky(monkeypatch, errors):
    import tender_explorer.manifest as mf
    calls = []

    def once(entry, limit):
        calls.append(1)
        if len(calls) <= len(errors):
            raise errors[len(calls) - 1]
        return b"ok"
    monkeypatch.setattr(mf, "_fetch_once", once)
    monkeypatch.setattr(mf, "RETRY_DELAY_S", 0)
    return calls


@pytest.mark.parametrize("err", [DownloadError("błąd sieci: zerwane"), DownloadError("HTTP 503", 503)])
def test_http_fetch_retries_once_on_transient(monkeypatch, err):
    calls = _flaky(monkeypatch, [err])
    assert http_fetch({"path": "a", "url": URL}, 100) == b"ok" and len(calls) == 2


def test_http_fetch_gives_up_after_one_retry(monkeypatch):
    calls = _flaky(monkeypatch, [DownloadError("błąd sieci: a"), DownloadError("błąd sieci: b")])
    with pytest.raises(DownloadError):
        http_fetch({"path": "a", "url": URL}, 100)
    assert len(calls) == 2


@pytest.mark.parametrize("err", [DownloadError("HTTP 404", 404), DownloadError("adres spoza dozwolonych hostów: x")])
def test_http_fetch_no_retry_on_permanent(monkeypatch, err):
    calls = _flaky(monkeypatch, [err])
    with pytest.raises(DownloadError):
        http_fetch({"path": "a", "url": URL}, 100)
    assert len(calls) == 1
