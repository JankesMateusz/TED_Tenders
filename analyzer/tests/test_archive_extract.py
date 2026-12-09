import io
import shutil
import warnings
import zipfile
from pathlib import Path

import docx

from tender_explorer import archive
from tender_explorer.archive import expand
from tender_explorer.extract import extract


def _zip_bytes(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return buf.getvalue()


def test_nested_zip_is_expanded(tmp_path: Path):
    inner = _zip_bytes({"a.txt": b"inner"})
    outer = tmp_path / "paczka.zip"
    outer.write_bytes(_zip_bytes({"dir/b.txt": b"outer", "inner.zip": inner}))
    res = expand(outer, tmp_path / "work")
    assert sorted(f.rel for f in res.files) == ["paczka.zip!/dir/b.txt", "paczka.zip!/inner.zip!/a.txt"]


def test_path_traversal_is_neutralised(tmp_path: Path):
    z = tmp_path / "evil.zip"
    z.write_bytes(_zip_bytes({"../../evil.txt": b"x"}))
    work = tmp_path / "work"
    res = expand(z, work)
    assert len(res.files) == 1
    assert work in res.files[0].path.parents


def test_one_failing_entry_does_not_abort_rest_of_archive(tmp_path: Path, monkeypatch):
    z = tmp_path / "p.zip"
    z.write_bytes(_zip_bytes({"a.txt": b"A", "zla.txt": b"Z", "b.txt": b"B"}))
    real_copy = shutil.copyfileobj

    def flaky_copy(src, dst, *args):
        if dst.name.endswith("zla.txt"):
            raise OSError("nazwa niedozwolona")
        return real_copy(src, dst, *args)

    monkeypatch.setattr(archive.shutil, "copyfileobj", flaky_copy)
    res = expand(z, tmp_path / "work")
    assert sorted(f.rel for f in res.files) == ["p.zip!/a.txt", "p.zip!/b.txt"]
    assert any("zla.txt" in w for w in res.warnings)


def test_duplicate_entry_paths_do_not_overwrite(tmp_path: Path):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("a.txt", b"pierwszy")
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")  # zipfile ostrzega o duplikacie nazwy
            zf.writestr("a.txt", b"drugi")
    z = tmp_path / "d.zip"
    z.write_bytes(buf.getvalue())
    res = expand(z, tmp_path / "work")
    assert sorted(f.path.read_bytes() for f in res.files) == [b"drugi", b"pierwszy"]
    assert len({f.rel for f in res.files}) == 2
    assert res.warnings


def test_file_limit_is_checked_before_writing(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(archive, "MAX_FILES", 1)
    z = tmp_path / "p.zip"
    z.write_bytes(_zip_bytes({"a.txt": b"A", "b.txt": b"B"}))
    work = tmp_path / "work"
    res = expand(z, work)
    assert [f.rel for f in res.files] == ["p.zip!/a.txt"]
    assert not list(work.rglob("b.txt"))  # nie wypakowano na dysk
    assert any("limit" in w for w in res.warnings)


def test_corrupt_zip_is_kept_as_plain_file(tmp_path: Path):
    z = tmp_path / "bad.zip"
    z.write_bytes(b"PK\x03\x04garbage")
    res = expand(z, tmp_path / "work")
    assert [f.rel for f in res.files] == ["bad.zip"]
    assert extract(res.files[0].path).skipped


def test_docx_table_text_is_extracted(tmp_path: Path):
    d = docx.Document()
    d.add_paragraph("Opis przedmiotu zamówienia")
    t = d.add_table(rows=1, cols=2)
    t.rows[0].cells[0].text = "Laptop"
    t.rows[0].cells[1].text = "15 szt."
    path = tmp_path / "opz.docx"
    d.save(path)
    text = extract(path).text
    assert "Laptop | 15 szt." in text


def test_cp1250_txt(tmp_path: Path):
    p = tmp_path / "u.txt"
    p.write_bytes("Materiały".encode("cp1250"))
    assert extract(p).text == "Materiały"


def test_unknown_format_is_skipped(tmp_path: Path):
    p = tmp_path / "x.dwg"
    p.write_bytes(b"1")
    assert extract(p).skipped


def test_odt_text_and_table_are_extracted(tmp_path: Path):
    ns = ('xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
          'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
          'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"')
    content = (
        f'<office:document-content {ns}><office:body><office:text>'
        '<text:h>Wycena</text:h><text:p>Zestaw<text:s text:c="2"/>komputerowy</text:p>'
        '<table:table><table:table-row>'
        '<table:table-cell><text:p>Laptop</text:p></table:table-cell>'
        '<table:table-cell><text:p>25</text:p></table:table-cell>'
        '</table:table-row></table:table>'
        '</office:text></office:body></office:document-content>'
    )
    p = tmp_path / "wycena.odt"
    p.write_bytes(_zip_bytes({"content.xml": content.encode("utf-8")}))
    ex = extract(p)
    assert ex.skipped is None and not ex.warnings
    assert "Wycena" in ex.text and "Zestaw  komputerowy" in ex.text and "Laptop | 25" in ex.text


def test_ods_sheets_repeats_and_empty_tail(tmp_path: Path):
    ns = ('xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
          'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
          'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"')
    content = (
        f'<office:document-content {ns}><office:body><office:spreadsheet>'
        '<table:table table:name="Kalkulacja">'
        '<table:table-row>'
        '<table:table-cell><text:p>Laptop</text:p></table:table-cell>'
        '<table:table-cell office:value-type="float" office:value="25"/>'  # liczba bez tekstu: bierzemy office:value
        '<table:table-cell table:number-columns-repeated="1000"/>'  # pusty ogon wiersza
        '</table:table-row>'
        '<table:table-row table:number-rows-repeated="1048570"><table:table-cell table:number-columns-repeated="1024"/></table:table-row>'
        '</table:table>'
        '<table:table table:name="Pusty"><table:table-row><table:table-cell/></table:table-row></table:table>'
        '<table:table table:name="Druga"><table:table-row><table:table-cell><text:p>Monitor</text:p></table:table-cell>'
        '<table:table-cell><text:p>3</text:p></table:table-cell></table:table-row></table:table>'
        '</office:spreadsheet></office:body></office:document-content>'
    )
    p = tmp_path / "kalkulacja.ods"
    p.write_bytes(_zip_bytes({"content.xml": content.encode("utf-8")}))
    ex = extract(p)
    assert ex.skipped is None and not ex.warnings
    assert [s.location for s in ex.segments] == ["arkusz: Kalkulacja", "arkusz: Druga"]  # pusty arkusz pomijamy
    assert ex.segments[0].text == "Laptop | 25"
    assert ex.segments[1].text == "Monitor | 3"


def test_corrupt_ods_does_not_raise(tmp_path: Path):
    p = tmp_path / "zepsuty.ods"
    p.write_bytes(b"to nie jest arkusz")
    ex = extract(p)
    assert ex.chars == 0 and ex.warnings


def test_corrupt_xls_does_not_raise(tmp_path: Path):
    p = tmp_path / "zepsuty.xls"
    p.write_bytes(b"to nie jest arkusz")
    ex = extract(p)
    assert ex.chars == 0 and ex.warnings  # błąd jednego pliku nie przerywa całości


def test_xls_sample_quantities_are_integers():
    # Próbki są poza gitem, więc test jest opcjonalny.
    sample = Path(__file__).resolve().parents[1] / "docs" / "samples" / "wpisane" / "13"
    files = list(sample.glob("*.xls"))
    if not files:
        import pytest
        pytest.skip("brak próbki wpisane/13")
    text = extract(files[0]).text
    assert "FORMULARZ ASORTYMENTOWO-CENOWY" in text and ".0 |" not in text


# --- lokalizacja antiword (plik .doc czytał się w Git Bash, a w aplikacji nie) -------------------------

def test_antiword_found_via_env_var(tmp_path, monkeypatch):
    from tender_explorer import extract as extract_mod
    exe = tmp_path / "moj_antiword.exe"
    exe.write_text("x")
    monkeypatch.setenv("ANTIWORD_CMD", str(exe))
    monkeypatch.setattr(extract_mod.shutil, "which", lambda name: None)
    assert extract_mod._find_antiword() == str(exe)


def test_antiword_falls_back_to_git_for_windows_location(tmp_path, monkeypatch):
    from tender_explorer import extract as extract_mod
    exe = tmp_path / "Git" / "mingw64" / "bin" / "antiword.exe"
    exe.parent.mkdir(parents=True)
    exe.write_text("x")
    monkeypatch.delenv("ANTIWORD_CMD", raising=False)
    monkeypatch.setattr(extract_mod.shutil, "which", lambda name: None)  # jak w cmd/PowerShell
    monkeypatch.setenv("ProgramFiles", str(tmp_path))
    monkeypatch.delenv("ProgramFiles(x86)", raising=False)
    assert extract_mod._find_antiword() == str(exe)


def test_antiword_missing_gives_actionable_warning(tmp_path, monkeypatch):
    from tender_explorer import extract as extract_mod
    monkeypatch.setattr(extract_mod, "_find_antiword", lambda: None)
    f = tmp_path / "a.doc"
    f.write_bytes(b"\xd0\xcf\x11\xe0")
    ex = extract_mod.extract(f)
    assert not ex.segments and "ANTIWORD_CMD" in ex.warnings[0]


def test_docx_with_doc_extension_is_read_without_antiword(tmp_path, monkeypatch):
    # plik DOCX nazwany .doc (zdarza się w paczkach zamawiających) – antiword go nie czyta
    from tender_explorer import extract as extract_mod
    monkeypatch.setattr(extract_mod, "_find_antiword", lambda: None)
    d = docx.Document()
    d.add_paragraph("Dostawa materiałów eksploatacyjnych")
    f = tmp_path / "swz.doc"
    d.save(str(f))
    ex = extract_mod.extract(f)
    assert not ex.warnings
    assert "materiałów eksploatacyjnych" in "\n".join(s.text for s in ex.segments)
