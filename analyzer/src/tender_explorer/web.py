"""Aplikacja WWW (POC): wgrywanie przetargów, przetwarzanie w tle, wyniki, decyzje człowieka.

Bez logowania – uruchamiaj tylko na localhost lub w sieci Tailscale (patrz HANDOFF).
Uruchomienie: python -m tender_explorer.web
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable
from urllib.parse import urlparse

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from .config import PROJECT_ROOT
from .export import apply_export, plan_export
from .llm import LLMProvider, get_provider
from .pipeline import run_pipeline
from .store import FINAL_STATUSES, RUNNING, Store
from .usage import summarize

MAX_UPLOAD_BYTES = 300 * 1024 * 1024
MAX_UPLOAD_FILES = 500
CHUNK = 1024 * 1024
STATIC = Path(__file__).parent / "static"
DEFAULT_ALLOWED_HOSTS = ("127.0.0.1", "localhost")
logger = logging.getLogger("tender_explorer")


def blind_from_env() -> bool:
    return os.environ.get("TENDER_BLIND", "").strip().lower() in ("1", "true", "tak")


def allowed_hosts_from_env() -> list[str]:
    """Dozwolone nagłówki Host (TENDER_ALLOWED_HOSTS, po przecinku), np. nazwa MagicDNS z Tailscale."""
    raw = os.environ.get("TENDER_ALLOWED_HOSTS", "")
    return [h.strip() for h in raw.split(",") if h.strip()] or list(DEFAULT_ALLOWED_HOSTS)


def budget_from_env() -> float | None:
    """Miesięczny budżet w USD (TENDER_MONTHLY_BUDGET_USD) do paska zużycia; brak lub błąd = bez paska."""
    try:
        value = float(os.environ.get("TENDER_MONTHLY_BUDGET_USD", ""))
    except ValueError:
        return None
    return value if value > 0 else None


class DecisionBody(BaseModel):
    decision: str | None  # WPISAĆ / SPRAWDŹ / ODPUŚCIĆ; None cofa decyzję
    reason: str | None = Field(None, max_length=20_000)  # notatka do przetargu (wieloliniowa)


def create_app(
    data_dir: Path | None = None,
    provider_factory: Callable[[], LLMProvider] = get_provider,
    runner: Callable = run_pipeline,
    allowed_hosts: list[str] | None = None,
    blind: bool | None = None,
    samples_dir: Path | None = None,
) -> FastAPI:
    """`blind`: ukrywa werdykt systemu do czasu zapisania decyzji człowieka (pilotaż w trybie cienia:
    bez tego zgodność byłaby zawyżona przez kotwiczenie). Domyślnie z TENDER_BLIND=1."""
    blind = blind_from_env() if blind is None else blind
    data_dir = data_dir or PROJECT_ROOT / "data"
    uploads = data_dir / "uploads"
    samples_dir = samples_dir or PROJECT_ROOT / "docs" / "samples" / "holdout"  # cel eksportu decyzji
    export_lock = threading.Lock()  # dwa równoczesne eksporty nadałyby te same numery próbek
    store = Store(data_dir / "tenders.sqlite")
    # Jeden worker: zapytania do modelu idą po kolei (limity darmowego planu).
    pool = ThreadPoolExecutor(max_workers=1)
    app = FastAPI(title="Tender Explorer (POC)")
    # Ochrona przed DNS rebinding: przy nim Origin i Host wskazują domenę atakującego,
    # więc samo porównanie ich ze sobą (niżej) nie wystarcza.
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=allowed_hosts or allowed_hosts_from_env())

    @app.middleware("http")
    async def reject_cross_site_writes(request: Request, call_next):
        # Bez logowania strona w innej karcie mogłaby wysłać formularz na localhost (CSRF).
        origin = request.headers.get("origin")
        if request.method not in ("GET", "HEAD") and origin:
            if urlparse(origin).netloc != request.headers.get("host"):
                return JSONResponse({"detail": "Niedozwolone źródło żądania."}, status_code=403)
        return await call_next(request)

    def present(t: dict | None) -> dict | None:
        """W trybie ślepym ukrywa werdykt i uzasadnienie, dopóki człowiek nie zapisał własnej decyzji."""
        if not blind or t is None or t.get("human_decision"):
            return t
        hidden = {**t, "verdict": None, "main_reason": None, "blind": True}
        if hidden.get("result"):
            hidden["result"] = {**hidden["result"], "verdict": None, "reasons": []}
        return hidden

    def process(tender_id: int, fresh: bool = False) -> None:
        store.set_status(tender_id, RUNNING)
        try:
            provider = provider_factory()
            if fresh and hasattr(provider, "bypass_cache"):
                provider.bypass_cache = True  # świeże zapytanie do modelu, bez odczytu i zapisu cache
            if hasattr(provider, "set_notifier"):  # np. „Limit API, ponawiam za 40 s” w dzienniku etapów
                provider.set_notifier(lambda m: store.add_event(tender_id, m))
            result = runner(uploads / str(tender_id), provider, lambda m: store.add_event(tender_id, m))
            # W trybie ślepym dziennik etapów (widoczny w interfejsie i w SSE) nie może zdradzać werdyktu.
            store.add_event(tender_id, "Gotowe" if blind else f"Gotowe: {result['verdict']}")
            store.finish(tender_id, result)
        except Exception as e:  # błąd jednego przetargu nie może zatrzymać kolejki
            logger.exception("Przetwarzanie przetargu %s nie powiodło się", tender_id)
            store.add_event(tender_id, f"Błąd: {e}")
            store.fail(tender_id, str(e))

    @app.post("/api/tenders", status_code=201)
    def upload(files: list[UploadFile] = File(...), name: str | None = Form(None)):
        if not files or len(files) > MAX_UPLOAD_FILES:
            raise HTTPException(400, f"Podaj od 1 do {MAX_UPLOAD_FILES} plików.")
        tender_id = store.create((name or "").strip() or Path(files[0].filename or "przetarg").name)
        target = uploads / str(tender_id)
        target.mkdir(parents=True)
        total = 0
        try:
            for i, up in enumerate(files):
                # Tylko nazwa pliku, bez katalogów od klienta. Osobny podkatalog tylko przy
                # kolizji nazw, żeby ścieżka widziana przez triaż i model pozostała oryginalna.
                safe = Path(up.filename or "plik").name or "plik"
                dest = target / safe
                if dest.exists():
                    dest = target / f"{i:03d}" / safe
                    dest.parent.mkdir()
                with open(dest, "wb") as out:
                    while chunk := up.file.read(CHUNK):
                        total += len(chunk)
                        if total > MAX_UPLOAD_BYTES:
                            raise HTTPException(413, "Przekroczono limit rozmiaru wgrywanych plików.")
                        out.write(chunk)
        except Exception:
            shutil.rmtree(target, ignore_errors=True)
            store.fail(tender_id, "Wgrywanie przerwane.")
            raise
        store.add_event(tender_id, f"Wgrano {len(files)} plików")
        pool.submit(process, tender_id)
        return {"id": tender_id}

    @app.get("/api/tenders")
    def list_tenders():
        return [present(t) for t in store.list()]

    @app.get("/api/tenders/{tender_id}")
    def get_tender(tender_id: int):
        t = store.get(tender_id)
        if not t:
            raise HTTPException(404, "Nie ma takiego przetargu.")
        return present(t)

    @app.get("/api/tenders/{tender_id}/events")
    async def stream_events(tender_id: int):
        """Strumień etapów (Server-Sent Events); kończy się po zakończeniu przetwarzania."""
        if not store.get(tender_id):
            raise HTTPException(404, "Nie ma takiego przetargu.")

        async def gen():
            sent = 0
            while True:
                t = store.get(tender_id)
                for ev in t["events"][sent:]:
                    yield f"data: {json.dumps(ev, ensure_ascii=False)}\n\n"
                sent = len(t["events"])
                if t["status"] in FINAL_STATUSES:
                    yield f"event: end\ndata: {json.dumps({'status': t['status']})}\n\n"
                    return
                await asyncio.sleep(0.5)

        return StreamingResponse(gen(), media_type="text/event-stream")

    @app.post("/api/tenders/{tender_id}/rerun", status_code=202)
    def rerun(tender_id: int, fresh: bool = False):
        """Ponawia analizę na wgranych plikach (np. po błędzie API albo zmianie promptu).

        `?fresh=1` pomija cache odpowiedzi modelu (test stabilności: ten sam przetarg, nowe zapytanie)."""
        if not store.get(tender_id):
            raise HTTPException(404, "Nie ma takiego przetargu.")
        if not (uploads / str(tender_id)).is_dir():
            raise HTTPException(410, "Wgrane pliki tego przetargu zostały usunięte.")
        if not store.reset_for_rerun(tender_id):
            raise HTTPException(409, "Przetwarzanie jeszcze trwa.")
        store.add_event(tender_id, "Ponowna analiza" + (" (bez cache)" if fresh else ""))
        pool.submit(process, tender_id, fresh)
        return {"id": tender_id}

    @app.delete("/api/tenders/{tender_id}", status_code=204)
    def delete_tender(tender_id: int):
        """Usuwa przetarg, jego decyzję i wgrane pliki (nieodwracalnie)."""
        if not store.get(tender_id):
            raise HTTPException(404, "Nie ma takiego przetargu.")
        if not store.delete(tender_id):
            raise HTTPException(409, "Przetwarzanie jeszcze trwa.")
        shutil.rmtree(uploads / str(tender_id), ignore_errors=True)
        return Response(status_code=204)

    @app.put("/api/tenders/{tender_id}/decision")
    def set_decision(tender_id: int, body: DecisionBody):
        try:
            found = store.set_decision(tender_id, body.decision, body.reason)
        except ValueError as e:
            raise HTTPException(422, str(e))
        if not found:
            raise HTTPException(404, "Nie ma takiego przetargu.")
        return present(store.get(tender_id))

    @app.get("/api/export")
    def export_plan():
        """Co zostałoby wyeksportowane do próbek (nic nie zmienia)."""
        plan, warnings = plan_export(store, uploads, samples_dir)
        return {"items": [i.to_public() for i in plan], "warnings": warnings, "target": "docs/samples/holdout"}

    @app.post("/api/export")
    def export_run():
        """Kopiuje ocenione przetargi do docs/samples/holdout/<etykieta>/<n>/ razem z notatką i oznacza je jako wyeksportowane."""
        with export_lock:
            plan, warnings = plan_export(store, uploads, samples_dir)
            try:
                done = apply_export(store, plan)
            except FileExistsError as e:
                raise HTTPException(409, str(e))
        return {"exported": done, "warnings": warnings}

    @app.get("/api/mode")
    def mode():
        return {"blind": blind}

    @app.get("/api/stats")
    def stats():
        return store.stats()

    @app.get("/api/usage")
    def usage():
        return {**summarize(data_dir / "usage.jsonl"), "monthly_budget_usd": budget_from_env()}

    @app.get("/")
    def index():
        return FileResponse(STATIC / "index.html")

    return app


def main() -> None:
    import uvicorn

    # Domyślnie tylko localhost; dla Tailscale podaj adres interfejsu w TENDER_HOST.
    data_dir = PROJECT_ROOT / "data"
    data_dir.mkdir(exist_ok=True)
    handler = logging.FileHandler(data_dir / "tender.log", encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    uvicorn.run(create_app(), host=os.environ.get("TENDER_HOST", "127.0.0.1"), port=int(os.environ.get("TENDER_PORT", "8000")))


if __name__ == "__main__":
    main()
