"""Czyste funkcje skryptów (bez wywołań modelu)."""
import importlib.util
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"


def load(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


stability = load("stability")


def test_parse_arguments():
    assert stability.parse(["odrzucone/11", "wpisane/39", "-n", "5", "--sleep", "2"]) == (
        ["odrzucone/11", "wpisane/39"], 5, False, 2.0)
    assert stability.parse(["wpisane/1", "--holdout"]) == (["wpisane/1"], 3, True, 0.0)


def test_parse_rejects_unknown_argument():
    with pytest.raises(SystemExit):
        stability.parse(["wpisane/1", "--nieznany"])


def test_summarize_counts_stable_tenders_and_ignores_errors():
    verdicts = {
        "a/1": ["WPISAĆ", "WPISAĆ", "WPISAĆ"],
        "a/2": ["ODPUŚĆ", "SPRAWDŹ", "ODPUŚĆ"],  # niestabilny
        "a/3": [],  # same błędy API: nie jest oceniany
        "a/4": ["SPRAWDŹ"],
    }
    assert stability.summarize(verdicts) == (2, 3)


# --- export_decisions ---------------------------------------------------------------------------

export = load("export_decisions")


def tender_with_files(store, uploads, name, verdict, decision, reason, files):
    tid = store.create(name)
    store.finish(tid, {"verdict": verdict, "reasons": [f"powód systemu {tid}"], "prompt_version": "abc12345"})
    store.set_decision(tid, decision, reason)
    if files is not None:
        folder = uploads / str(tid)
        folder.mkdir(parents=True)
        for fname, content in files.items():
            (folder / fname).write_text(content, encoding="utf-8")
    return tid


def test_export_plan_labels_numbers_and_flags_differences(tmp_path):
    from tender_explorer.store import Store
    store, uploads, samples = Store(tmp_path / "t.sqlite"), tmp_path / "uploads", tmp_path / "samples"
    (samples / "wpisane" / "3").mkdir(parents=True)  # numeracja idzie od najwyższego istniejącego
    a = tender_with_files(store, uploads, "zgodny", "WPISAĆ", "WPISAĆ", None, {"opz.txt": "12 laptopów"})
    b = tender_with_files(store, uploads, "różny", "ODPUŚCIĆ", "WPISAĆ", "serwer w części 2", {"opz.txt": "x"})
    c = tender_with_files(store, uploads, "bez plików", "WPISAĆ", "WPISAĆ", None, None)
    plan, warnings = export.plan_export(store, uploads, samples)
    assert [(i.tender["id"], i.label, i.number, i.differs) for i in plan] == [(a, "wpisane", 4, False), (b, "wpisane", 5, True)]
    assert len(warnings) == 1 and f"#{c}" in warnings[0]


def test_export_apply_copies_files_writes_note_and_marks_exported(tmp_path):
    from tender_explorer.store import Store
    store, uploads, samples = Store(tmp_path / "t.sqlite"), tmp_path / "uploads", tmp_path / "samples"
    tid = tender_with_files(store, uploads, "przetarg X", "ODPUŚCIĆ", "WPISAĆ", "NAS jest w części 2", {"opz.txt": "treść"})
    plan, _ = export.plan_export(store, uploads, samples)
    assert not (samples / "wpisane").exists()  # plan niczego nie tworzy
    export.apply_export(store, plan)
    dest = samples / "wpisane" / "1"
    assert (dest / "opz.txt").read_text(encoding="utf-8") == "treść"
    note = (dest / "notatka.txt").read_text(encoding="utf-8")
    assert "NAS jest w części 2" in note and "Werdykt systemu: ODPUŚCIĆ" in note and "abc12345" in note
    assert store.get(tid)["exported_at"] and store.exportable() == []
    assert (uploads / str(tid) / "opz.txt").exists()  # pliki w aplikacji zostają


def test_export_note_matches_the_filter_that_hides_notes_from_the_model(tmp_path):
    from tender_explorer.pipeline import SAMPLE_NOTE_RE
    from tender_explorer.store import Store
    store, uploads, samples = Store(tmp_path / "t.sqlite"), tmp_path / "uploads", tmp_path / "samples"
    tender_with_files(store, uploads, "p", "WPISAĆ", "WPISAĆ", "x", {"notatka.txt": "wgrana notatka", "opz.txt": "y"})
    plan, _ = export.plan_export(store, uploads, samples)
    export.apply_export(store, plan)
    notes = [p.name for p in plan[0].dest.iterdir() if p.name.startswith("notatka")]
    assert sorted(notes) == ["notatka.txt", "notatka_decyzja.txt"]
    assert all(SAMPLE_NOTE_RE.match(n) for n in notes)


def test_export_refuses_to_overwrite_existing_sample(tmp_path):
    from tender_explorer.store import Store
    store, uploads, samples = Store(tmp_path / "t.sqlite"), tmp_path / "uploads", tmp_path / "samples"
    tender_with_files(store, uploads, "p", "WPISAĆ", "WPISAĆ", None, {"a.txt": "x"})
    plan, _ = export.plan_export(store, uploads, samples)
    plan[0].dest.mkdir(parents=True)
    with pytest.raises(FileExistsError):
        export.apply_export(store, plan)
    assert store.exportable()  # nie oznaczono jako wyeksportowany
