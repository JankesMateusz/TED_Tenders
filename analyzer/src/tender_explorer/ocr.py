"""OCR stron przez Tesseract (język polski), wywoływany jako proces zewnętrzny."""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_WIN_PATH = Path(r"C:\Program Files\Tesseract-OCR\tesseract.exe")


def find_tesseract() -> str | None:
    env = os.environ.get("TESSERACT_CMD")
    if env and Path(env).exists():
        return env
    found = shutil.which("tesseract")
    if found:
        return found
    return str(DEFAULT_WIN_PATH) if DEFAULT_WIN_PATH.exists() else None


def tessdata_dir() -> str:
    return os.environ.get("TESSDATA_PREFIX") or str(PROJECT_ROOT / "tessdata")


def ocr_png(png: bytes, lang: str = "pol") -> str:
    """Rozpoznaje tekst z obrazu PNG. Rzuca RuntimeError, gdy OCR jest niedostępny lub zawiedzie."""
    exe = find_tesseract()
    if not exe:
        raise RuntimeError("Nie znaleziono Tesseracta (ustaw TESSERACT_CMD).")
    with tempfile.TemporaryDirectory() as tmp:
        img = Path(tmp) / "page.png"
        img.write_bytes(png)
        proc = subprocess.run(
            [exe, str(img), "stdout", "-l", lang, "--tessdata-dir", tessdata_dir()],
            capture_output=True,
            timeout=180,
        )
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.decode("utf-8", "replace").strip()[:300])
    return proc.stdout.decode("utf-8", "replace")
