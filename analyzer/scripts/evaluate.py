"""Porównanie werdyktów reguł z etykietami folderów samples (wpisane/odrzucone).

Czyta zapisane wyniki z output/ (nie wywołuje modelu) – zero kosztu. Werdykt liczony jest
od nowa: `decide(odpowiedź modelu, pokrycie)`, więc zmiany reguł widać bez ponownych zapytań.
Użycie: python scripts/evaluate.py [--holdout]   (--holdout czyta output/holdout/)
Najważniejsza metryka: fałszywe ODPUŚĆ dla przetargów wpisanych (cel: 0).
Plik z {"error": ...} to BŁĄD (nigdy nie liczymy go jako zgodny). Stary format (sama odpowiedź
modelu, bez pokrycia) jest nadal czytany, ale bez siatki bezpieczeństwa.
"""
import json
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from tender_explorer.coverage import Coverage  # noqa: E402
from tender_explorer.rules import ODPUSCIC, SPRAWDZ, WPISAC, decide  # noqa: E402

EXPECTED = {"wpisane": WPISAC, "odrzucone": ODPUSCIC, "niepewne": SPRAWDZ}
stats = {"zgodne": 0, "sprawdz": 0, "falszywe_odpusc": 0, "falszywe_wpisac": 0, "niepewne_niezgodne": 0, "bledy": 0}

out_dir = ROOT / "output" / ("holdout" if "--holdout" in sys.argv else "")
for f in sorted(out_dir.glob("*.json"), key=lambda p: (p.stem.split("_")[0], int(p.stem.split("_")[1]))):
    label, num = f.stem.split("_")
    data = json.loads(f.read_text(encoding="utf-8"))
    exp = EXPECTED[label]
    if "error" in data:
        stats["bledy"] += 1
        print(f"BŁĄD {label}/{num}: {data['error'][:150]}")
        continue
    if "extraction" in data:
        v = decide(data["extraction"], Coverage.from_dict(data.get("coverage")))
    else:
        v = decide(data)
    if v.verdict == exp:
        mark, key = "OK ", "zgodne"
    elif exp == SPRAWDZ:  # etykieta „niepewne”: człowiek chce zobaczyć, ale nie wiadomo, czy wpisać
        mark, key = "NIEZGODNE (niepewne)", "niepewne_niezgodne"
    elif v.verdict == SPRAWDZ:
        mark, key = "?  ", "sprawdz"
    elif v.verdict == ODPUSCIC:
        mark, key = "!!! FAŁSZYWE ODPUŚĆ", "falszywe_odpusc"
    else:
        mark, key = "FAŁSZYWE WPISAĆ", "falszywe_wpisac"
    stats[key] += 1
    print(f"{mark:<4} {label}/{num}: oczekiwano {exp}, system: {v.verdict}")
    for r in v.reasons[:4]:
        print(f"       - {r[:170]}")
print()
print(stats)
