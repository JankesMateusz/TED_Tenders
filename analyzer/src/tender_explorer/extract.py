"""Ekstrakcja tekstu z PDF, DOCX, XLSX, XLS, ODT, DOC i TXT z lokalizatorami (strona/arkusz)."""
from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

import pymupdf

from . import ocr

MIN_PAGE_CHARS = 50  # poniżej tego uznajemy stronę PDF za skan i robimy OCR
OCR_DPI = 250
BLANK_DPI = 100  # rozdzielczość testu „pusta strona”
BLANK_INK_LEVEL = 200  # piksel ciemniejszy niż to (0–255) liczy się jako treść
BLANK_MAX_INK = 0.0002  # poniżej 0,02% ciemnych pikseli (ok. 190 px na stronie A4) strona jest pusta
UNLOCATED = {"dokument", "tekst"}  # lokalizatory bez informacji (jeden segment na plik)
IMAGE_EXTS ={".jpg", ".jpeg", ".png", ".tif", ".tiff", ".bmp", ".gif"}


@dataclass
class Segment:
    location: str  # np. "s. 3", "arkusz: Formularz"
    text: str
    ocr: bool = False


@dataclass
class Extraction:
    segments: list[Segment] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    skipped: str | None = None  # powód pominięcia całego pliku

    @property
    def text(self) -> str:
        return "\n\n".join(s.text for s in self.segments)

    @property
    def located_text(self) -> str:
        """Tekst dla modelu z nagłówkami segmentów („--- arkusz: Część 2 ---”, „--- s. 4 ---”).

        Nazwa arkusza bywa jedynym sygnałem, do której części przetargu należą pozycje.
        Segmenty bez znaczącego lokalizatora (cały dokument, zwykły tekst) idą bez nagłówka.
        """
        return "\n\n".join(
            s.text if s.location in UNLOCATED else f"--- {s.location} ---\n{s.text}" for s in self.segments
        )

    @property
    def chars(self) -> int:
        return sum(len(s.text) for s in self.segments)

    @property
    def ocr_pages(self) -> int:
        return sum(1 for s in self.segments if s.ocr)


def extract(path: Path, use_ocr: bool = True) -> Extraction:
    ext = path.suffix.lower()
    try:
        if ext == ".pdf":
            return _pdf(path, use_ocr)
        if ext == ".docx":
            return _docx(path)
        if ext == ".xlsx":
            return _xlsx(path)
        if ext == ".xls":
            return _xls(path)
        if ext == ".odt":
            return _odt(path)
        if ext == ".ods":
            return _ods(path)
        if ext == ".doc":
            return _doc(path)
        if ext == ".txt":
            return _txt(path)
        if ext in IMAGE_EXTS:
            return Extraction(skipped="obraz (pomijany domyślnie)")
        return Extraction(skipped=f"nieobsługiwany format {ext or '(brak)'}")
    except Exception as exc:  # błąd jednego pliku nie może przerwać całego przetargu
        return Extraction(warnings=[f"Błąd ekstrakcji: {type(exc).__name__}: {exc}"])


def _is_blank(page) -> bool:
    """Strona bez widocznej treści (pusta kartka, także zeskanowana, z drobnymi śladami skanera).

    Pomija tylko strony, na których prawie nie ma ciemnych pikseli; strona z choćby krótkim
    napisem, pieczątką lub tabelą nie jest pusta. Przy błędzie renderowania zakładamy, że nie jest.
    """
    try:
        samples = page.get_pixmap(dpi=BLANK_DPI, colorspace=pymupdf.csGRAY).samples
    except Exception:
        return False
    return sum(1 for b in samples if b < BLANK_INK_LEVEL) / max(1, len(samples)) < BLANK_MAX_INK


def _pdf(path: Path, use_ocr: bool) -> Extraction:
    out = Extraction()
    with pymupdf.open(path) as doc:
        for i, page in enumerate(doc, 1):
            text = page.get_text().strip()
            if not text and _is_blank(page):
                continue  # pusta strona to nie luka w pokryciu i nie ma po co robić OCR
            if len(text) >= MIN_PAGE_CHARS or not use_ocr:
                if text:
                    out.segments.append(Segment(f"s. {i}", text))
                elif not use_ocr:
                    out.warnings.append(f"s. {i}: brak tekstu (OCR wyłączony)")
                continue
            try:
                png = page.get_pixmap(dpi=OCR_DPI).tobytes("png")
                text = ocr.ocr_png(png).strip()
            except Exception as exc:
                out.warnings.append(f"s. {i}: OCR nieudany: {exc}")
                continue
            if text:
                out.segments.append(Segment(f"s. {i}", text, ocr=True))
            else:
                out.warnings.append(f"s. {i}: OCR nie rozpoznał tekstu")
    return out


def _docx(path: Path) -> Extraction:
    import docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    d = docx.Document(path)
    lines: list[str] = []
    for child in d.element.body.iterchildren():
        tag = child.tag.rsplit("}", 1)[-1]
        if tag == "p":
            t = Paragraph(child, d).text.strip()
            if t:
                lines.append(t)
        elif tag == "tbl":
            for row in Table(child, d).rows:
                cells: list[str] = []
                for c in row.cells:  # scalone komórki powtarzają się – usuwamy sąsiednie duplikaty
                    t = c.text.strip().replace("\n", " ")
                    if not cells or cells[-1] != t:
                        cells.append(t)
                if any(cells):
                    lines.append(" | ".join(cells))
    out = Extraction()
    if lines:
        out.segments.append(Segment("dokument", "\n".join(lines)))
    return out


def _xlsx(path: Path) -> Extraction:
    import openpyxl

    out = Extraction()
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        for ws in wb.worksheets:
            lines = []
            for row in ws.iter_rows(values_only=True):
                cells = ["" if v is None else str(v).strip() for v in row]
                if any(cells):
                    lines.append(" | ".join(cells).rstrip(" |"))
            if lines:
                out.segments.append(Segment(f"arkusz: {ws.title}", "\n".join(lines)))
    finally:
        wb.close()
    return out


def _xls(path: Path) -> Extraction:
    import xlrd

    out = Extraction()
    wb = xlrd.open_workbook(path, on_demand=True)
    try:
        for ws in wb.sheets():
            lines = []
            for r in range(ws.nrows):
                cells = []
                for c in ws.row(r):
                    # xlrd zwraca liczby jako float (8.0) – całkowite pokazujemy bez ".0", by ilości były czytelne
                    v = c.value
                    cells.append(str(int(v)) if isinstance(v, float) and v.is_integer() else str(v).strip())
                if any(cells):
                    lines.append(" | ".join(cells).rstrip(" |"))
            if lines:
                out.segments.append(Segment(f"arkusz: {ws.name}", "\n".join(lines)))
    finally:
        wb.release_resources()
    return out


_ODF_NS = "{urn:oasis:names:tc:opendocument:xmlns:"
_ODF_TEXT, _ODF_TABLE = _ODF_NS + "text:1.0}", _ODF_NS + "table:1.0}"


def _odf_text(el) -> str:
    """Tekst elementu ODF; spacje i tabulatory zapisane jako znaczniki zamieniamy na odstępy."""
    parts = [el.text or ""]
    for ch in el:
        tag = ch.tag.rsplit("}", 1)[-1]
        if tag == "s":
            parts.append(" " * int(ch.get(_ODF_TEXT + "c", "1")))
        elif tag == "tab":
            parts.append(" ")
        elif tag == "line-break":
            parts.append("\n")
        else:
            parts.append(_odf_text(ch))
        parts.append(ch.tail or "")
    return "".join(parts)


def _odt(path: Path) -> Extraction:
    """Tekst z ODT (ZIP z content.xml) bez zewnętrznych bibliotek; tabele jako wiersze 'a | b'."""
    import zipfile
    from xml.etree import ElementTree

    with zipfile.ZipFile(path) as z:
        root = ElementTree.fromstring(z.read("content.xml"))
    body = root.find(f".//{_ODF_NS}office:1.0}}text")
    lines: list[str] = []

    def walk(parent) -> None:
        for el in parent:
            if el.tag in (_ODF_TEXT + "p", _ODF_TEXT + "h"):
                t = _odf_text(el).strip()
                if t:
                    lines.append(t)
            elif el.tag == _ODF_TABLE + "table":
                for row in el.iter(_ODF_TABLE + "table-row"):
                    cells = [" ".join(_odf_text(p).strip() for p in cell.iter(_ODF_TEXT + "p")).strip()
                             for cell in row if cell.tag == _ODF_TABLE + "table-cell"]
                    if any(cells):
                        lines.append(" | ".join(cells).rstrip(" |"))
            else:
                walk(el)  # np. text:list, text:section

    if body is not None:
        walk(body)
    out = Extraction()
    if lines:
        out.segments.append(Segment("dokument", "\n".join(lines)))
    return out


_ODF_MAX_REPEAT = 50  # ile razy rozwijamy powtórzone niepuste wiersze/komórki (puste ogony ODS mają do miliona powtórzeń)


def _ods(path: Path) -> Extraction:
    """Arkusze z ODS (ZIP z content.xml) bez zewnętrznych bibliotek; segment na arkusz, wiersze 'a | b' jak w XLSX."""
    import zipfile
    from xml.etree import ElementTree

    with zipfile.ZipFile(path) as z:
        root = ElementTree.fromstring(z.read("content.xml"))
    out = Extraction()
    for sheet in root.iter(_ODF_TABLE + "table"):
        lines: list[str] = []
        for row in sheet.iter(_ODF_TABLE + "table-row"):
            cells: list[str] = []
            for cell in row:
                if cell.tag not in (_ODF_TABLE + "table-cell", _ODF_TABLE + "covered-table-cell"):
                    continue
                # Tekst z text:p to wartość tak, jak ją widać w arkuszu; office:value tylko, gdy komórka nie ma tekstu
                text = " ".join(_odf_text(p).strip() for p in cell.iter(_ODF_TEXT + "p")).strip()
                value = text or cell.get(_ODF_NS + "office:1.0}value", "")
                repeat = min(int(cell.get(_ODF_TABLE + "number-columns-repeated", "1")), _ODF_MAX_REPEAT if value else 1)
                cells.extend([value] * repeat)
            if any(cells):
                line = " | ".join(cells).rstrip(" |")
                lines.extend([line] * min(int(row.get(_ODF_TABLE + "number-rows-repeated", "1")), _ODF_MAX_REPEAT))
        if lines:
            out.segments.append(Segment(f"arkusz: {sheet.get(_ODF_TABLE + 'name', '')}", "\n".join(lines)))
    return out


def _find_antiword() -> str | None:
    """antiword z ANTIWORD_CMD, z PATH albo z instalacji Git for Windows.

    Ostatnia lokalizacja jest potrzebna, bo Git Bash widzi mingw64/bin w PATH, a zwykły Windows
    (cmd, PowerShell, uruchom.bat) nie: ten sam plik .doc czytał się w terminalu deweloperskim,
    a w aplikacji nie.
    """
    configured = os.environ.get("ANTIWORD_CMD")
    if configured and Path(configured).is_file():
        return configured
    if found := shutil.which("antiword"):
        return found
    for base in (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)")):
        if base and (candidate := Path(base) / "Git" / "mingw64" / "bin" / "antiword.exe").is_file():
            return str(candidate)
    return None


def _doc(path: Path) -> Extraction:
    # Zamawiający bywa, że nazywa plik DOCX rozszerzeniem .doc (np. 144_bzp-pb121906695_zal.zip);
    # antiword czyta tylko binarny format Worda (nagłówek OLE), a DOCX to archiwum ZIP ("PK").
    with path.open("rb") as fh:
        if fh.read(2) == b"PK":
            return _docx(path)
    exe = _find_antiword()
    if not exe:
        return Extraction(warnings=["Brak antiword – nie można odczytać pliku .doc (ustaw ANTIWORD_CMD)"])
    # antiword na Windows nie otwiera ścieżek z polskimi znakami – kopiujemy do pliku o nazwie ASCII
    with tempfile.TemporaryDirectory() as tmp:
        ascii_copy = Path(tmp) / "in.doc"
        shutil.copyfile(path, ascii_copy)
        proc = subprocess.run([exe, "-m", "UTF-8.txt", str(ascii_copy)], capture_output=True, timeout=60)
    text = proc.stdout.decode("utf-8", "replace").strip()
    if proc.returncode != 0 or not text:
        return Extraction(warnings=[f"antiword nie odczytał pliku: {proc.stderr.decode('utf-8','replace')[:200]}"])
    return Extraction(segments=[Segment("dokument", text)])


def _txt(path: Path) -> Extraction:
    raw = path.read_bytes()
    for enc in ("utf-8", "cp1250"):
        try:
            return Extraction(segments=[Segment("tekst", raw.decode(enc))])
        except UnicodeDecodeError:
            continue
    return Extraction(segments=[Segment("tekst", raw.decode("latin-1"))])
