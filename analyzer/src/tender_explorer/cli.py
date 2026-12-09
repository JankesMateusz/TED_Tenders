"""CLI: podgląd rozpakowania i ekstrakcji dla folderu/paczki przetargu."""
from __future__ import annotations

import argparse
import sys
import tempfile
from pathlib import Path

from .archive import expand
from .extract import extract


def inspect(source: Path, use_ocr: bool) -> None:
    with tempfile.TemporaryDirectory(prefix="tender_") as tmp:
        res = expand(source, Path(tmp))
        print(f"== {source}  ({len(res.files)} plików)")
        for w in res.warnings:
            print(f"  ! {w}")
        for f in res.files:
            ex = extract(f.path, use_ocr)
            status = f"POMINIĘTY: {ex.skipped}" if ex.skipped else f"{ex.chars:>7} znaków, segmentów: {len(ex.segments)}, OCR: {ex.ocr_pages}"
            print(f"  - {f.rel}\n      {status}")
            for w in ex.warnings[:5]:
                print(f"      ! {w}")
            if len(ex.warnings) > 5:
                print(f"      ! … i {len(ex.warnings) - 5} kolejnych ostrzeżeń")


def main() -> None:
    sys.stdout.reconfigure(encoding="utf-8")
    p = argparse.ArgumentParser(prog="tender_explorer")
    p.add_argument("source", type=Path, help="folder lub plik przetargu")
    p.add_argument("--no-ocr", action="store_true", help="wyłącz OCR")
    args = p.parse_args()
    inspect(args.source, not args.no_ocr)


if __name__ == "__main__":
    main()
