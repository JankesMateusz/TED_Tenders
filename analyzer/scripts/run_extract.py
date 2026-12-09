"""Eksperyment: analiza próbek z docs/samples tą samą ścieżką co aplikacja (`run_pipeline`), wyniki do output/.

Użycie: python scripts/run_extract.py [--holdout] [--no-cache] [model] [odrzucone/1 wpisane/3 ...]
--holdout: próbki z docs/samples/holdout, wyniki do output/holdout/ (zbiór testowy).
--no-cache: nowe zapytanie do modelu zamiast odpowiedzi z cache (kosztuje limity API).
Argument z ukośnikiem to przetarg, pozostały (pierwszy) to model.
Plik wyniku = pełny wynik `run_pipeline` (werdykt, pokrycie, pliki, odpowiedź modelu).
Błąd (API, brak czytelnych dokumentów) zapisuje {"error": ...}, żeby stary plik nie zafałszował ewaluacji.
"""
import json
import sys
import time
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from tender_explorer.coverage import Coverage  # noqa: E402
from tender_explorer.llm import get_provider  # noqa: E402
from tender_explorer.pipeline import is_sample_note, run_pipeline  # noqa: E402

holdout = "--holdout" in sys.argv
no_cache = "--no-cache" in sys.argv  # pomija odczyt i zapis cache: za każdym razem nowe zapytanie do modelu
args = [a for a in sys.argv[1:] if not a.startswith("--")]
only = {a for a in args if "/" in a}
rest = [a for a in args if "/" not in a]
model = rest[0] if rest else None
prov = get_provider(model, bypass_cache=no_cache)
samples = ROOT / "docs" / "samples" / ("holdout" if holdout else "")
out_dir = ROOT / "output" / ("holdout" if holdout else "")
out_dir.mkdir(parents=True, exist_ok=True)

for label in ("odrzucone", "wpisane", "niepewne"):
    if not (samples / label).is_dir():
        continue
    for d in sorted((samples / label).iterdir(), key=lambda p: int(p.name)):
        tag = f"{label}/{d.name}"
        if only and tag not in only:
            continue
        target = out_dir / f"{label}_{d.name}.json"
        t0 = time.time()
        try:
            result = run_pipeline(d, prov, ignore=is_sample_note)
        except Exception as e:  # eksperyment: pokazujemy błąd i jedziemy dalej
            print(f"== {tag}: BŁĄD {e}")
            target.write_text(json.dumps({"error": str(e)}, ensure_ascii=False, indent=1), encoding="utf-8")
            continue
        target.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
        out, usage = result["extraction"], result["usage"]
        print(f"== {tag}  [{prov.name}] {time.time()-t0:.0f}s tokeny in/out: {usage['input_tokens']}/{usage['output_tokens']} cache={usage['cached']}")
        print(f"   werdykt: {result['verdict']}  typ: {out['procedure_type']}  forma: {out['acquisition_form']}  części: {out.get('parts_summary','')[:100]}")
        for it in out["items"]:
            print(f"   - {it['category']:<24} ilość={it['quantity']!s:<5} cz.{it['part']:<4} {it.get('print_formats_mentioned','')} [{it['confidence']}] {it['name'][:60]}")
        for w in out.get("warnings", []):
            print(f"   ! {w[:150]}")
        for g in Coverage.from_dict(result["coverage"]).blocking_reasons():
            print(f"   # pokrycie: {g[:150]}")
