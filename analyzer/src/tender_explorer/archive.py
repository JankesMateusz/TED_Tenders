"""Bezpieczne, rekurencyjne rozpakowywanie paczek ZIP."""
from __future__ import annotations

import shutil
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

MAX_DEPTH = 5
MAX_FILES = 2000
MAX_TOTAL_BYTES = 2 * 1024**3  # łączny rozmiar po rozpakowaniu


@dataclass
class ExpandedFile:
    path: Path  # ścieżka na dysku
    rel: str  # ścieżka logiczna wewnątrz przetargu (z "!" przy paczkach)


@dataclass
class ExpandResult:
    files: list[ExpandedFile] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def _fix_name(info: zipfile.ZipInfo) -> str:
    """zipfile dekoduje nazwy bez flagi UTF-8 jako cp437; polskie archiwa to zwykle cp852."""
    name = info.filename
    if info.flag_bits & 0x800:
        return name
    try:
        return name.encode("cp437").decode("cp852")
    except (UnicodeEncodeError, UnicodeDecodeError):
        return name


def _safe_parts(name: str) -> list[str]:
    parts = [p for p in PurePosixPath(name.replace("\\", "/")).parts if p not in ("", ".", "..", "/")]
    return [p.replace(":", "_") for p in parts]


def expand(source: Path, workdir: Path) -> ExpandResult:
    """Zwraca płaską listę plików z folderu/pliku; paczki ZIP rozpakowuje rekurencyjnie."""
    result = ExpandResult()
    state = {"files": 0, "bytes": 0}
    workdir.mkdir(parents=True, exist_ok=True)
    if source.is_dir():
        for p in sorted(x for x in source.rglob("*") if x.is_file()):
            _handle(p, p.relative_to(source).as_posix(), workdir, 0, result, state)
    else:
        _handle(source, source.name, workdir, 0, result, state)
    return result


def _handle(path: Path, rel: str, workdir: Path, depth: int, result: ExpandResult, state: dict) -> None:
    if state["files"] >= MAX_FILES:
        result.warnings.append(f"Przekroczono limit liczby plików ({MAX_FILES}); pominięto: {rel}")
        return
    if path.suffix.lower() == ".zip" and zipfile.is_zipfile(path):
        if depth >= MAX_DEPTH:
            result.warnings.append(f"Przekroczono głębokość zagnieżdżenia paczek: {rel}")
            return
        _unzip(path, rel, workdir, depth, result, state)
        return
    state["files"] += 1
    result.files.append(ExpandedFile(path, rel))


def _unique_dest(dest: Path) -> Path:
    """Dwa wpisy o tej samej ścieżce nie mogą nadpisać się po cichu."""
    candidate, n = dest, 1
    while candidate.exists():
        n += 1
        candidate = dest.with_name(f"{dest.stem}_{n}{dest.suffix}")
    return candidate


def _unzip(path: Path, rel: str, workdir: Path, depth: int, result: ExpandResult, state: dict) -> None:
    # Licznik zamiast hash(): hash() zmienia się między procesami i może kolidować.
    state["zips"] = state.get("zips", 0) + 1
    target = workdir / f"z{depth}_{state['zips']}"
    try:
        with zipfile.ZipFile(path) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                parts = _safe_parts(_fix_name(info))
                if not parts:
                    continue
                if state["files"] >= MAX_FILES:  # sprawdzane przed zapisem na dysk
                    result.warnings.append(f"Przekroczono limit liczby plików ({MAX_FILES}); pominięto resztę paczki: {rel}")
                    return
                state["bytes"] += info.file_size
                if state["bytes"] > MAX_TOTAL_BYTES:
                    result.warnings.append(f"Przekroczono limit rozmiaru po rozpakowaniu przy: {rel}")
                    return
                entry = f"{rel}!/{'/'.join(parts)}"
                # Błąd jednego wpisu (nazwa zarezerwowana w Windows, zbyt długa ścieżka,
                # zaszyfrowany plik) nie może przerywać reszty paczki.
                try:
                    dest = _unique_dest(target.joinpath(*parts))
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with zf.open(info) as src, open(dest, "wb") as out:
                        shutil.copyfileobj(src, out)
                except (zipfile.BadZipFile, RuntimeError, OSError) as exc:
                    result.warnings.append(f"Nie udało się rozpakować pliku {entry}: {exc}")
                    continue
                if dest.name != parts[-1]:
                    entry = f"{rel}!/{'/'.join([*parts[:-1], dest.name])}"
                    result.warnings.append(f"Powtórzona ścieżka w paczce, zapisano jako: {entry}")
                _handle(dest, entry, workdir, depth + 1, result, state)
    except (zipfile.BadZipFile, RuntimeError, OSError) as exc:
        result.warnings.append(f"Nie udało się rozpakować {rel}: {exc}")
