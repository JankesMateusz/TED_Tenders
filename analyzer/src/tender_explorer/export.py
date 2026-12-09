"""Eksport decyzji człowieka z aplikacji do próbek (docs/samples/holdout/<etykieta>/<n>/).

Bierze przetargi z decyzją człowieka, które nie były jeszcze eksportowane: WPISAĆ → wpisane, ODPUŚCIĆ → odrzucone,
SPRAWDŹ → niepewne. Kopiuje wgrane pliki, notatkę i werdykt systemu zapisuje w notatka.txt (pipeline ją ignoruje,
więc nie zdradza odpowiedzi modelowi) i oznacza przetarg jako wyeksportowany. Używane przez aplikację (przycisk
„Wyeksportuj”) i skrypt `scripts/export_decisions.py`.
"""
from __future__ import annotations

import shutil
from dataclasses import dataclass
from pathlib import Path

from .rules import ODPUSCIC, SPRAWDZ, WPISAC
from .store import Store

LABEL_FOR_DECISION = {WPISAC: "wpisane", ODPUSCIC: "odrzucone", SPRAWDZ: "niepewne"}


@dataclass
class ExportItem:
    tender: dict
    label: str
    number: int
    source: Path
    dest: Path
    differs: bool  # decyzja człowieka różni się od werdyktu systemu (największa wartość dla strojenia)

    def to_public(self) -> dict:
        return {
            "id": self.tender["id"], "name": self.tender["name"], "label": self.label, "number": self.number,
            "decision": self.tender["human_decision"], "differs": self.differs,
            "has_note": bool((self.tender.get("human_reason") or "").strip()),
        }


def _numbers(folder: Path) -> list[int]:
    return [int(p.name) for p in folder.iterdir() if p.is_dir() and p.name.isdigit()] if folder.is_dir() else []


def plan_export(store: Store, uploads: Path, samples: Path) -> tuple[list[ExportItem], list[str]]:
    """(plan, ostrzeżenia). Numery nadawane od najwyższego istniejącego w folderze docelowym."""
    plan: list[ExportItem] = []
    warnings: list[str] = []
    next_no: dict[str, int] = {}
    for t in store.exportable():
        label = LABEL_FOR_DECISION[t["human_decision"]]
        src = uploads / str(t["id"])
        if not src.is_dir():
            warnings.append(f"Przetarg #{t['id']} ({t['name']}): brak wgranych plików, pomijam.")
            continue
        n = next_no.setdefault(label, max(_numbers(samples / label), default=0) + 1)
        next_no[label] = n + 1
        differs = bool(t["verdict"]) and t["verdict"] != t["human_decision"]
        plan.append(ExportItem(t, label, n, src, samples / label / str(n), differs))
    return plan, warnings


def note_text(t: dict) -> str:
    lines = [
        f"Przetarg z aplikacji: #{t['id']} {t['name']}",
        f"Decyzja człowieka: {t['human_decision']} ({t.get('decided_at') or '?'})",
        f"Werdykt systemu: {t.get('verdict') or '(brak)'}" + (f" – {t['main_reason']}" if t.get("main_reason") else ""),
        f"Wersja promptu: {t.get('prompt_version') or '(nieznana)'}",
        "",
        "Notatka:",
        (t.get("human_reason") or "").strip() or "(nie podano)",
    ]
    return "\n".join(lines) + "\n"


def apply_export(store: Store, plan: list[ExportItem]) -> list[dict]:
    """Wykonuje plan. Nigdy nie nadpisuje istniejącej próbki; przetarg oznacza jako wyeksportowany dopiero po sukcesie."""
    done: list[dict] = []
    for item in plan:
        if item.dest.exists():
            raise FileExistsError(f"{item.dest} już istnieje, nic więcej nie eksportuję.")
        try:
            shutil.copytree(item.source, item.dest)
            note = item.dest / "notatka.txt"
            if note.exists():  # wgrany plik o tej nazwie: nie nadpisujemy, a nazwa nadal pasuje do filtra notatek
                note = item.dest / "notatka_decyzja.txt"
            note.write_text(note_text(item.tender), encoding="utf-8")
        except BaseException:
            shutil.rmtree(item.dest, ignore_errors=True)  # bez połowicznej próbki, która zablokowałaby kolejną próbę
            raise
        store.mark_exported(item.tender["id"])
        done.append({**item.to_public(), "path": f"{item.label}/{item.number}"})
    return done
