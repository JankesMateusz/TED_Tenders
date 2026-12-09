"""Przenosi próbki z holdout do zbioru roboczego (po zapisaniu wyniku rundy w HANDOFF).

Użycie: python scripts/promote_holdout.py [--apply] [--except wpisane/2 ...]
Bez --apply tylko wypisuje plan (nic nie przenosi). Numery nadawane są od najwyższego
istniejącego w folderze docelowym, więc nic nie jest nadpisywane. Razem z próbką
przenoszony jest jej wynik z output/holdout/ do output/. Mapowanie wklej do HANDOFF.
"""
import shutil
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[1]
SAMPLES = ROOT / "docs" / "samples"
OUTPUT = ROOT / "output"
LABELS = ("odrzucone", "wpisane", "niepewne")

args = sys.argv[1:]
apply = "--apply" in args
skip = set(args[args.index("--except") + 1:]) if "--except" in args else set()


def numbers(folder: Path) -> list[int]:
    return [int(p.name) for p in folder.iterdir() if p.is_dir() and p.name.isdigit()] if folder.is_dir() else []


plan = []
for label in LABELS:
    src_root = SAMPLES / "holdout" / label
    next_no = max(numbers(SAMPLES / label), default=0) + 1
    for n in sorted(numbers(src_root)):
        tag = f"{label}/{n}"
        if tag in skip:
            continue
        plan.append((label, n, next_no))
        next_no += 1

for label, old, new in plan:
    print(f"holdout/{label}/{old} -> {label}/{new}")
print(f"\nRazem: {len(plan)} próbek. Pominięte: {sorted(skip) or 'brak'}.")

if not apply:
    print("To tylko plan. Dodaj --apply, aby wykonać.")
    sys.exit(0)

for label, old, new in plan:
    dest = SAMPLES / label / str(new)
    if dest.exists():
        sys.exit(f"STOP: {dest} już istnieje, nic więcej nie przenoszę.")
    shutil.move(str(SAMPLES / "holdout" / label / str(old)), str(dest))
    result = OUTPUT / "holdout" / f"{label}_{old}.json"
    if result.exists():
        shutil.move(str(result), str(OUTPUT / f"{label}_{new}.json"))
    else:
        print(f"UWAGA: brak wyniku {result.name} – ekstrakcję tej próbki trzeba uruchomić osobno.")
print("Gotowe.")
