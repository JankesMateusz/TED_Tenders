"""Puste strony PDF nie są luką w pokryciu; strona z treścią, której nie umiemy odczytać, nadal jest."""
import pymupdf

from tender_explorer.extract import extract


def make_pdf(path, pages):
    doc = pymupdf.open()
    for kind in pages:
        page = doc.new_page()
        if kind == "tekst":
            page.insert_text((72, 100), "Dostawa 12 laptopow. " * 6)
        elif kind == "skan":  # obraz z czarnym blokiem, bez warstwy tekstowej (jak zeskanowana tabela)
            pix = pymupdf.Pixmap(pymupdf.csGRAY, pymupdf.IRect(0, 0, 300, 200), False)
            pix.clear_with(0)
            page.insert_image(pymupdf.Rect(72, 100, 372, 300), pixmap=pix)
        elif kind == "pusty_skan":  # obraz niemal biały (szum skanera), bez treści
            pix = pymupdf.Pixmap(pymupdf.csGRAY, pymupdf.IRect(0, 0, 300, 400), False)
            pix.clear_with(250)
            page.insert_image(page.rect, pixmap=pix)
    doc.save(path)
    doc.close()


def test_blank_pages_are_not_reported_as_gaps(tmp_path):
    make_pdf(tmp_path / "a.pdf", ["tekst", "pusty", "pusty_skan"])
    ex = extract(tmp_path / "a.pdf", use_ocr=False)
    assert [s.location for s in ex.segments] == ["s. 1"]
    assert ex.warnings == []


def test_page_with_unreadable_content_is_still_a_gap(tmp_path):
    make_pdf(tmp_path / "b.pdf", ["tekst", "skan"])
    ex = extract(tmp_path / "b.pdf", use_ocr=False)
    assert [s.location for s in ex.segments] == ["s. 1"]
    assert len(ex.warnings) == 1 and ex.warnings[0].startswith("s. 2:")
