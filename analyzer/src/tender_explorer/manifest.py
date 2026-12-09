"""Rdzeń „manifest → wynik" (kontrakt v1, `contracts/v1/`).

Używany przez CLI pilotażu (`scripts/analyze_manifest.py`), a docelowo przez usługę HTTP (TE-3).
Kroki: walidacja manifestu → pobranie plików do katalogu tymczasowego → `input_hash` →
`skip_if_unchanged` → `run_pipeline`. Pliki, których nie udało się pobrać, idą do `missing_inputs`
i blokują ODPUŚĆ (TE-2). Moduł nie loguje treści dokumentów.
"""
from __future__ import annotations

import hashlib
import http.cookiejar
import json
import os
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Callable

from . import engine_version
from .analyze import prompt_version
from .llm import LLMError, LLMProvider
from .pipeline import PipelineError, run_pipeline

CONTRACT_VERSION = "1"
ALLOWED_HOSTS = frozenset({"ezamowienia.gov.pl", "platformazakupowa.pl", "www.platformazakupowa.pl"})
# Host SSO operatora platformazakupowa.pl: dozwolony tylko w łańcuchu przekierowań (nie jako adres pliku).
REDIRECT_ONLY_HOSTS = frozenset({"accounts.opennexus.com"})
USER_AGENT = "TenderExplorer/1.0 (+jednorazowe pobranie dokumentacji na zadanie uzytkownika)"
MAX_FILES = 200
DOWNLOAD_TIMEOUT_S = 60
RETRY_DELAY_S = 2


class AnalysisError(Exception):
    """Błąd, który kończy analizę kodem ze słownika z sekcji 5.2 planu."""

    def __init__(self, code: str, message: str, retryable: bool = False, downloads: list[dict] | None = None):
        super().__init__(message)
        self.code, self.message, self.retryable = code, message, retryable
        self.downloads = downloads or []  # co zdążono pobrać do chwili błędu (diagnostyka)

    def to_dict(self) -> dict:
        return {"code": self.code, "message": self.message, "retryable": self.retryable}


class DownloadError(Exception):
    def __init__(self, note: str, http_status: int | None = None):
        super().__init__(note)
        self.note, self.http_status = note, http_status


@dataclass
class Limits:
    max_file_bytes: int
    max_total_bytes: int

    @classmethod
    def from_env(cls) -> "Limits":
        mb = lambda name, default: int(float(os.environ.get(name, default)) * 1024 * 1024)  # noqa: E731
        return cls(mb("TE_MAX_FILE_MB", 50), mb("TE_MAX_TOTAL_MB", 80))


Fetcher = Callable[[dict, int], bytes]  # (wpis manifestu, limit bajtów) -> bajty; rzuca DownloadError


class _HostCheckingRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _check_host(newurl, extra_hosts=REDIRECT_ONLY_HOSTS)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _check_host(url: str, extra_hosts: frozenset = frozenset()) -> None:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or (parsed.hostname or "").lower() not in ALLOWED_HOSTS | extra_hosts:
        raise DownloadError(f"adres spoza dozwolonych hostów: {parsed.hostname}")


def _transient(exc: DownloadError) -> bool:
    return exc.note.startswith("błąd sieci") or (exc.http_status is not None and exc.http_status >= 500)


def http_fetch(entry: dict, limit: int) -> bytes:
    """Domyślny pobieracz z jedną ponowną próbą po błędzie sieci lub HTTP 5xx (platformy czasem zrywają połączenie)."""
    try:
        return _fetch_once(entry, limit)
    except DownloadError as exc:
        if not _transient(exc):
            raise
        time.sleep(RETRY_DELAY_S)
        return _fetch_once(entry, limit)


def _fetch_once(entry: dict, limit: int) -> bytes:
    """Jedno pobranie: tylko `url` z listy dozwolonych hostów (ochrona przed SSRF), także po przekierowaniach."""
    if "url" not in entry:
        raise DownloadError("brak url (gcs_uri nieobsługiwane w tej wersji)")
    _check_host(entry["url"])
    # Osobny słoik ciasteczek na każde pobranie: platformazakupowa.pl odsyła przez SSO i wraca z plikiem.
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(_HostCheckingRedirect, urllib.request.HTTPCookieProcessor(jar))
    req = urllib.request.Request(entry["url"], headers={"User-Agent": USER_AGENT})
    try:
        with opener.open(req, timeout=DOWNLOAD_TIMEOUT_S) as resp:
            data = resp.read(limit + 1)
    except urllib.error.HTTPError as exc:
        raise DownloadError(f"HTTP {exc.code}", exc.code) from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise DownloadError(f"błąd sieci: {exc}") from exc
    if len(data) > limit:
        raise DownloadError(f"plik większy niż limit {limit // (1024 * 1024)} MB")
    return data


def safe_relpath(path: str) -> PurePosixPath:
    """Ścieżka względna z manifestu: bez `..`, bez absolutnych i bez liter dysków."""
    if not isinstance(path, str) or not path.strip():
        raise AnalysisError("INVALID_REQUEST", "Pusta ścieżka pliku w manifeście.")
    norm = path.replace("\\", "/")
    p = PurePosixPath(norm)
    if p.is_absolute() or ".." in p.parts or ":" in p.parts[0] or "\x00" in norm:
        raise AnalysisError("INVALID_REQUEST", f"Niedozwolona ścieżka pliku: {path!r}")
    return p


def validate_manifest(manifest: dict) -> list[dict]:
    if not isinstance(manifest, dict) or manifest.get("contract_version") != CONTRACT_VERSION:
        raise AnalysisError("INVALID_REQUEST", f"Wymagane contract_version = {CONTRACT_VERSION!r}.")
    files = manifest.get("files")
    if not isinstance(files, list) or not files:
        raise AnalysisError("INVALID_REQUEST", "Manifest nie zawiera plików.")
    if len(files) > MAX_FILES:
        raise AnalysisError("TOO_LARGE", f"Za dużo plików w manifeście ({len(files)} > {MAX_FILES}).")
    seen = set()
    for f in files:
        if not isinstance(f, dict) or ("url" in f) == ("gcs_uri" in f):
            raise AnalysisError("INVALID_REQUEST", "Każdy plik musi mieć dokładnie jedno z pól: url, gcs_uri.")
        key = safe_relpath(f.get("path")).as_posix()
        if key in seen:
            raise AnalysisError("INVALID_REQUEST", f"Powtórzona ścieżka pliku: {key!r}")
        seen.add(key)
    return files


def compute_input_hash(contents: dict[str, bytes]) -> str:
    """SHA-256 z posortowanej po `path` listy par (path, SHA-256 bajtów)."""
    pairs = [[path, hashlib.sha256(data).hexdigest()] for path, data in sorted(contents.items())]
    return "sha256:" + hashlib.sha256(json.dumps(pairs, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


def _llm_error_to_analysis(exc: LLMError) -> AnalysisError:
    msg = str(exc)
    transient = msg.startswith(("HTTP 429", "HTTP 5", "Błąd sieci", "Wyczerpano"))
    if transient:
        return AnalysisError("MODEL_UNAVAILABLE", "Model jest chwilowo niedostępny, spróbuj później.", retryable=True)
    return AnalysisError("MODEL_ERROR", "Model zwrócił błąd lub niepoprawną odpowiedź.", retryable=False)


def analyze_manifest(
    manifest: dict, provider: LLMProvider, fetcher: Fetcher = http_fetch, limits: Limits | None = None,
    on_event: Callable[[str], None] = lambda m: None,
) -> dict:
    """Zwraca odpowiedź kontraktu v1 (`status`: done | unchanged | failed). Nie rzuca błędów domenowych."""
    request_id = manifest.get("request_id") if isinstance(manifest, dict) else None
    started = time.time()
    try:
        return _analyze(manifest, provider, fetcher, limits or Limits.from_env(), on_event, started)
    except AnalysisError as err:
        return _envelope(request_id, "failed", provider, error=err.to_dict(), downloads=err.downloads)


def _envelope(request_id, status: str, provider: LLMProvider, **extra) -> dict:
    name = getattr(provider, "name", "")
    out = {
        "contract_version": CONTRACT_VERSION, "request_id": request_id, "status": status,
        "engine_version": engine_version(), "prompt_version": prompt_version(name),
        "model": name.split(":", 1)[-1] if name else None,
        "input_hash": None, "downloads": [], "result": None, "error": None,
    }
    out.update(extra)
    return out


def _analyze(manifest, provider, fetcher, limits, on_event, started) -> dict:
    files = validate_manifest(manifest)
    request_id = manifest.get("request_id")

    contents: dict[str, bytes] = {}
    downloads: list[dict] = []
    total = 0
    for entry in files:
        path = safe_relpath(entry["path"]).as_posix()
        try:
            data = fetcher(entry, limits.max_file_bytes)
            if len(data) > limits.max_file_bytes:
                raise DownloadError(f"plik większy niż limit {limits.max_file_bytes // (1024 * 1024)} MB")
        except DownloadError as exc:
            row = {"path": path, "status": "failed", "note": exc.note}
            if exc.http_status is not None:
                row["http_status"] = exc.http_status
            downloads.append(row)
            continue
        total += len(data)
        if total > limits.max_total_bytes:
            raise AnalysisError("TOO_LARGE", "Dokumentacja jest za duża do automatycznej analizy.")
        contents[path] = data
        downloads.append({"path": path, "status": "ok", "bytes": len(data)})

    missing = [d["path"] for d in downloads if d["status"] == "failed"]
    on_event(f"Pobrano {len(contents)} z {len(files)} plików")
    if not contents:
        raise AnalysisError("DOWNLOAD_FAILED", "Nie udało się pobrać żadnego pliku z platformy.", retryable=True, downloads=downloads)

    input_hash = compute_input_hash(contents)
    name = getattr(provider, "name", "")
    skip = manifest.get("skip_if_unchanged")
    if skip and (skip.get("input_hash"), skip.get("engine_version"), skip.get("prompt_version")) == (
        input_hash, engine_version(), prompt_version(name),
    ):
        return _envelope(request_id, "unchanged", provider, input_hash=input_hash, downloads=downloads)

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "tender"
        for path, data in contents.items():
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        try:
            result = run_pipeline(root, provider, on_event, missing_inputs=missing)
        except PipelineError as exc:
            raise AnalysisError("NO_READABLE_DOCS", str(exc)) from exc
        except LLMError as exc:
            raise _llm_error_to_analysis(exc) from exc
    result["seconds"] = round(time.time() - started, 1)
    return _envelope(request_id, "done", provider, input_hash=input_hash, downloads=downloads, result=result)
