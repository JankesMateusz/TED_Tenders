"""Etap D: sanity check kategorii (P1-3), walidacja odpowiedzi modelu i normalizacja części (P1-4)."""
import pytest

from tender_explorer.rules import ODPUSCIC, SPRAWDZ, WPISAC, decide, normalize_part


def item(cat, name, qty=1, part="1", conf="WYSOKA", **extra):
    return {"category": cat, "name": name, "quantity": qty, "part": part, "spec_summary": name,
            "print_formats_mentioned": [], "confidence": conf, "bundled_with_other_item": False,
            "source_file": "opz.docx", "quote": "x", **extra}


# --- P1-3: podejrzana kategoria -------------------------------------------------------------

@pytest.mark.parametrize("name", [
    "Zasilacz bezprzerwowy UPS o mocy min. 2000 VA", "UPS On-line 2000 VA rack 19\"", "Przełącznik sieciowy 24 porty",
    "Router brzegowy", "Firewall UTM", "Szafa rack 42U", "Akumulatory AGM", "Dysk twardy 4 TB do NAS",
    "Karta sieciowa 10G", "Agregat prądotwórczy",
])
def test_auxiliary_hardware_as_server_cannot_qualify(name):
    v = decide({"items": [item("SERWER_NAS", name, qty=2)]})
    assert v.verdict == SPRAWDZ  # nie WPISAĆ (fałszywa kwalifikacja) i nie ODPUŚCIĆ (cicha utrata)
    assert any("Podejrzana kategoria" in r for r in v.reasons)


@pytest.mark.parametrize("name", [
    "Serwer rack 2U z dyskami SSD i redundantnymi zasilaczami", "Macierz dyskowa SAN 24 dyski",
    "Serwer NAS 4-dyskowy", "Serwer back up",
    # Przypadek z regresji (wpisane/24): opis montażu w szafie nie czyni NAS-a szafą.
    "Serwery: 4-dyskowego serwera plików NAS w obudowie do montażu w szafie rack 19\" (1U)",
    "Serwer rack z listwą zasilającą i kartą sieciową",
])
def test_real_servers_are_not_flagged(name):
    assert decide({"items": [item("SERWER", name)]}).verdict == WPISAC


def test_suspicious_item_does_not_hide_a_real_server():
    v = decide({"items": [item("SERWER_NAS", "UPS On-line 2000 VA", part="1"), item("SERWER", "Serwer back up", part="2")]})
    assert v.verdict == WPISAC
    assert any("Serwer" in q or "SERWER" in q for q in v.qualifying)
    assert any("Podejrzana kategoria" in r and "dodatkowo wątpliwe" in r for r in v.reasons)


def test_suspicious_item_is_not_summed_into_thresholds():
    # 6 „laptopów” i podejrzany serwer: suma laptopów nie zmienia się przez pozycję pomocniczą
    v = decide({"items": [item("LAPTOP", "Laptop", qty=6), item("SERWER", "Switch 48 portów", qty=1)]})
    assert v.verdict == SPRAWDZ and not v.qualifying


def test_suspicious_check_applies_only_to_always_one_categories():
    # UPS jako INNE jest poprawny; podejrzenie dotyczy tylko kategorii z progiem 1 szt.
    assert decide({"items": [item("INNE", "UPS 2000 VA", qty=2)]}).verdict == ODPUSCIC
    assert decide({"items": [item("LAPTOP", "Laptop z torbą i akumulatorem", qty=12)]}).verdict == WPISAC


# --- P1-4: walidacja odpowiedzi modelu -------------------------------------------------------

def test_unknown_category_is_check_not_silent_skip():
    v = decide({"items": [item("SERWERR", "Serwer")]})
    assert v.verdict == SPRAWDZ and "Nieznana kategoria" in v.reasons[0]


def test_item_without_category_does_not_raise():
    v = decide({"items": [{"name": "Coś", "quantity": 3}]})
    assert v.verdict == SPRAWDZ


@pytest.mark.parametrize("extraction", [{}, {"items": None}, {"items": "brak"}, {"items": [None, "x"]}])
def test_malformed_extraction_is_check_never_skip(extraction):
    assert decide(extraction).verdict == SPRAWDZ


def test_missing_items_key_no_longer_means_skip():
    # Dawniej brak klucza „items” dawał ODPUŚĆ (get z domyślną pustą listą).
    assert decide({"procedure_type": "PRZETARG"}).verdict == SPRAWDZ


def test_empty_items_list_is_still_a_legitimate_skip():
    assert decide({"items": []}).verdict == ODPUSCIC


@pytest.mark.parametrize("raw,expected", [("12", 12), (12.0, 12), (None, None), ("dwanaście", None), (-3, None), (True, None)])
def test_quantity_is_coerced_or_treated_as_unknown(raw, expected):
    v = decide({"items": [item("LAPTOP", "Laptop", qty=raw)]})
    if expected == 12:
        assert v.verdict == WPISAC
    else:
        assert v.verdict == SPRAWDZ  # nieznana ilość to nigdy ODPUŚĆ


def test_invalid_item_does_not_block_valid_enter():
    v = decide({"items": [item("LAPTOP", "Laptop", qty=12), {"category": "ZMYŚLONA", "name": "x"}]})
    assert v.verdict == WPISAC
    assert any("Nieznana kategoria" in r for r in v.reasons)


# --- normalizacja części ---------------------------------------------------------------------

@pytest.mark.parametrize("raw,expected", [
    ("1", "1"), ("Część 1", "1"), ("CZĘŚĆ I", "1"), ("CZĘŚC II", "2"), ("II", "2"), ("część IV", "4"),
    ("Zadanie nr 3", "3"), ("zad. 2", "2"), ("Pakiet 5", "5"), ("2a", "2a"), ("Część 1 – Laptopy", "1"),
    ("", "1"), (None, "1"), (3, "3"),
])
def test_normalize_part(raw, expected):
    assert normalize_part(raw) == expected


def test_unrecognised_part_is_kept_as_is():
    assert normalize_part("Gmina Wieś, szkoła nr 5") == "Gmina Wieś, szkoła nr 5"


def test_parts_are_compared_after_normalization():
    v = decide({"items": [item("LAPTOP", "Laptop", qty=6, part="Część 1"), item("LAPTOP", "Laptop", qty=6, part="CZĘŚĆ II")]})
    assert v.verdict == WPISAC
    assert "['1', '2']" in v.qualifying[0]
