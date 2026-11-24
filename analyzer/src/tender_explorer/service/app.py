"""Aplikacja FastAPI usługi analizy (kontrakt v1). Dostęp chroni IAM Cloud Run, nie ta warstwa.

Dostawca modelu jest składany tutaj, bez zmiany `get_provider`: cache w katalogu tymczasowym, zużycie idzie
do logów (bez treści dokumentów i cytatów, TE-8).
Uruchomienie: `uvicorn tender_explorer.service.app:create_app --factory`.
"""
from __future__ import annotations

import logging
import os
import time
import uuid
from pathlib import Path
from typing import Callable

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from .. import engine_version
from ..config import load_env
from ..llm import CachedProvider, GeminiProvider, LLMError, LLMProvider
from ..manifest import analyze_manifest
from .errors import error_body, http_status_for
from .fetch import make_fetcher

log = logging.getLogger("tender_explorer.service")


def default_provider() -> LLMProvider:
    load_env()  # lokalnie klucz z analyzer/.env; w chmurze zmienne środowiskowe mają pierwszeństwo
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        raise LLMError("Brak GEMINI_API_KEY.")
    inner = GeminiProvider(
        os.environ.get("GEMINI_MODEL", "gemini-3.5-flash-lite"), key,
        max_retries=int(os.environ.get("TE_LLM_MAX_ATTEMPTS", "3")),
    )
    return CachedProvider(inner, cache_dir=Path(os.environ.get("TE_CACHE_DIR", "/tmp/te-cache")), usage_log=None)


def create_app(provider_factory: Callable[[], LLMProvider] = default_provider, fetcher=None) -> FastAPI:
    app = FastAPI(title="Tender Explorer: usługa analizy", docs_url=None, redoc_url=None, openapi_url=None)
    fetcher = fetcher or make_fetcher(os.environ.get("TE_UPLOAD_BUCKET"))

    @app.get("/v1/health")
    def health() -> dict:
        return {"status": "ok", "engine_version": engine_version()}

    @app.post("/v1/analyze")
    async def analyze(request: Request):
        try:
            manifest = await request.json()
        except Exception:  # noqa: BLE001
            return JSONResponse(error_body("INVALID_REQUEST", "Treść żądania nie jest poprawnym JSON-em."), 400)
        request_id = manifest.get("request_id") if isinstance(manifest, dict) else None
        trace = uuid.uuid4().hex[:8]
        started = time.time()
        try:
            provider = provider_factory()
            response = await run_in_threadpool(
                analyze_manifest, manifest, provider, fetcher,
                on_event=lambda m: log.info("trace=%s %s", trace, m),
            )
        except LLMError:
            log.exception("trace=%s brak konfiguracji modelu", trace)
            return JSONResponse(error_body("CONFIG_ERROR", "Usługa nie ma poprawnej konfiguracji modelu."), 500)
        except Exception:  # noqa: BLE001 - nie zdradzamy szczegółów (mogą zawierać treść dokumentów)
            log.exception("trace=%s błąd wewnętrzny", trace)
            return JSONResponse(error_body("INTERNAL", "Błąd wewnętrzny usługi.", retryable=True), 500)
        status = http_status_for(response)
        usage = (response.get("result") or {}).get("usage") or {}
        log.info(
            "trace=%s request_id=%s status=%s http=%s code=%s seconds=%.1f tokens_in=%s tokens_out=%s",
            trace, request_id, response["status"], status, (response.get("error") or {}).get("code"),
            time.time() - started, usage.get("input_tokens"), usage.get("output_tokens"),
        )
        for download in response.get("downloads") or []:
            if download.get("status") != "ok":
                log.warning("trace=%s pobranie nieudane: %s (%s)", trace, download.get("path"), download.get("note"))
        if status != 200:
            err = response["error"]
            return JSONResponse(error_body(err["code"], err["message"], err["retryable"]), status)
        return JSONResponse(response)

    return app
