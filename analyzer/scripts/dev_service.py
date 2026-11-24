"""Lokalna usługa do prób (bez chmury): `gs://local/<ścieżka>` czyta plik z katalogu podanego w argumencie.

  python scripts/dev_service.py <katalog z plikami> [--port 8080]

Tylko do developmentu: odczyt z dysku jest ograniczony do wskazanego katalogu. Klucz modelu z analyzer/.env.
"""
import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

import uvicorn  # noqa: E402

from tender_explorer.manifest import DownloadError, http_fetch  # noqa: E402
from tender_explorer.service.app import create_app  # noqa: E402


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("folder", type=Path)
    ap.add_argument("--port", type=int, default=8080)
    args = ap.parse_args()
    base = args.folder.resolve()

    def fetch(entry: dict, limit: int) -> bytes:
        if "gcs_uri" not in entry:
            return http_fetch(entry, limit)
        prefix = "gs://local/"
        if not entry["gcs_uri"].startswith(prefix):
            raise DownloadError("w trybie lokalnym tylko gs://local/...")
        target = (base / entry["gcs_uri"][len(prefix):]).resolve()
        if base not in target.parents or not target.is_file():
            raise DownloadError("plik poza katalogiem lub nie istnieje", 404)
        return target.read_bytes()

    uvicorn.run(create_app(fetcher=fetch), host="127.0.0.1", port=args.port)


if __name__ == "__main__":
    main()
