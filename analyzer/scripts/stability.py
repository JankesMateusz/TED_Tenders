"""Test stabilności (kryterium PoC nr 4): ten sam przetarg uruchomiony N razy, bez cache.

Użycie: python scripts/stability.py odrzucone/11 odrzucone/13 wpisane/39 [-n 3] [--holdout] [--sleep 5]
Podajesz przetargi jawnie (każde uruchomienie to realne zapytanie do modelu, a limity API są ograniczone);
zalecana mała próbka, np. kilka przetargów po 3 razy, nie cały zbiór. Nie dotyka cache ani output/.
Wypisuje rozkład werdyktów na przetarg i odsetek zgodnych przetargów (cel: ≥ 95%).
Przerywa po 3 kolejnych błędach API, żeby nie męczyć zablokowanego limitu.
"""
import sys
import time
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from tender_explorer.llm import get_provider  # noqa: E402
from tender_explorer.pipeline import is_sample_note, run_pipeline  # noqa: E402

MAX_CONSECUTIVE_ERRORS = 3


def parse(argv: list[str]) -> tuple[list[str], int, bool, float]:
    runs, pause, holdout, tags, it = 3, 0.0, False, [], iter(argv)
    for a in it:
        if a == "-n":
            runs = int(next(it))
        elif a == "--sleep":
            pause = float(next(it))
        elif a == "--holdout":
            holdout = True
        elif "/" in a:
            tags.append(a)
        else:
            sys.exit(f"Nieznany argument: {a}")
    return tags, runs, holdout, pause


def summarize(verdicts: dict[str, list[str]]) -> tuple[int, int]:
    """(przetargi ze wszystkimi uruchomieniami zgodnymi, przetargi ocenione). Błędy nie liczą się jako werdykt."""
    judged = {t: v for t, v in verdicts.items() if v}
    stable = sum(1 for v in judged.values() if len(set(v)) == 1)
    return stable, len(judged)


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    tags, runs, holdout, pause = parse(sys.argv[1:])
    if not tags:
        sys.exit("Podaj przetargi, np. odrzucone/11 wpisane/39 (jawnie, bo każde uruchomienie kosztuje limity API).")
    prov = get_provider(bypass_cache=True)
    samples = ROOT / "docs" / "samples" / ("holdout" if holdout else "")
    verdicts: dict[str, list[str]] = {t: [] for t in tags}
    errors = consecutive = 0
    for tag in tags:
        folder = samples / tag
        if not folder.is_dir():
            sys.exit(f"Brak próbki: {folder}")
        for i in range(1, runs + 1):
            try:
                result = run_pipeline(folder, prov, ignore=is_sample_note)
            except Exception as e:
                errors += 1
                consecutive += 1
                print(f"{tag} #{i}: BŁĄD {str(e)[:120]}")
                if consecutive >= MAX_CONSECUTIVE_ERRORS:
                    print("Przerwano: 3 błędy z rzędu (limit API?).")
                    return report(verdicts, runs, errors)
                continue
            consecutive = 0
            verdicts[tag].append(result["verdict"])
            print(f"{tag} #{i}: {result['verdict']}  ({result['seconds']} s)")
            time.sleep(pause)
    report(verdicts, runs, errors)


def report(verdicts: dict[str, list[str]], runs: int, errors: int) -> None:
    print("\n== Rozkład werdyktów ==")
    for tag, v in verdicts.items():
        dist = ", ".join(f"{k} ×{n}" for k, n in Counter(v).most_common()) or "brak wyników"
        print(f"{tag:<16} {dist}{'' if len(set(v)) <= 1 else '   <-- NIESTABILNY'}")
    stable, judged = summarize(verdicts)
    if judged:
        print(f"\nStabilne: {stable}/{judged} przetargów ({100 * stable / judged:.0f}%), cel ≥ 95%. Błędów API: {errors}.")
    else:
        print(f"\nBrak ocenionych przetargów. Błędów API: {errors}.")


if __name__ == "__main__":
    main()
