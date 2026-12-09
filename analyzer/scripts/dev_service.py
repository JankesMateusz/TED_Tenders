"""Lokalna usługa do prób (bez chmury): `gs://local/<ścieżka>` czyta plik z katalogu podanego w argumencie.

  python scripts/dev_service.py <katalog z plikami> [--port 8080]
  python scripts/dev_service.py --storage-emulator http://127.0.0.1:9299 [--port 8099]   (gs://<kubełek>/... z emulatora Storage)

Tylko do developmentu: odczyt z dysku jest ograniczony do wskazanego katalogu. Klucz modelu z analyzer/.env.
"""
import argparse
import logging
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

import uvicorn  # noqa: E402

from tender_explorer.manifest import DownloadError, http_fetch  # noqa: E402
from tender_explorer.service.app import create_app  # noqa: E402


def _emulator_fetch(host: str, uri: str, limit: int) -> bytes:
    bucket, _, name = uri[len("gs://"):].partition("/")
    url = f"{host.rstrip('/')}/v0/b/{bucket}/o/{urllib.parse.quote(name, safe='')}?alt=media"
    try:
        # „Bearer owner" to konto administratora emulatora: omija reguły Storage, tak jak konto usługi w chmurze
        request = urllib.request.Request(url, headers={"Authorization": "Bearer owner"})
        with urllib.request.urlopen(request, timeout=30) as resp:  # noqa: S310 - tylko lokalny emulator
            data = resp.read(limit + 1)
    except urllib.error.HTTPError as exc:
        raise DownloadError(f"HTTP {exc.code}", exc.code) from exc
    except OSError as exc:
        raise DownloadError(f"błąd sieci: {exc}") from exc
    if len(data) > limit:
        raise DownloadError("plik większy niż limit")
    return data


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("folder", type=Path, nargs="?")
    ap.add_argument("--storage-emulator", help="adres emulatora Firebase Storage, np. http://127.0.0.1:9299")
    ap.add_argument("--port", type=int, default=8080)
    args = ap.parse_args()
    logging.basicConfig(level=logging.INFO)
    if not args.folder and not args.storage_emulator:
        ap.error("podaj katalog z plikami albo --storage-emulator")
    base = args.folder.resolve() if args.folder else None

    def fetch(entry: dict, limit: int) -> bytes:
        if "gcs_uri" not in entry:
            return http_fetch(entry, limit)
        if args.storage_emulator and not entry["gcs_uri"].startswith("gs://local/"):
            return _emulator_fetch(args.storage_emulator, entry["gcs_uri"], limit)
        if base is None:
            raise DownloadError("w trybie lokalnym tylko gs://local/...")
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
