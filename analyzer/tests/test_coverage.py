"""Pokrycie dokumentacji: brak pełnego odczytu nigdy nie może dać ODPUŚĆ (audyt §2, P0-2, P0-4)."""
import pytest

from tender_explorer import analyze as analyze_mod
from tender_explorer.analyze import Document, plan_prompt
from tender_explorer.coverage import Coverage, scan_keywords
from tender_explorer.llm import Usage
from tender_explorer.pipeline import run_pipeline
from tender_explorer.rules import ODPUSCIC, SPRAWDZ, WPISAC, decide

ONE_LAPTOP_LINE = {
    "category": "LAPTOP", "name": "Laptop", "quantity": 12, "part": "1", "spec_summary": "i5",
    "print_formats_mentioned": [], "confidence": "WYSOKA", "bundled_with_other_item": False,
    "source_file": "opz.txt", "quote": "12 szt.",
}
NOTHING = {"items": []}
TWELVE_LAPTOPS = {"items": [ONE_LAPTOP_LINE]}

# Każda przyczyna braku pokrycia osobno.
GAPS = {
    "unreadable": Coverage(unreadable=["OPZ.rtf (nieobsługiwany format .rtf)"]),
    "partial": Coverage(partial=["opz.pdf: s. 3: OCR nieudany"]),
    "archive": Coverage(archive_problems=["Nie udało się rozpakować paczki.zip: uszkodzony"]),
    "truncated": Coverage(truncated=["formularz.xlsx"]),
    "keyword": Coverage(keyword_hits=["W pliku oswiadczenie.docx (pominięty po nazwie) występuje: laptop."]),
}


@pytest.mark.parametrize("gap", GAPS.values(), ids=GAPS.keys())
def test_gap_turns_skip_into_check_and_explains(gap):
    assert decide(NOTHING).verdict == ODPUSCIC  # bez luk jak dotąd
    v = decide(NOTHING, gap)
    assert v.verdict == SPRAWDZ
    assert len(v.reasons) >= 2 and gap.blocking_reasons()[0] in v.reasons


@pytest.mark.parametrize("gap", GAPS.values(), ids=GAPS.keys())
def test_gap_never_changes_enter(gap):
    assert decide(TWELVE_LAPTOPS, gap).verdict == WPISAC


def test_gap_does_not_change_check():
    unknown_qty = {"items": [{**ONE_LAPTOP_LINE, "quantity": None}]}
    assert decide(unknown_qty).verdict == SPRAWDZ
    assert decide(unknown_qty, GAPS["unreadable"]).verdict == SPRAWDZ


def test_files_skipped_by_name_alone_do_not_block():
    cov = Coverage(skipped_by_name=["JEDZ.pdf (rola: POMIJANY)"])
    assert cov.blocking_reasons() == []
    assert decide(NOTHING, cov).verdict == ODPUSCIC


def test_coverage_roundtrip_and_old_results_without_coverage():
    cov = Coverage(unreadable=["a"], keyword_hits=["b"])
    assert Coverage.from_dict(cov.to_dict()) == cov
    assert Coverage.from_dict(None).blocking_reasons() == []


def test_keyword_scan_hits_and_ignores_noise():
    hits = scan_keywords([
        ("oswiadczenie.docx", "pominięty po nazwie", "Wykonawca dostarczy 5 LAPTOPÓW oraz serwer."),
        ("rodo.pdf", "pominięty po nazwie", "Administratorem danych jest Gmina. Monitoring wizyjny."),
    ])
    assert len(hits) == 1 and "oswiadczenie.docx" in hits[0] and "laptop" in hits[0] and "serwer" in hits[0]


# --- obcięcie promptu ---------------------------------------------------------------------

def test_plan_prompt_reports_truncated_and_unseen_text():
    docs = [Document("a.txt", "A" * 100), Document("b.txt", "laptopy " * 50), Document("c.txt", "serwer")]
    plan = plan_prompt(docs, max_chars=200)
    assert plan.truncated == ["b.txt", "c.txt (w całości)"]
    assert "obcięto" in plan.prompt and "PLIK: c.txt" not in plan.prompt
    unseen = dict(plan.unseen)
    assert unseen["c.txt"] == "serwer"
    assert unseen["b.txt"] and unseen["b.txt"] in docs[1].text  # reszta, której model nie dostał


def test_plan_prompt_without_truncation_has_no_gaps():
    plan = plan_prompt([Document("a.txt", "krótki tekst")])
    assert plan.truncated == [] and plan.unseen == []


# --- cała ścieżka przez run_pipeline ------------------------------------------------------

class Fake:
    name = "fake"

    def __init__(self, items=()):
        self.items = list(items)

    def generate_json(self, system, prompt, schema):
        return {"procedure_type": "PRZETARG", "acquisition_form": "ZAKUP", "items": self.items, "warnings": []}, Usage(1, 1)


def tender(tmp_path, **files):
    d = tmp_path / "t"
    d.mkdir()
    for name, content in files.items():
        (d / name.replace("__", ".")).write_bytes(content if isinstance(content, bytes) else content.encode("utf-8"))
    return d


def test_pipeline_unreadable_file_blocks_skip(tmp_path):
    d = tender(tmp_path, opz__txt="Dostawa materiałów biurowych", OPZ_dodatek__rtf=b"{\\rtf1 laptopy}")
    r = run_pipeline(d, Fake())
    assert r["verdict"] == SPRAWDZ
    assert r["coverage"]["unreadable"] and "OPZ_dodatek.rtf" in r["coverage"]["unreadable"][0]
    assert any("Nie przeczytano" in x for x in r["reasons"])


def test_pipeline_keyword_in_skipped_file_blocks_skip(tmp_path):
    d = tender(tmp_path, opz__txt="Dostawa materiałów biurowych", Oswiadczenie__txt="Zamawiający kupi 20 laptopów.")
    r = run_pipeline(d, Fake())
    assert r["verdict"] == SPRAWDZ
    assert any("Oswiadczenie.txt" in h and "laptop" in h for h in r["coverage"]["keyword_hits"])


def test_pipeline_clean_skipped_file_keeps_skip(tmp_path):
    d = tender(tmp_path, opz__txt="Dostawa materiałów biurowych", Oswiadczenie__txt="Oświadczam, że nie podlegam wykluczeniu.")
    r = run_pipeline(d, Fake())
    assert r["verdict"] == ODPUSCIC
    assert r["coverage"]["skipped_by_name"] and not r["coverage"]["keyword_hits"]


def test_pipeline_truncation_blocks_skip(tmp_path, monkeypatch):
    d = tender(tmp_path, opz__txt="x " * 400 + "laptopy")
    real = analyze_mod.plan_prompt
    monkeypatch.setattr(analyze_mod, "plan_prompt", lambda docs: real(docs, max_chars=300))
    r = run_pipeline(d, Fake())
    assert r["verdict"] == SPRAWDZ and r["coverage"]["truncated"] == ["opz.txt"]
    assert r["coverage"]["keyword_hits"]  # słowo „laptopy” było w obciętej części


def test_pipeline_gaps_do_not_change_enter(tmp_path):
    d = tender(tmp_path, opz__txt="12 laptopów", dodatek__rtf=b"{\\rtf1}")
    assert run_pipeline(d, Fake([ONE_LAPTOP_LINE]))["verdict"] == WPISAC


def test_pipeline_result_contains_everything_needed_to_reevaluate(tmp_path):
    """evaluate.py liczy decide(extraction, coverage) z zapisanego pliku i musi dostać to samo, co aplikacja."""
    d = tender(tmp_path, opz__txt="Dostawa", dodatek__rtf=b"{\\rtf1}")
    r = run_pipeline(d, Fake())
    again = decide(r["extraction"], Coverage.from_dict(r["coverage"]))
    assert (again.verdict, again.reasons) == (r["verdict"], r["reasons"])


from tender_explorer.triage import is_boilerplate_name


@pytest.mark.parametrize("name", [
    "89.zip/zalacznik_nr_3___klauzula_informacyjna_z_art._13_rodo.doc", "x.zip/espd_request4.zip/espd-request.xml",
    "x.zip/Zał. nr 5_Wzór oświadczenia art. 108 ust. 1 pkt 5.docx", "77.zip/Dokumenty dotycz¥ce przynale¾noci do grupy kapitaowej.dot",
    "x.zip/Jednolity europejski dokument zamówienia.pdf",
    "x.zip/Załącznik nr 5 - wzór wykazu usług.docx",
])
def test_boilerplate_names(name):
    assert is_boilerplate_name(name)


@pytest.mark.parametrize("name", [
    "x.zip/zał_nr_3d_Wykaz elementów ICT - Office.docx", "x.zip/Formularz ofertowy wraz z oświadczeniami.docx",
    "x.zip/OPZ.docx", "x.zip/Wykaz dostaw.docx", "x.zip/Załącznik nr 3.docx",
])
def test_non_boilerplate_names(name):
    assert not is_boilerplate_name(name)


def test_pipeline_rodo_clause_with_generic_word_does_not_block(tmp_path):
    d = tender(tmp_path, opz__txt="Dostawa materiałów biurowych",
               klauzula_informacyjna_rodo__txt="Dane przetwarzamy na komputerze zamawiającego.",
               espd_request__xml=b"<espd>monitor</espd>")
    r = run_pipeline(d, Fake())
    assert r["verdict"] == ODPUSCIC
    assert not r["coverage"]["keyword_hits"] and not r["coverage"]["unreadable"]


def test_pipeline_non_form_file_with_generic_word_still_blocks(tmp_path):
    d = tender(tmp_path, opz__txt="Dostawa materiałów biurowych", Wykaz_elementow_ICT__txt="Zakres obejmuje komputer stacjonarny.")
    r = run_pipeline(d, Fake())
    assert r["verdict"] == SPRAWDZ


def test_form_keyword_already_covered_by_extraction_does_not_block():
    # odrzucone/13: ESPD powtarza tytuł zamówienia („dostawa 4 monitorów”), a model znalazł monitory w OPZ
    unseen = [("espd-request.pdf", "pominięty po nazwie", "Tytuł: dostawa 4 monitorów wielkoformatowych")]
    forms = frozenset({"espd-request.pdf"})
    assert scan_keywords(unseen, forms, frozenset({"MONITOR"})) == []
    assert scan_keywords(unseen, forms, frozenset({"LAPTOP"}))  # inna kategoria: dalej blokuje
    assert scan_keywords(unseen, forms)  # model nic nie znalazł: dalej blokuje


def test_non_form_file_hit_is_not_cleared_by_known_categories():
    unseen = [("Wykaz_ICT.txt", "pominięty po nazwie", "Zakres: 4 monitory")]
    assert scan_keywords(unseen, frozenset(), frozenset({"MONITOR"}))


# --- TE-2: pliki z manifestu, których nie udało się pobrać ---

def test_missing_inputs_block_skip_and_are_named():
    v = decide({"items": []}, Coverage(missing_inputs=["Część 1/formularz cenowy.xlsx"]))
    assert v.verdict == SPRAWDZ
    assert any("formularz cenowy.xlsx" in r for r in v.reasons)


def test_missing_inputs_never_change_enter():
    items = [{"category": "LAPTOP", "name": "L", "quantity": 12, "part": "1", "confidence": "WYSOKA",
              "print_formats_mentioned": [], "bundled_with_other_item": False}]
    assert decide({"items": items}, Coverage(missing_inputs=["x.pdf"])).verdict == WPISAC


def test_old_coverage_without_missing_inputs_still_loads():
    assert Coverage.from_dict({"unreadable": ["a"]}).missing_inputs == []


def test_pipeline_missing_inputs_block_skip(tmp_path):
    d = tender(tmp_path, opz__txt="Przedmiotem jest dostawa mebli biurowych.")
    assert run_pipeline(d, Fake())["verdict"] == ODPUSCIC  # bez parametru zachowanie bez zmian
    r = run_pipeline(d, Fake(), missing_inputs=["OPZ.pdf"])
    assert r["verdict"] == SPRAWDZ
    assert r["coverage"]["missing_inputs"] == ["OPZ.pdf"]
    assert any("OPZ.pdf" in x for x in r["reasons"])


# --- TE-10: kontrola kompletności (paczka bez dokumentu z pozycjami) ---

from tender_explorer.coverage import SWZ_MIN_CHARS, completeness_gaps  # noqa: E402


def _f(name, role, status="użyty"):
    return {"name": name, "role": role, "status": status}


def test_package_with_only_notice_and_contract_is_incomplete():
    files = [_f("ogloszenie.pdf", "OGLOSZENIE"), _f("umowa.pdf", "UMOWA"), _f("formularz.docx", "FORMULARZ_OFERTOWY")]
    gaps = completeness_gaps(files, {"ogloszenie.pdf": 20000, "umowa.pdf": 20000, "formularz.docx": 5000})
    assert gaps and "niepełną" in gaps[0]


@pytest.mark.parametrize("role", ["OPZ", "FORMULARZ_CENOWY", "PARAMETRY", "ZAPYTANIE_OFERTOWE", "NIEZNANY"])
def test_item_carrying_role_means_complete(role):
    assert completeness_gaps([_f("a.pdf", "OGLOSZENIE"), _f("b.pdf", role)], {"a.pdf": 100, "b.pdf": 100}) == []


def test_long_swz_alone_is_complete_short_swz_is_not():
    assert completeness_gaps([_f("swz.pdf", "SWZ")], {"swz.pdf": SWZ_MIN_CHARS}) == []
    assert completeness_gaps([_f("swz.pdf", "SWZ")], {"swz.pdf": SWZ_MIN_CHARS - 1})


def test_unused_files_do_not_count_as_carriers():
    files = [_f("ogloszenie.pdf", "OGLOSZENIE"), _f("opz.pdf", "OPZ", "nieczytany")]
    assert completeness_gaps(files, {"ogloszenie.pdf": 100})


def test_incomplete_package_blocks_skip_but_never_changes_enter_or_check():
    cov = Coverage(incomplete=["Dokumentacja wygląda na niepełną: x"])
    v = decide({"items": []}, cov)
    assert v.verdict == SPRAWDZ and any("niepełną" in r for r in v.reasons)
    items = [{"category": "LAPTOP", "name": "L", "quantity": 12, "part": "1", "confidence": "WYSOKA",
              "print_formats_mentioned": [], "bundled_with_other_item": False}]
    assert decide({"items": items}, cov).verdict == WPISAC


def test_old_coverage_without_incomplete_still_loads():
    assert Coverage.from_dict({"unreadable": ["a"]}).incomplete == []


def test_pipeline_package_without_item_document_gives_check(tmp_path):
    d = tender(tmp_path, ogloszenie__txt="Ogłoszenie o zamówieniu: dostawa mebli biurowych.")
    r = run_pipeline(d, Fake())
    assert r["verdict"] == SPRAWDZ
    assert r["coverage"]["incomplete"] and "niepełną" in r["coverage"]["incomplete"][0]
