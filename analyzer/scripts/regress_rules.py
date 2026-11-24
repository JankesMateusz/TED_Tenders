"""Regresja samych reguł (rules.decide) na zapisanych wynikach z output/ – bez wywołań modelu.

  python scripts/regress_rules.py --save data/regresja_reguly.json     # zapis wzorca (przed zmianą reguł)
  python scripts/regress_rules.py --compare data/regresja_reguly.json  # porównanie po zmianie

Dla każdego zapisanego wyniku (`extraction` + `coverage`) liczy werdykt od nowa. Przy `--compare`
wypisuje każdą zmianę werdyktu i kończy kodem 1, jeśli jakaś jest. `--missing` dodatkowo sprawdza
zachowanie TE-2: ten sam wynik z doklejonym `missing_inputs` nie może dawać ODPUŚCIĆ,
a WPISAĆ i SPRAWDŹ muszą zostać bez zmian.
"""
import json
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from tender_explorer.coverage import Coverage  # noqa: E402
from tender_explorer.rules import ODPUSCIC, SPRAWDZ, decide  # noqa: E402

DIRS = [ROOT / "output", ROOT / "output" / "holdout"]


def load_results() -> dict[str, tuple[dict, dict | None]]:
    found = {}
    for d in DIRS:
        for f in sorted(d.glob("*.json")):
            data = json.loads(f.read_text(encoding="utf-8"))
            if "error" in data or "extraction" not in data:
                continue
            found[f"{d.name}/{f.stem}"] = (data["extraction"], data.get("coverage"))
    return found


def verdicts(missing: bool = False) -> dict[str, dict]:
    out = {}
    for key, (extraction, cov) in load_results().items():
        coverage = Coverage.from_dict(cov)
        if missing:
            coverage.missing_inputs = ["Część 1/formularz cenowy.xlsx"]
        v = decide(extraction, coverage)
        out[key] = {"verdict": v.verdict, "reasons": v.reasons}
    return out


def main() -> int:
    args = sys.argv[1:]
    if len(args) == 2 and args[0] == "--save":
        data = verdicts()
        Path(args[1]).write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"Zapisano {len(data)} werdyktów do {args[1]}")
        return 0
    if len(args) >= 2 and args[0] == "--compare":
        old = json.loads(Path(args[1]).read_text(encoding="utf-8"))
        new = verdicts()
        changed = [k for k in sorted(set(old) | set(new)) if old.get(k, {}).get("verdict") != new.get(k, {}).get("verdict")]
        reasons_changed = [k for k in new if k in old and old[k]["verdict"] == new[k]["verdict"] and old[k]["reasons"] != new[k]["reasons"]]
        for k in changed:
            print(f"ZMIANA {k}: {old.get(k, {}).get('verdict')} -> {new.get(k, {}).get('verdict')}")
        print(f"Porównano {len(new)} wyników; zmian werdyktu: {len(changed)}; zmian samych uzasadnień: {len(reasons_changed)}")
        rc = 1 if changed else 0
        if "--missing" in args:
            miss = verdicts(missing=True)
            bad = [k for k, v in miss.items() if v["verdict"] == ODPUSCIC]
            wrong = [k for k in miss if new[k]["verdict"] != ODPUSCIC and miss[k]["verdict"] != new[k]["verdict"]]
            flipped = [k for k in miss if new[k]["verdict"] == ODPUSCIC and miss[k]["verdict"] == SPRAWDZ]
            print(f"Z missing_inputs: ODPUŚCIĆ->SPRAWDŹ w {len(flipped)} wynikach; pozostałe ODPUŚCIĆ: {len(bad)}; "
                  f"zmiany WPISAĆ/SPRAWDŹ: {len(wrong)}")
            for k in bad + wrong:
                print(f"  BŁĄD {k}")
            rc = rc or (1 if bad or wrong else 0)
        return rc
    print(__doc__)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
