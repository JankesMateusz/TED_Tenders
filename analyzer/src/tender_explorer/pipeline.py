"""Przetwarzanie jednego przetargu: rozpakowanie → ekstrakcja tekstu → triaż → model → werdykt.

Moduł nie zna interfejsu: o postępie informuje przez wywołanie zwrotne `on_event`.
"""
from __future__ import annotations

import re
import tempfile
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Sequence

from . import engine_version

from .analyze import Document, analyze, prompt_version
from .archive import ExpandedFile, expand
from .coverage import Coverage, completeness_gaps, scan_keywords
from .extract import extract
from .llm import LLMProvider
from .usage import cost_usd
from .rules import PRINT_DEVICES, decide, largest_format, normalize_part, threshold_for
from .triage import (
    CENOWY, NIEZNANY, OFERTOWY, OGLOSZENIE, OPZ, PARAMETRY, RELEVANT, SWZ, UMOWA, ZAPYTANIE, classify_file,
    is_boilerplate_name,
)

# Kolejność dokumentów w prompcie: tam, gdzie są pozycje i ilości, na początku; NIEZNANY na końcu.
ROLE_PRIORITY = {r: i for i, r in enumerate((CENOWY, OPZ, PARAMETRY, ZAPYTANIE, OFERTOWY, SWZ, UMOWA, OGLOSZENIE))}

EventSink = Callable[[str], None]

STATUS_USED = "użyty"
STATUS_SKIPPED = "pominięty"
STATUS_UNREADABLE = "nieczytany"

SHOWN_CATEGORY_EXCLUDED = "INNE"  # w wyniku pokazujemy tylko pozycje z naszych kategorii


# Notatki użytkownika w folderze próbki (powód decyzji) NIE mogą trafiać do modelu: zdradzałyby odpowiedź.
# Tylko pliki leżące bezpośrednio w folderze próbki. Aplikacja tego filtra nie stosuje.
SAMPLE_NOTE_RE = re.compile(r"^(notatka|noatka|uwaga)[^/]*\.txt$", re.IGNORECASE)


def is_sample_note(f: ExpandedFile) -> bool:
    return SAMPLE_NOTE_RE.match(f.rel) is not None


class PipelineError(RuntimeError):
    """Przetwarzanie nie może dać wiarygodnego wyniku (np. brak czytelnych dokumentów)."""


@dataclass
class Collected:
    docs: list[Document] = field(default_factory=list)
    files: list[dict] = field(default_factory=list)  # name, role, status, note, ocr
    warnings: list[str] = field(default_factory=list)
    archive_warnings: list[str] = field(default_factory=list)  # podzbiór warnings: problemy z paczkami
    partial: list[str] = field(default_factory=list)  # pliki użyte, ale odczytane niepełnie
    skipped_texts: list[tuple[str, str]] = field(default_factory=list)  # (nazwa, tekst) plików pominiętych po nazwie


def collect_documents(
    source: Path,
    workdir: Path,
    on_event: EventSink = lambda m: None,
    ignore: Callable[[ExpandedFile], bool] | None = None,
) -> Collected:
    """Rozpakowuje `source` do `workdir`, czyta pliki i wybiera te, które trafią do modelu.

    `ignore` pozwala całkiem pominąć pliki, które nie są dokumentacją (np. notatki do próbek).
    """
    expanded = expand(source, workdir)
    out = Collected(warnings=list(expanded.warnings), archive_warnings=list(expanded.warnings))
    files = [f for f in expanded.files if not (ignore and ignore(f))]
    on_event(f"Rozpakowano: {len(files)} plików")

    for f in files:
        # Ścieżka (z folderami) zamiast samej nazwy: numer części/zadania bywa tylko w nazwie folderu.
        name = f.rel.replace("!/", "/")
        ex = extract(f.path)
        role = classify_file(f.rel, ex.text[:600], (ex.skipped or "").startswith("obraz")).role
        info = {"name": name, "role": role, "status": STATUS_USED, "note": None, "ocr": ex.ocr_pages > 0}
        if ex.skipped:
            info.update(status=STATUS_UNREADABLE, note=ex.skipped)
        elif not ex.text.strip():
            # Powód z ekstraktora (np. „Brak antiword”, błąd odczytu) zamiast ogólnego „brak tekstu”.
            info.update(status=STATUS_UNREADABLE, note=ex.warnings[0] if ex.warnings else "brak tekstu w pliku")
        elif role in RELEVANT or role == NIEZNANY:
            out.docs.append(Document(name, ex.located_text))
            out.partial.extend(f"{name}: {w}" for w in ex.warnings)
        else:
            info.update(status=STATUS_SKIPPED, note=f"rola: {role}")
            out.skipped_texts.append((name, ex.text))
        out.warnings.extend(f"{name}: {w}" for w in ex.warnings)
        out.files.append(info)

    # Najważniejsze dokumenty pierwsze: przy przekroczeniu limitu promptu ucierpią najmniej ważne.
    roles = {f["name"]: f["role"] for f in out.files}
    out.docs.sort(key=lambda d: ROLE_PRIORITY.get(roles.get(d.name), len(ROLE_PRIORITY)))  # sort stabilny

    used = [f for f in out.files if f["status"] == STATUS_USED]
    ocr =sum(1 for f in used if f["ocr"])
    problem = [f for f in out.files if f["status"] != STATUS_USED]
    msg = f"Przeczytano {len(used)} plików" + (f" (w tym {ocr} przez OCR)" if ocr else "")
    if problem:
        msg += f", pominięto {len(problem)}: " + ", ".join(f"{f['name']} ({f['note']})" for f in problem[:5])
        msg += "…" if len(problem) > 5 else ""
    on_event(msg)
    return out


def display_items(extraction: dict) -> list[dict]:
    """Pozycje do pokazania w interfejsie, z progiem (None, gdy kategoria go nie ma)."""
    items = []
    for it in extraction.get("items", []):
        cat = it.get("category", "")
        if cat == SHOWN_CATEGORY_EXCLUDED:
            continue
        fmt = largest_format(it.get("print_formats_mentioned") or []) if cat in PRINT_DEVICES else ""
        items.append({
            "category": cat,
            "name": it.get("name", ""),
            "quantity": it.get("quantity"),
            "part": normalize_part(it.get("part")),
            "threshold": threshold_for(cat, fmt),
            "bundled": bool(it.get("bundled_with_other_item")),
            "option": bool(it.get("option_right")),
            "quantity_conflict": str(it.get("quantity_conflict") or ""),
            "source_file": it.get("source_file", ""),
            "quote": it.get("quote", ""),
            "confidence": it.get("confidence", ""),
        })
    return items


def build_coverage(
    collected: Collected, truncated: list[str], unseen: list[tuple[str, str]], known_categories: frozenset[str] = frozenset(),
    missing_inputs: Sequence[str] = (),
) -> Coverage:
    """Deterministycznie zbiera fakty o tym, czego model nie widział (patrz coverage.py)."""
    by_status = lambda status: [f for f in collected.files if f["status"] == status]  # noqa: E731
    # Oświadczenia, RODO i ESPD (po nazwie) nie zawierają zamawianego sprzętu: nieczytelność takiego pliku
    # nie blokuje ODPUŚĆ, a słowo kluczowe blokuje tylko z liczbą obok (np. „kupi 20 laptopów”).
    forms = frozenset(n for n, _ in collected.skipped_texts if is_boilerplate_name(n))
    unseen_texts = [(n, "pominięty po nazwie", t) for n, t in collected.skipped_texts]
    unseen_texts += [(n, "obcięty, model nie widział tej części", t) for n, t in unseen]
    unreadable = [f for f in by_status(STATUS_UNREADABLE) if not is_boilerplate_name(f["name"])]
    unreadable_forms = [f for f in by_status(STATUS_UNREADABLE) if is_boilerplate_name(f["name"])]
    return Coverage(
        unreadable=[f"{f['name']} ({f['note']})" for f in unreadable],
        partial=collected.partial,
        skipped_by_name=[f"{f['name']} ({f['note']})" for f in by_status(STATUS_SKIPPED)]
        + [f"{f['name']} (formularz nieczytelny: {f['note']})" for f in unreadable_forms],
        archive_problems=collected.archive_warnings,
        truncated=truncated,
        keyword_hits=scan_keywords(unseen_texts, forms, known_categories),
        missing_inputs=list(missing_inputs),
        incomplete=completeness_gaps(collected.files, {d.name: len(d.text) for d in collected.docs}),
    )


def run_pipeline(
    source: Path,
    provider: LLMProvider,
    on_event: EventSink = lambda m: None,
    ignore: Callable[[ExpandedFile], bool] | None = None,
    missing_inputs: Sequence[str] = (),
) -> dict:
    """Pełne przetworzenie przetargu. Zwraca wynik gotowy do zapisu (JSON-owalny).

    `missing_inputs`: nazwy plików z manifestu, których nie udało się pobrać. Model ich nie widział,
    więc blokują ODPUŚĆ tak samo jak plik nieczytelny (patrz `Coverage.blocking_reasons`).

    Jedyna ścieżka analizy: używa jej i aplikacja, i skrypty ewaluacji, więc mierzymy to samo,
    co robi aplikacja.
    """
    started = time.time()
    provider_name = getattr(provider, "name", "")
    with tempfile.TemporaryDirectory() as tmp:
        collected = collect_documents(source, Path(tmp), on_event, ignore)
    if not collected.docs:
        # Nie wolno zwrócić werdyktu: pusta lista pozycji dałaby fałszywe ODPUŚĆ.
        reasons = []
        for status, label in ((STATUS_UNREADABLE, "Nie przeczytano"), (STATUS_SKIPPED, "Pominięto po nazwie")):
            names = [f"{f['name']} ({f['note']})" for f in collected.files if f["status"] == status]
            if names:
                reasons.append(f"{label}: {'; '.join(names[:3])}{'…' if len(names) > 3 else ''}.")
        raise PipelineError(
            "Nie znaleziono żadnego czytelnego dokumentu – werdykt byłby niewiarygodny. " + " ".join(reasons)
        )

    on_event("Analiza dokumentów (model)…")
    t0 = time.time()
    extraction, usage, plan = analyze(provider, collected.docs)
    on_event(f"Analiza zakończona ({time.time() - t0:.0f} s)")

    items = extraction.get("items")
    known = frozenset(it.get("category") for it in items if isinstance(it, dict)) if isinstance(items, list) else frozenset()
    coverage = build_coverage(collected, plan.truncated, plan.unseen, known, missing_inputs)
    if coverage.blocking_reasons():
        # Bez słowa o werdykcie: dziennik etapów jest widoczny także w trybie ślepym.
        on_event("Uwaga: część dokumentacji nie została przeczytana w całości (patrz lista plików)")
    verdict = decide(extraction, coverage)
    return {
        "verdict": verdict.verdict,
        "reasons": verdict.reasons,
        "procedure_type": extraction.get("procedure_type"),
        "acquisition_form": extraction.get("acquisition_form"),
        "items": display_items(extraction),
        "files": collected.files,
        "warnings": collected.warnings + list(extraction.get("warnings", [])),
        "coverage": coverage.to_dict(),
        "engine_version": engine_version(),
        "prompt_version": prompt_version(provider_name),
        "usage": {
            "input_tokens": usage.input_tokens, "output_tokens": usage.output_tokens, "cached": usage.cached,
            "thinking_tokens": usage.thinking_tokens,
            # Koszt tego wywołania wg cennika (trafienie w cache = 0); None, gdy model bez wpisu w cenniku.
            "cost_usd": cost_usd(provider_name, usage.input_tokens, usage.output_tokens + usage.thinking_tokens),
        },
        "seconds": round(time.time() - started),
        "extraction": extraction,  # pełna odpowiedź modelu – do ponownej oceny i tworzenia próbek
    }
