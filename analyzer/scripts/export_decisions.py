"""Eksport decyzji człowieka z aplikacji do próbek (docs/samples/holdout/<etykieta>/<n>/) z wiersza poleceń.

Użycie: python scripts/export_decisions.py [--apply]
To samo robi przycisk „Wyeksportuj” w aplikacji (logika w src/tender_explorer/export.py). Bez --apply tylko
wypisuje plan (nic nie kopiuje i nie zmienia w bazie). Decyzje różniące się od werdyktu systemu są wyróżnione.
Uwaga: usunięcie przetargu w aplikacji kasuje wgrane pliki, więc eksportuj PRZED „Usuń".
Otwarcie bazy uruchamia migrację schematu (z kopią zapasową obok bazy), jeśli jest potrzebna.
"""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from tender_explorer.export import (  # noqa: E402,F401  (nazwy używane też w testach)
    ExportItem, apply_export, note_text, plan_export,
)
from tender_explorer.store import Store  # noqa: E402


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    apply = "--apply" in sys.argv
    store = Store(ROOT / "data" / "tenders.sqlite")
    plan, warnings = plan_export(store, ROOT / "data" / "uploads", ROOT / "docs" / "samples" / "holdout")
    for item in sorted(plan, key=lambda i: not i.differs):
        mark = "RÓŻNI SIĘ OD SYSTEMU" if item.differs else "zgodna z systemem"
        print(f"#{item.tender['id']:<4} {item.tender['name'][:40]:<40} → holdout/{item.label}/{item.number}   [{mark}]")
    for w in warnings:
        print("UWAGA:", w)
    print(f"\nRazem: {len(plan)} przetargów, w tym {sum(i.differs for i in plan)} różniących się od systemu.")
    if not apply:
        print("To tylko plan. Dodaj --apply, aby wykonać.")
        return
    apply_export(store, plan)
    print("Gotowe. Uruchom run_extract.py --holdout, a potem evaluate.py --holdout.")


if __name__ == "__main__":
    main()
