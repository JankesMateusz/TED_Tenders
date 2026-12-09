import os

import pytest
from fastapi.testclient import TestClient

from tender_explorer.manifest import DownloadError
from tender_explorer.service.app import create_app, default_provider
from tender_explorer.service.errors import http_status_for
from tender_explorer.service.fetch import gcs_fetch, make_fetcher, parse_gcs_uri

URL_BODY = {"contract_version": "1", "request_id": "r1", "files": [{"path": "a.pdf", "url": "https://ezamowienia.gov.pl/x"}]}


class FakeProvider:
    name = "gemini:test"

    def generate_json(self, system, prompt, schema):  # pragma: no cover
        raise AssertionError("model nie powinien być wołany")


def client(fetcher=None):
    return TestClient(create_app(provider_factory=lambda: FakeProvider(), fetcher=fetcher or (lambda e, l: b"")))


def test_health():
    r = client().get("/v1/health")
    assert r.status_code == 200 and r.json()["status"] == "ok" and r.json()["engine_version"]


def test_niepoprawny_json_to_400():
    r = client().post("/v1/analyze", content=b"nie json", headers={"content-type": "application/json"})
    assert r.status_code == 400 and r.json()["error"]["code"] == "INVALID_REQUEST"


def test_niepoprawny_manifest_to_400():
    r = client().post("/v1/analyze", json={"contract_version": "2", "files": []})
    assert r.status_code == 400 and r.json()["error"]["code"] == "INVALID_REQUEST"


def test_zaden_plik_nie_pobrany_to_200_failed():
    def fetch(entry, limit):
        raise DownloadError("HTTP 503", 503)

    r = client(fetch).post("/v1/analyze", json=URL_BODY)
    assert r.status_code == 200
    j = r.json()
    assert j["status"] == "failed" and j["error"]["code"] == "DOWNLOAD_FAILED" and j["error"]["retryable"] is True


def test_brak_klucza_modelu_to_500_config(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setattr("tender_explorer.service.app.load_env", lambda: None)
    app = create_app(provider_factory=default_provider, fetcher=lambda e, l: b"x")
    r = TestClient(app).post("/v1/analyze", json=URL_BODY)
    assert r.status_code == 500 and r.json()["error"]["code"] == "CONFIG_ERROR"


def test_nieoczekiwany_wyjatek_to_500_internal():
    def boom():
        raise RuntimeError("tajna tresc dokumentu")

    r = TestClient(create_app(provider_factory=boom, fetcher=lambda e, l: b"x")).post("/v1/analyze", json=URL_BODY)
    assert r.status_code == 500 and r.json()["error"]["code"] == "INTERNAL"
    assert "tajna" not in r.text


def test_mapowanie_http():
    assert http_status_for({"status": "done"}) == 200
    assert http_status_for({"status": "failed", "error": {"code": "MODEL_UNAVAILABLE"}}) == 503
    assert http_status_for({"status": "failed", "error": {"code": "NO_READABLE_DOCS"}}) == 200


def test_parse_gcs_uri():
    assert parse_gcs_uri("gs://b/a/b.pdf") == ("b", "a/b.pdf")
    for bad in ("gs://b", "gs:///x", "http://b/x"):
        with pytest.raises(DownloadError):
            parse_gcs_uri(bad)


class _Blob:
    def __init__(self, data, size=None):
        self.data, self.size = data, len(data) if size is None else size

    def download_as_bytes(self):
        return self.data


class _Client:
    def __init__(self, blobs):
        self.blobs = blobs

    def bucket(self, name):
        return self

    def get_blob(self, name):
        return self.blobs.get(name)


def test_gcs_fetch_ok_limit_i_kubelek():
    c = _Client({"a.txt": _Blob(b"abc"), "big": _Blob(b"x", size=10 * 1024 * 1024)})
    assert gcs_fetch({"gcs_uri": "gs://up/a.txt"}, 1024, "up", c) == b"abc"
    with pytest.raises(DownloadError, match="limit"):
        gcs_fetch({"gcs_uri": "gs://up/big"}, 1024, "up", c)
    with pytest.raises(DownloadError, match="nie istnieje"):
        gcs_fetch({"gcs_uri": "gs://up/brak"}, 1024, "up", c)
    with pytest.raises(DownloadError, match="kubełek"):
        gcs_fetch({"gcs_uri": "gs://inny/a.txt"}, 1024, "up", c)


def test_make_fetcher_wybiera_zrodlo():
    f = make_fetcher(gcs=lambda e, l: b"z gcs")
    assert f({"path": "a", "gcs_uri": "gs://b/a"}, 10) == b"z gcs"
