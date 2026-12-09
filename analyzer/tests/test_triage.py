import pytest

from tender_explorer.triage import *


@pytest.mark.parametrize("name,role", [
    ("02_zal._nr_1_do_swz_-_opz_5285809.pdf", OPZ),
    ("załącznik nr 3 - szczegółowy formularz cenowy.docx", CENOWY),
    ("Zał. 3a do SWZ - Formularz cenowy.xlsx", CENOWY),
    ("Załącznik nr 2 - Formularz asortymentowo-cenowy.xlsx", CENOWY),
    ("Załącznik nr 8 - Wzór wykazu osób.docx", POMIJANY),
    ("Załącznik nr 4 - Oświadczenia o niepodl. wyklucz. w post..docx", POMIJANY),
    ("zal_5_grupa_kapitalowa.doc", POMIJANY),
    ("Zapytanie_ofertowe.pdf", ZAPYTANIE),
    ("SWZ_18_2026.pdf", SWZ),
    ("UWAGA.txt", STOPKA),
    ("STWIORB ZJEWM Kraków.doc", BUDOWLANY),
    ("zalacznik-nr-4-wzor-umowy.docx", UMOWA),
])
def test_name_classification(name, role):
    assert classify_file(name).role == role


@pytest.mark.parametrize("name,role", [
    # Przypadki z audytu (P0-1): plik istotny nigdy nie może zostać pominięty.
    ("OPZ - serwis środowiska druku.pdf", OPZ),
    ("Opis przedmiotu zamówienia - usługa środowiska wydruku.docx", OPZ),
    ("Formularz ofertowy wraz z oświadczeniami.docx", OFERTOWY),
    ("Opis przedmiotu zamówienia - konserwator sieci.pdf", OPZ),
    ("Uwaga - zmiana ilości laptopów.pdf", NIEZNANY),
    ("przyjedzie.pdf", NIEZNANY),
    ("Formularz cenowy - klauzula informacyjna RODO.xlsx", CENOWY),
    # Pliki, które nadal mają być pomijane.
    ("Klauzula RODO.pdf", POMIJANY),
    ("JEDZ.pdf", POMIJANY),
    ("Konserwator.pdf", BUDOWLANY),
    ("STWiORB - roboty elektryczne.pdf", BUDOWLANY),
])
def test_name_classification_audit_cases(name, role):
    assert classify_file(name).role == role


def test_content_never_marks_file_as_skipped():
    t = classify_file("248_Postepowanie.pdf", "Zamawiający wymaga złożenia oświadczenia o ...")
    assert t.role == NIEZNANY


def test_content_can_identify_opz_for_opaque_name():
    assert classify_file("Zalacznik 3.docx", "Opis przedmiotu zamówienia\n...").role == OPZ


def test_attachment_number():
    assert attachment_number("zalacznik-nr-2a-formularz.docx") == "2a"
    assert attachment_number("05_zal._nr_4_do_swz_wzor.pdf") == "4"
    assert attachment_number("SWZ.pdf") is None
