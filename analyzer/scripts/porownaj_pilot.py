"""Porównanie ocen człowieka (CSV) z wynikami analizy manifestów (pilotaż, etap 2).

  python scripts/porownaj_pilot.py docs/pilot/oceny_czlowieka.csv <katalog z *.wynik.json>

Miara główna: fałszywe ODPUŚCIĆ (człowiek WPISAĆ/SPRAWDŹ, system ODPUŚCIĆ) — cel 0.
Pusty moj_werdykt = nie oceniono (pomijany). Werdykty normalizowane (ODPUŚĆ = ODPUŚCIĆ).
"""
import csv
import json
import sys
from collections import Counter
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ALIASES = {"ODPUŚĆ": "ODPUŚCIĆ", "ODPUSCIC": "ODPUŚCIĆ", "ODPUSC": "ODPUŚCIĆ", "WPISAC": "WPISAĆ", "SPRAWDZ": "SPRAWDŹ"}
VERDICTS = ["WPISAĆ", "SPRAWDŹ", "ODPUŚCIĆ"]


def norm(v: str) -> str:
    v = (v or "").strip().upper()
    return ALIASES.get(v, v)


def classify(human: str, system: str) -> str:
    if human == system:
        return "zgodny"
    if system == "ODPUŚCIĆ":
        return "FAŁSZYWE ODPUŚCIĆ"  # człowiek: WPISAĆ lub SPRAWDŹ
    if system == "WPISAĆ":
        return "fałszywe WPISAĆ" if human == "ODPUŚCIĆ" else "WPISAĆ zamiast SPRAWDŹ"
    return "SPRAWDŹ zamiast " + human  # system ostrożniejszy


def main(csv_path: Path, results_dir: Path) -> int:
    with csv_path.open(encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f, delimiter=";"))
    matrix: Counter = Counter()
    kinds: Counter = Counter()
    cost = seconds = 0.0
    problems, n_done = [], 0
    print(f"{'przetarg':36} {'człowiek':9} {'system':9} {'wynik':22} dok.kompl. / missing")
    for r in rows:
        rid, human = r["request_id"].strip(), norm(r["moj_werdykt"])
        if human not in VERDICTS:
            print(f"{rid:36} (nie oceniono)")
            continue
        path = results_dir / f"manifest-{rid}.wynik.json"
        if not path.exists():
            print(f"{rid:36} {human:9} BRAK WYNIKU")
            problems.append(rid)
            continue
        d = json.loads(path.read_text(encoding="utf-8"))
        res = d.get("result") or {}
        system = res.get("verdict") or f"({d.get('status')})"
        if d.get("status") != "done" or system not in VERDICTS:
            print(f"{rid:36} {human:9} {system:9} BŁĄD/niedokończony: {d.get('error')}")
            problems.append(rid)
            continue
        n_done += 1
        kind = classify(human, system)
        matrix[(human, system)] += 1
        kinds[kind] += 1
        u = res.get("usage") or {}
        cost += u.get("cost_usd") or 0
        seconds += res.get("seconds") or 0
        missing = (res.get("coverage") or {}).get("missing_inputs") or []
        print(f"{rid:36} {human:9} {system:9} {kind:22} {r.get('dokumentacja_kompletna', '').strip()} / {len(missing)}")
    print("\nMacierz (wiersz = człowiek, kolumna = system):")
    print(f"{'':10}" + "".join(f"{v:>10}" for v in VERDICTS))
    for h in VERDICTS:
        print(f"{h:10}" + "".join(f"{matrix[(h, s)]:>10}" for s in VERDICTS))
    print(f"\nOceniono i przeanalizowano: {n_done}; problemy: {len(problems)}")
    for k, n in kinds.most_common():
        print(f"  {k}: {n}")
    if n_done:
        sprawdz = sum(n for (h, s), n in matrix.items() if s == "SPRAWDŹ")
        print(f"Odsetek SPRAWDŹ (system): {100 * sprawdz / n_done:.0f}%  | koszt {cost:.3f} USD (śr. {cost / n_done:.3f})  | czas śr. {seconds / n_done:.0f} s")
    print(f"BRAMKA: fałszywe ODPUŚCIĆ = {kinds['FAŁSZYWE ODPUŚCIĆ']} (cel 0)")
    return 1 if kinds["FAŁSZYWE ODPUŚCIĆ"] else 0


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__)
        sys.exit(2)
    sys.exit(main(Path(sys.argv[1]), Path(sys.argv[2])))
