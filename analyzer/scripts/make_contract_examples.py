"""Generuje przykłady kontraktu v1 (contracts/v1/examples/) prawdziwym kodem `analyze_manifest`
na atrapach sieci i modelu. Przykłady są więc zawsze zgodne z implementacją; test waliduje je ze schematem.

  python scripts/make_contract_examples.py
"""
import json
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from tender_explorer.llm import LLMError, Usage  # noqa: E402
from tender_explorer.manifest import DownloadError, analyze_manifest  # noqa: E402

OUT = ROOT / "contracts" / "v1" / "examples"
BASE = "https://ezamowienia.gov.pl/mp-readmodels/api/Tender/DownloadDocument/ocds-148610-aaaa/"
OPZ_TEXT = "Załącznik nr 2 – OPZ. Przedmiotem zamówienia jest dostawa 40 szt. laptopów. Procesor Intel Core i5."
FORM_TEXT = "Formularz cenowy. Część 1: laptop – 40 szt."


class Model:
    name = "gemini:gemini-3.5-flash-lite"

    def __init__(self, items=None, error=None):
        self.items, self.error = items, error

    def generate_json(self, system, prompt, schema):
        if self.error:
            raise self.error
        extraction = {"procedure_type": "PRZETARG", "acquisition_form": "ZAKUP", "warnings": [], "items": self.items or []}
        return extraction, Usage(42000, 1700, thinking_tokens=900)


LAPTOPS = [{"category": "LAPTOP", "name": "Laptop", "quantity": 40, "part": "1", "spec_summary": "Intel Core i5",
            "print_formats_mentioned": [], "confidence": "WYSOKA", "bundled_with_other_item": False,
            "source_file": "SWZ/Załącznik nr 2 - OPZ.txt", "quote": "dostawa 40 szt. laptopów"}]


def request(*files, skip=None):
    r = {"contract_version": "1", "request_id": "E_ZAMOWIENIA_2026-BZP-00123456_r7f3a", "files": list(files)}
    if skip:
        r["skip_if_unchanged"] = skip
    return r


F_OPZ = {"path": "SWZ/Załącznik nr 2 - OPZ.txt", "url": BASE + "11111111-1111-1111-1111-111111111111", "expected_bytes": None}
F_FORM = {"path": "Część 1/formularz cenowy.txt", "url": BASE + "22222222-2222-2222-2222-222222222222", "expected_bytes": None}
BODIES = {F_OPZ["url"]: OPZ_TEXT, F_FORM["url"]: FORM_TEXT}


def fetch_ok(entry, limit):
    return BODIES[entry["url"]].encode("utf-8")


def fetch_form_503(entry, limit):
    if entry["url"] == F_FORM["url"]:
        raise DownloadError("HTTP 503", 503)
    return fetch_ok(entry, limit)


def fetch_all_503(entry, limit):
    raise DownloadError("HTTP 503", 503)


def write(name, obj):
    (OUT / name).write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    req = request(F_OPZ, F_FORM)
    done = analyze_manifest(req, Model(LAPTOPS), fetch_ok)
    write("request.json", req)
    write("response_done.json", done)
    write("response_done_missing_inputs.json", analyze_manifest(req, Model(), fetch_form_503))
    skip = {"input_hash": done["input_hash"], "engine_version": done["engine_version"], "prompt_version": done["prompt_version"]}
    req_skip = request(F_OPZ, F_FORM, skip=skip)
    write("request_skip_if_unchanged.json", req_skip)
    write("response_unchanged.json", analyze_manifest(req_skip, Model(LAPTOPS), fetch_ok))
    write("response_failed_download.json", analyze_manifest(req, Model(), fetch_all_503))
    write("response_failed_model.json", analyze_manifest(req, Model(error=LLMError("HTTP 503: model overloaded")), fetch_ok))
    print("Zapisano przykłady w", OUT)


if __name__ == "__main__":
    main()
