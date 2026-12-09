"""Zużycie modelu: dziennik zapytań (JSON Lines) i szacunek kosztu.

Zapisujemy tylko zapytania, które naprawdę poszły do API (trafienia w cache są darmowe).
Dziennik jest osobnym plikiem, a nie tabelą w bazie przetargów: zbiera też zapytania ze skryptów
(regresje, testy stabilności) i przetrwa usunięcie przetargu. Koszt to SZACUNEK wg cennika
płatnego planu; na darmowym planie faktycznie nic nie płacimy, ale to dobra miara tego, ile
by kosztowało. Limitu planu API nie zwraca, więc go nie pokazujemy.
"""
from __future__ import annotations

import json
import threading
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .llm import Usage

# Cennik w USD za 1 mln tokenów: (wejście, wyjście z rozumowaniem). Klucz = `provider.name`.
# Źródło: https://aistudio.google.com/docs/pricing, stan na 2026-11-04 (stawka Standard, płatny plan).
# Nowy dostawca lub model bez wpisu: tokeny są liczone, a koszt pokazany jako nieznany.
PRICES_USD_PER_MTOK: dict[str, tuple[float, float]] = {
    "gemini:gemini-3.5-flash-lite": (0.30, 2.50),
    "gemini:gemini-3.1-flash-lite": (0.25, 1.50),
    "gemini:gemini-2.5-flash-lite": (0.10, 0.40),
    "gemini:gemini-2.5-flash": (0.30, 2.50),
    "gemini:gemini-3-flash-preview": (0.50, 3.00),
}

_lock = threading.Lock()  # worker aplikacji i skrypt mogą pisać równocześnie; jedna linia = jeden zapis


def record_usage(path: Path, provider: str, usage: "Usage") -> None:
    line = json.dumps({
        "at": datetime.now().isoformat(timespec="seconds"), "provider": provider,
        "input": usage.input_tokens, "output": usage.output_tokens, "thinking": usage.thinking_tokens,
    }, ensure_ascii=False)
    with _lock:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as f:
            f.write(line + "\n")


def cost_usd(provider: str, input_tokens: int, output_tokens: int) -> float | None:
    price = PRICES_USD_PER_MTOK.get(provider)
    if price is None:
        return None
    return (input_tokens * price[0] + output_tokens * price[1]) / 1_000_000


def _empty() -> dict:
    return {"requests": 0, "input": 0, "output": 0, "cost_usd": 0.0, "unpriced_requests": 0}


def summarize(path: Path, now: datetime | None = None) -> dict:
    """Zużycie dziś, w tym miesiącu i łącznie. `output` obejmuje tokeny rozumowania (tak się rozlicza)."""
    now = now or datetime.now()
    today, month = now.date().isoformat(), now.strftime("%Y-%m")
    periods = {"today": _empty(), "month": _empty(), "total": _empty()}
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        lines = []
    for raw in lines:
        try:
            rec = json.loads(raw)
            at, provider = str(rec["at"]), str(rec["provider"])
            tokens_in, tokens_out = int(rec["input"]), int(rec["output"]) + int(rec.get("thinking", 0))
        except (ValueError, KeyError, TypeError):
            continue  # uszkodzona linia (np. przerwany zapis) nie może psuć całego licznika
        cost = cost_usd(provider, tokens_in, tokens_out)
        names = ["total"] + (["month"] if at.startswith(month) else []) + (["today"] if at.startswith(today) else [])
        for name in names:
            p = periods[name]
            p["requests"] += 1
            p["input"] += tokens_in
            p["output"] += tokens_out
            if cost is None:
                p["unpriced_requests"] += 1
            else:
                p["cost_usd"] += cost
    for p in periods.values():
        p["cost_usd"] = round(p["cost_usd"], 4)
    return periods


def cost_since(path: Path, since: datetime) -> float:
    """Szacunkowy koszt zapytań z dziennika od chwili `since` (pomija zapytania modeli bez cennika)."""
    total = 0.0
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return 0.0
    for raw in lines:
        try:
            rec = json.loads(raw)
            if datetime.fromisoformat(str(rec["at"])) < since:
                continue
            cost = cost_usd(str(rec["provider"]), int(rec["input"]), int(rec["output"]) + int(rec.get("thinking", 0)))
        except (ValueError, KeyError, TypeError):
            continue
        total += cost or 0.0
    return total
