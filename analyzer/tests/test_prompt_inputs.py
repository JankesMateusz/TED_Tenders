"""Wejście do modelu: lokalizatory segmentów, kolejność dokumentów, wersja promptu (audyt P0-3, P0-4a, P1-7)."""
import openpyxl

from tender_explorer.analyze import SYSTEM, prompt_version
from tender_explorer.extract import extract
from tender_explorer.llm import Usage
from tender_explorer.pipeline import run_pipeline


class Recorder:
    name = "fake:model-a"

    def __init__(self):
        self.prompts = []

    def generate_json(self, system, prompt, schema):
        self.prompts.append(prompt)
        return {"procedure_type": "PRZETARG", "acquisition_form": "ZAKUP", "items": [], "warnings": []}, Usage(1, 1)


def two_sheet_xlsx(path):
    wb = openpyxl.Workbook()
    wb.active.title = "Część 1"
    wb.active.append(["Laptop Dell", 10])
    wb.create_sheet("Część 2").append(["Laptop Apple", 1])
    wb.save(path)


def test_sheet_names_reach_the_model(tmp_path):
    two_sheet_xlsx(tmp_path / "formularz.xlsx")
    ex = extract(tmp_path / "formularz.xlsx")
    assert "--- arkusz: Część 1 ---\nLaptop Dell | 10" in ex.located_text
    assert "--- arkusz: Część 2 ---\nLaptop Apple | 1" in ex.located_text
    assert "arkusz" not in ex.text  # tekst bez nagłówków (triaż, siatka słów kluczowych) pozostaje czysty


def test_single_segment_files_get_no_noise_header(tmp_path):
    (tmp_path / "opz.txt").write_text("Dostawa 12 laptopów", encoding="utf-8")
    assert extract(tmp_path / "opz.txt").located_text == "Dostawa 12 laptopów"


def test_pipeline_prompt_contains_sheet_markers(tmp_path):
    d = tmp_path / "t"
    d.mkdir()
    two_sheet_xlsx(d / "Formularz cenowy.xlsx")
    rec = Recorder()
    run_pipeline(d, rec)
    assert "--- arkusz: Część 2 ---" in rec.prompts[0]
    assert "arkusz" in SYSTEM and "Część 2" in SYSTEM  # reguła 4 tłumaczy znaczniki


def test_documents_are_ordered_by_role_not_by_path(tmp_path):
    d = tmp_path / "t"
    d.mkdir()
    for name in ("a_nieznany.txt", "b_umowa.txt", "c_SWZ.txt", "d_OPZ.txt", "e_formularz cenowy.txt"):
        (d / name).write_text(f"treść {name}", encoding="utf-8")
    rec = Recorder()
    run_pipeline(d, rec)
    order = [rec.prompts[0].index(f"PLIK: {n}") for n in ("e_formularz cenowy.txt", "d_OPZ.txt", "c_SWZ.txt", "b_umowa.txt", "a_nieznany.txt")]
    assert order == sorted(order)


def test_prompt_version_is_stable_and_depends_on_model():
    assert prompt_version("gemini:a") == prompt_version("gemini:a")
    assert prompt_version("gemini:a") != prompt_version("gemini:b")
    assert len(prompt_version("x")) == 8


def test_result_records_prompt_version(tmp_path):
    d = tmp_path / "t"
    d.mkdir()
    (d / "opz.txt").write_text("tekst", encoding="utf-8")
    assert run_pipeline(d, Recorder())["prompt_version"] == prompt_version("fake:model-a")
