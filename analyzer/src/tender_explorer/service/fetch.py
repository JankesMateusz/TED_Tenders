"""Pobieracz usługi: `url` (lista dozwolonych hostów) albo `gcs_uri` (ręcznie wgrane pliki, etap 5)."""
from __future__ import annotations

from typing import Callable

from ..manifest import DownloadError, http_fetch

_GCS_PREFIX = "gs://"


def parse_gcs_uri(uri: str) -> tuple[str, str]:
    if not uri.startswith(_GCS_PREFIX):
        raise DownloadError(f"niepoprawny gcs_uri: {uri!r}")
    bucket, _, name = uri[len(_GCS_PREFIX):].partition("/")
    if not bucket or not name:
        raise DownloadError(f"niepoprawny gcs_uri: {uri!r}")
    return bucket, name


def gcs_fetch(entry: dict, limit: int, allowed_bucket: str | None = None, client=None) -> bytes:
    """Odczyt obiektu z GCS. `allowed_bucket` (TE_UPLOAD_BUCKET) chroni przed czytaniem cudzych kubełków."""
    bucket_name, name = parse_gcs_uri(entry["gcs_uri"])
    if allowed_bucket and bucket_name != allowed_bucket:
        raise DownloadError(f"kubełek spoza dozwolonego: {bucket_name}")
    if client is None:
        try:
            from google.cloud import storage  # import leniwy: lokalnie i w testach nie jest potrzebny
        except ImportError as exc:
            raise DownloadError("brak biblioteki google-cloud-storage") from exc
        client = storage.Client()
    try:
        blob = client.bucket(bucket_name).get_blob(name)
        if blob is None:
            raise DownloadError("obiekt nie istnieje w GCS", 404)
        if blob.size is not None and blob.size > limit:
            raise DownloadError(f"plik większy niż limit {limit // (1024 * 1024)} MB")
        return blob.download_as_bytes()
    except DownloadError:
        raise
    except Exception as exc:  # noqa: BLE001 - błędy klienta GCS różnych typów = jeden powód pobrania
        raise DownloadError(f"błąd GCS: {exc}") from exc


def make_fetcher(allowed_bucket: str | None = None, gcs: Callable | None = None) -> Callable[[dict, int], bytes]:
    gcs = gcs or (lambda entry, limit: gcs_fetch(entry, limit, allowed_bucket))

    def fetch(entry: dict, limit: int) -> bytes:
        return gcs(entry, limit) if "gcs_uri" in entry else http_fetch(entry, limit)

    return fetch
