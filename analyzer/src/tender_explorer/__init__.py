"""Tender Explorer – analiza dokumentacji przetargowej."""
import os

# Semver silnika. Podbijać przy każdej zmianie rules.py, coverage.py i triage.py (zmieniają werdykt
# bez zmiany promptu, więc `prompt_version` ich nie widzi).
ENGINE_VERSION = "1.1.0"


def engine_version() -> str:
    """Pełna wersja do wyniku i `skip_if_unchanged`: semver plus skrót commita z budowy obrazu (TE_BUILD_SHA)."""
    sha = os.environ.get("TE_BUILD_SHA", "").strip()
    return f"{ENGINE_VERSION}+{sha}" if sha else ENGINE_VERSION
