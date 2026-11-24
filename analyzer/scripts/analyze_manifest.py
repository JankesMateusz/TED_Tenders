"""CLI pilotażu: manifest (JSON kontraktu v1) → wynik analizy, lokalnie, bez chmury.

  python scripts/analyze_manifest.py manifest.json [--out wynik.json] [--no-budget]

Twardy limit kosztu pilotażu: przed każdą analizą sumuje koszt z data/usage.jsonl od początku pilotażu
(data/pilot_start.txt, tworzony przy pierwszym uruchomieniu) i przerywa po przekroczeniu
TE_PILOT_BUDGET_USD (domyślnie 12). Kod wyjścia: 0 = done/unchanged, 1 = failed, 2 = błąd użycia,
3 = przekroczony budżet.
"""
import argparse
import json
import os
import sys
from datetime import datetime
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from tender_explorer.llm import USAGE_LOG, LLMError, get_provider  # noqa: E402
from tender_explorer.manifest import analyze_manifest  # noqa: E402
from tender_explorer.usage import cost_since  # noqa: E402

PILOT_START = ROOT / "data" / "pilot_start.txt"


def pilot_start() -> datetime:
    if not PILOT_START.exists():
        PILOT_START.parent.mkdir(parents=True, exist_ok=True)
        PILOT_START.write_text(datetime.now().isoformat(timespec="seconds"), encoding="utf-8")
    return datetime.fromisoformat(PILOT_START.read_text(encoding="utf-8").strip())


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("manifest", type=Path)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--no-budget", action="store_true")
    args = ap.parse_args(argv)
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    if not args.no_budget:
        limit = float(os.environ.get("TE_PILOT_BUDGET_USD", "12"))
        spent = cost_since(USAGE_LOG, pilot_start())
        if spent >= limit:
            print(f"Przekroczony budżet pilotażu: {spent:.2f} USD >= {limit:.2f} USD (od {pilot_start():%Y-%m-%d %H:%M}).")
            return 3
    try:
        provider = get_provider()
    except LLMError as exc:
        print(f"BŁĄD: {exc}")
        return 2
    response = analyze_manifest(manifest, provider, on_event=lambda m: print(f"  {m}", file=sys.stderr))
    text = json.dumps(response, ensure_ascii=False, indent=2)
    if args.out:
        args.out.write_text(text, encoding="utf-8")
    else:
        print(text)
    return 1 if response["status"] == "failed" else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
