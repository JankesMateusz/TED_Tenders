"""Wymienialna warstwa dostawcy LLM. Reszta kodu zna tylko `LLMProvider.generate_json`."""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Protocol

from .config import PROJECT_ROOT, load_env
from .usage import record_usage

USAGE_LOG = PROJECT_ROOT / "data" / "usage.jsonl"  # wspólny dla aplikacji i skryptów (run_extract, stability)


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0
    cached: bool = False
    thinking_tokens: int = 0  # tokeny rozumowania: rozliczane jak wyjście, ale API podaje je osobno


class LLMError(RuntimeError):
    pass


class LLMProvider(Protocol):
    name: str

    def generate_json(self, system: str, prompt: str, schema: dict) -> tuple[dict, Usage]:
        """Zwraca (obiekt JSON zgodny ze schematem, zużycie tokenów)."""


class GeminiProvider:
    """Gemini przez REST (bez SDK – mniej zależności)."""

    BASE = "https://generativelanguage.googleapis.com/v1beta/models"
    RETRY_STATUS = {429, 500, 502, 503, 504}

    MAX_RETRY_AFTER = 120  # nie czekamy dłużej niż tyle, nawet gdy serwer prosi o więcej

    def __init__(self, model: str, api_key: str, timeout: int = 600, max_retries: int = 5):
        self.model, self.api_key, self.timeout, self.max_retries = model, api_key, timeout, max_retries
        self.name = f"gemini:{model}"
        self._notify: Callable[[str], None] = lambda m: None

    def set_notifier(self, notify: Callable[[str], None]) -> None:
        """Komunikaty o ponowieniach (limit API, błąd serwera), żeby użytkownik widział, że coś trwa."""
        self._notify = notify

    def _wait(self, attempt: int, why: str, retry_after: str | None = None) -> None:
        delay = min(60, 5 * 2**attempt)
        if retry_after and retry_after.strip().isdigit():
            delay = min(self.MAX_RETRY_AFTER, max(delay, int(retry_after)))  # serwer wie lepiej niż nasz zegar
        self._notify(f"{why}, ponawiam za {delay} s (próba {attempt + 2}/{self.max_retries + 1})")
        time.sleep(delay)

    def generate_json(self, system: str, prompt: str, schema: dict) -> tuple[dict, Usage]:
        body = {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseSchema": schema,
                "temperature": 0,
            },
        }
        data = self._post(body)
        try:
            text = data["candidates"][0]["content"]["parts"][0]["text"]
            parsed = json.loads(text)
        except (KeyError, IndexError, json.JSONDecodeError) as exc:
            reason = (data.get("candidates") or [{}])[0].get("finishReason")
            raise LLMError(f"Niepoprawna odpowiedź modelu (finishReason={reason}): {exc}") from exc
        meta = data.get("usageMetadata", {})
        return parsed, Usage(
            meta.get("promptTokenCount", 0), meta.get("candidatesTokenCount", 0),
            thinking_tokens=meta.get("thoughtsTokenCount", 0),
        )

    def _post(self, body: dict) -> dict:
        url = f"{self.BASE}/{self.model}:generateContent"
        raw = json.dumps(body).encode("utf-8")
        for attempt in range(self.max_retries + 1):
            req = urllib.request.Request(
                url, raw, {"Content-Type": "application/json", "x-goog-api-key": self.api_key}
            )
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    return json.load(resp)
            except urllib.error.HTTPError as exc:
                detail = exc.read().decode("utf-8", "replace")[:400]
                if exc.code in self.RETRY_STATUS and attempt < self.max_retries:
                    self._wait(attempt, f"Limit lub błąd API (HTTP {exc.code})", exc.headers.get("Retry-After"))
                    continue
                raise LLMError(f"HTTP {exc.code}: {detail}") from exc
            except (urllib.error.URLError, TimeoutError) as exc:
                if attempt < self.max_retries:
                    self._wait(attempt, "Błąd sieci")
                    continue
                raise LLMError(f"Błąd sieci: {exc}") from exc
        raise LLMError("Wyczerpano liczbę prób")


class CachedProvider:
    """Cache odpowiedzi na dysku: to samo wejście = brak kosztu i brak zmienności.

    `bypass_cache` (test stabilności, „ponów bez cache”) pomija i odczyt, i zapis: zawsze pyta model
    i nie nadpisuje wpisów, na których opierają się porównania regresji.
    """

    def __init__(
        self, inner: LLMProvider, cache_dir: Path | None = None, bypass_cache: bool = False,
        usage_log: Path | None = None,
    ):
        self.inner = inner
        self.name = inner.name
        self.bypass_cache = bypass_cache
        self.usage_log = usage_log  # None = nie zapisujemy zużycia (testy)
        self.dir = cache_dir or PROJECT_ROOT / ".cache" / "llm"
        self.dir.mkdir(parents=True, exist_ok=True)

    def set_notifier(self, notify: Callable[[str], None]) -> None:
        if hasattr(self.inner, "set_notifier"):
            self.inner.set_notifier(notify)

    def generate_json(self, system: str, prompt: str, schema: dict) -> tuple[dict, Usage]:
        key = hashlib.sha256(json.dumps([self.name, system, prompt, schema], sort_keys=True).encode()).hexdigest()
        f = self.dir / f"{key}.json"
        if not self.bypass_cache:
            try:
                return json.loads(f.read_text(encoding="utf-8")), Usage(cached=True)
            except (FileNotFoundError, json.JSONDecodeError, UnicodeDecodeError):
                pass  # brak lub uszkodzony wpis (np. przerwany zapis) to po prostu brak trafienia
        result, usage = self.inner.generate_json(system, prompt, schema)
        if self.usage_log:
            record_usage(self.usage_log, self.name, usage)  # płatne jest każde zapytanie, także z odrzuconą potem odpowiedzią
        if not self.bypass_cache:
            self._write_atomic(f, json.dumps(result, ensure_ascii=False))
        return result, usage

    def _write_atomic(self, target: Path, text: str) -> None:
        """Zapis do pliku tymczasowego i podmiana: przerwanie nie zostawia uszkodzonego JSON-a."""
        fd, tmp = tempfile.mkstemp(dir=self.dir, suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as out:
                out.write(text)
            os.replace(tmp, target)
        except BaseException:
            Path(tmp).unlink(missing_ok=True)
            raise


def get_provider(model: str | None = None, bypass_cache: bool = False) -> LLMProvider:
    """Dostawca wybierany zmiennymi środowiskowymi: LLM_PROVIDER (domyślnie gemini), GEMINI_MODEL."""
    load_env()
    provider = os.environ.get("LLM_PROVIDER", "gemini")
    if provider != "gemini":
        raise LLMError(f"Nieobsługiwany dostawca: {provider}")
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        raise LLMError("Brak GEMINI_API_KEY (ustaw w .env lub zmiennych środowiskowych).")
    inner = GeminiProvider(model or os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite"), key)
    return CachedProvider(inner, bypass_cache=bypass_cache, usage_log=USAGE_LOG)
