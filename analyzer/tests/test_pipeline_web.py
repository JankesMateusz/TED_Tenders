"""Testy pipeline, magazynu i API na sztucznym dostawcy modelu (bez sieci)."""
import time

import pytest
from fastapi.testclient import TestClient

from tender_explorer.llm import Usage
from tender_explorer.pipeline import PipelineError, run_pipeline
from tender_explorer.rules import ODPUSCIC, WPISAC
from tender_explorer.store import FINAL_STATUSES, Store
from tender_explorer.web import create_app


class FakeProvider:
    name = "fake"

    def __init__(self, items):
        self.items = items
        self.prompts = []

    def generate_json(self, system, prompt, schema):
        self.prompts.append(prompt)
        return {"procedure_type": "PRZETARG", "acquisition_form": "ZAKUP", "items": self.items, "warnings": []}, Usage(1, 1)


def laptops(qty):
    return [{"category": "LAPTOP", "name": "Laptop", "quantity": qty, "part": "1", "spec_summary": "i5",
             "print_formats_mentioned": [], "confidence": "WYSOKA", "bundled_with_other_item": False,
             "source_file": "opz.txt", "quote": f"{qty} szt. laptopów"}]


@pytest.fixture
def tender_dir(tmp_path):
    d = tmp_path / "src"
    d.mkdir()
    (d / "opz.txt").write_text("Dostawa 12 szt. laptopów", encoding="utf-8")
    return d


def test_pipeline_returns_verdict_files_and_events(tender_dir):
    events = []
    result = run_pipeline(tender_dir, FakeProvider(laptops(12)), events.append)
    assert result["verdict"] == WPISAC
    assert result["items"][0]["threshold"] == 10
    assert [f["name"] for f in result["files"]] == ["opz.txt"]
    assert any("Rozpakowano" in e for e in events) and any("zakończona" in e for e in events)


def test_pipeline_refuses_verdict_without_readable_documents(tmp_path):
    d = tmp_path / "empty"
    d.mkdir()
    (d / "pusty.txt").write_text("   ", encoding="utf-8")
    provider = FakeProvider([])
    with pytest.raises(PipelineError):
        run_pipeline(d, provider, lambda m: None)
    assert provider.prompts == []  # model nie jest nawet pytany; pusty wynik dałby fałszywe ODPUŚĆ


def test_ignored_files_never_reach_the_model(tender_dir):
    (tender_dir / "notatka.txt").write_text("do wpisania bo to jest serwer", encoding="utf-8")
    provider = FakeProvider(laptops(12))
    run_pipeline(tender_dir, provider)
    assert "do wpisania" in provider.prompts[0]  # domyślnie czytamy wszystko
    from tender_explorer.pipeline import collect_documents
    import tempfile
    from pathlib import Path
    with tempfile.TemporaryDirectory() as tmp:
        c = collect_documents(tender_dir, Path(tmp), ignore=lambda f: f.rel.startswith("notatka"))
    assert [d.name for d in c.docs] == ["opz.txt"]
    assert [f["name"] for f in c.files] == ["opz.txt"]


def make_client(tmp_path, provider):
    app = create_app(tmp_path / "data", provider_factory=lambda: provider)
    return TestClient(app, base_url="http://localhost:8000")


def wait_final(client, tender_id, timeout=10):
    end = time.time() + timeout
    while time.time() < end:
        t = client.get(f"/api/tenders/{tender_id}").json()
        if t["status"] in FINAL_STATUSES:
            return t
        time.sleep(0.05)
    raise AssertionError("przetwarzanie nie skończyło się w czasie")


def test_upload_process_and_decision_flow(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    r = client.post("/api/tenders", files=[("files", ("opz.txt", "Dostawa 12 laptopów".encode(), "text/plain"))])
    assert r.status_code == 201
    tid = r.json()["id"]
    t = wait_final(client, tid)
    assert t["status"] == "gotowe" and t["verdict"] == WPISAC
    assert t["result"]["items"][0]["quantity"] == 12

    assert client.get("/api/tenders").json()[0]["verdict"] == WPISAC
    assert "result" not in client.get("/api/tenders").json()[0]

    r = client.put(f"/api/tenders/{tid}/decision", json={"decision": ODPUSCIC, "reason": "np. za mało"})
    assert r.status_code == 200 and r.json()["human_decision"] == ODPUSCIC
    stats = client.get("/api/stats").json()
    assert stats["decided"] == 1 and stats["false_enter"] == 1 and stats["false_skip"] == 0

    client.put(f"/api/tenders/{tid}/decision", json={"decision": None})
    assert client.get("/api/stats").json()["decided"] == 0


def test_false_skip_is_counted(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(3)))  # system: ODPUŚCIĆ
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"3 laptopy", "text/plain"))]).json()["id"]
    assert wait_final(client, tid)["verdict"] == ODPUSCIC
    client.put(f"/api/tenders/{tid}/decision", json={"decision": WPISAC})
    assert client.get("/api/stats").json()["false_skip"] == 1


def test_errors_are_stored_and_do_not_block_queue(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    bad = client.post("/api/tenders", files=[("files", ("pusty.txt", b"  ", "text/plain"))]).json()["id"]
    good = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    assert wait_final(client, bad)["status"] == "błąd"
    assert wait_final(client, good)["verdict"] == WPISAC


def test_validation_and_security(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    assert client.get("/api/tenders/999").status_code == 404
    assert client.put("/api/tenders/999/decision", json={"decision": WPISAC}).status_code == 404
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"x", "text/plain"))]).json()["id"]
    wait_final(client, tid)
    assert client.put(f"/api/tenders/{tid}/decision", json={"decision": "TAK"}).status_code == 422
    # żądanie zapisu z obcej strony jest odrzucane
    r = client.post("/api/tenders", files=[("files", ("a.txt", b"x", "text/plain"))], headers={"Origin": "http://zla-strona.example"})
    assert r.status_code == 403
    assert client.put(f"/api/tenders/{tid}/decision", json={"decision": WPISAC}, headers={"Origin": "http://localhost:8000"}).status_code == 200


def test_uploaded_filename_cannot_escape_upload_dir(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("../../evil.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    wait_final(client, tid)
    assert not (tmp_path / "evil.txt").exists() and not (tmp_path / "data" / "evil.txt").exists()
    saved = [p.relative_to(tmp_path / "data" / "uploads" / str(tid)).as_posix() for p in (tmp_path / "data" / "uploads" / str(tid)).rglob("*") if p.is_file()]
    assert saved == ["evil.txt"]


def test_same_filename_twice_is_kept_in_separate_subdirs(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    files = [("files", ("a.txt", b"12 laptopow", "text/plain")), ("files", ("a.txt", b"inna tresc", "text/plain"))]
    tid = client.post("/api/tenders", files=files).json()["id"]
    wait_final(client, tid)
    root = tmp_path / "data" / "uploads" / str(tid)
    assert sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file()) == ["001/a.txt", "a.txt"]


def test_model_sees_folder_path_with_part_number(tmp_path):
    import zipfile
    d = tmp_path / "src"
    d.mkdir()
    with zipfile.ZipFile(d / "opz.zip", "w") as z:
        z.writestr("OPZ/Część 2/01 Serwer.txt", "Dostawa 2 serwerów")
    provider = FakeProvider([])
    provider.items = [{"category": "SERWER", "name": "Serwer", "quantity": 2, "part": "2", "spec_summary": "s",
                       "print_formats_mentioned": [], "confidence": "WYSOKA", "bundled_with_other_item": False,
                       "source_file": "", "quote": ""}]
    run_pipeline(d, provider)
    assert "OPZ/Część 2/01 Serwer.txt" in provider.prompts[0]


def test_events_stream_ends_with_status(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    wait_final(client, tid)
    body = client.get(f"/api/tenders/{tid}/events").text
    assert "Analiza zakończona" in body and "event: end" in body


def test_interrupted_jobs_are_marked_on_restart(tmp_path):
    store = Store(tmp_path / "s.sqlite")
    tid = store.create("x")
    Store(tmp_path / "s.sqlite")  # ponowne otwarcie = restart serwera
    assert store.get(tid)["status"] == "przerwane"


def test_rerun_after_error_succeeds_and_keeps_human_decision(tmp_path):
    state = {"fail": True}

    class Flaky(FakeProvider):
        def generate_json(self, system, prompt, schema):
            if state["fail"]:
                raise RuntimeError("HTTP 503")
            return super().generate_json(system, prompt, schema)

    client = make_client(tmp_path, Flaky(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    assert wait_final(client, tid)["status"] == "błąd"
    client.put(f"/api/tenders/{tid}/decision", json={"decision": WPISAC, "reason": "moje zdanie"})

    state["fail"] = False
    assert client.post(f"/api/tenders/{tid}/rerun").status_code == 202
    t = wait_final(client, tid)
    assert t["status"] == "gotowe" and t["verdict"] == WPISAC and t["error"] is None
    assert t["human_decision"] == WPISAC and t["human_reason"] == "moje zdanie"
    assert [e["message"] for e in t["events"]][0] == "Ponowna analiza"  # stary dziennik został wyczyszczony


def test_rerun_and_delete_are_refused_while_processing(tmp_path):
    import threading

    gate = threading.Event()

    class Slow(FakeProvider):
        def generate_json(self, system, prompt, schema):
            gate.wait(5)
            return super().generate_json(system, prompt, schema)

    client = make_client(tmp_path, Slow(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    assert client.post(f"/api/tenders/{tid}/rerun").status_code == 409
    assert client.delete(f"/api/tenders/{tid}").status_code == 409
    assert (tmp_path / "data" / "uploads" / str(tid)).is_dir()
    gate.set()
    wait_final(client, tid)


def test_delete_removes_record_decision_and_files(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    wait_final(client, tid)
    client.put(f"/api/tenders/{tid}/decision", json={"decision": WPISAC})
    assert client.delete(f"/api/tenders/{tid}").status_code == 204
    assert client.get(f"/api/tenders/{tid}").status_code == 404
    assert not (tmp_path / "data" / "uploads" / str(tid)).exists()
    assert client.get("/api/stats").json()["decided"] == 0
    assert client.delete(f"/api/tenders/{tid}").status_code == 404


def test_rerun_unknown_or_without_files(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    assert client.post("/api/tenders/999/rerun").status_code == 404
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    wait_final(client, tid)
    import shutil
    shutil.rmtree(tmp_path / "data" / "uploads" / str(tid))
    assert client.post(f"/api/tenders/{tid}/rerun").status_code == 410


def test_cross_site_delete_and_rerun_are_rejected(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    wait_final(client, tid)
    bad = {"Origin": "http://zla-strona.example"}
    assert client.delete(f"/api/tenders/{tid}", headers=bad).status_code == 403
    assert client.post(f"/api/tenders/{tid}/rerun", headers=bad).status_code == 403
    assert client.get(f"/api/tenders/{tid}").status_code == 200


def test_unknown_host_is_rejected_dns_rebinding(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    r = client.get("/api/tenders", headers={"Host": "zla-domena.example"})
    assert r.status_code == 400
    assert client.get("/api/tenders", headers={"Host": "127.0.0.1:8000"}).status_code == 200


def test_allowed_hosts_can_be_set_from_env(tmp_path, monkeypatch):
    monkeypatch.setenv("TENDER_ALLOWED_HOSTS", "laptop.tail1234.ts.net, localhost")
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    assert client.get("/api/tenders", headers={"Host": "laptop.tail1234.ts.net"}).status_code == 200
    assert client.get("/api/tenders", headers={"Host": "127.0.0.1"}).status_code == 400


def test_processing_error_is_logged_with_traceback(tmp_path, caplog):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    with caplog.at_level("ERROR", logger="tender_explorer"):
        tid = client.post("/api/tenders", files=[("files", ("pusty.txt", b"  ", "text/plain"))]).json()["id"]
        assert wait_final(client, tid)["status"] == "błąd"
    assert any(r.exc_info and "PipelineError" in repr(r.exc_info[0]) for r in caplog.records)


# --- etap E: tryb ślepy, ponów bez cache, komunikaty o ponowieniach ---------------------------------

def blind_client(tmp_path, provider):
    app = create_app(tmp_path / "data", provider_factory=lambda: provider, blind=True)
    return TestClient(app, base_url="http://localhost:8000")


def test_blind_mode_hides_verdict_until_human_decides(tmp_path):
    client = blind_client(tmp_path, FakeProvider(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    t = wait_final(client, tid)
    assert t["status"] == "gotowe" and t["verdict"] is None and t["blind"] is True
    assert t["main_reason"] is None and t["result"]["verdict"] is None and t["result"]["reasons"] == []
    assert t["result"]["items"], "pozycje zostają widoczne: człowiek ma co sprawdzać"
    listed = client.get("/api/tenders").json()[0]
    assert listed["verdict"] is None and listed["main_reason"] is None

    shown = client.put(f"/api/tenders/{tid}/decision", json={"decision": ODPUSCIC, "reason": "np."}).json()
    assert shown["verdict"] == WPISAC and shown["result"]["reasons"] and "blind" not in shown
    assert client.get(f"/api/tenders/{tid}").json()["verdict"] == WPISAC

    client.put(f"/api/tenders/{tid}/decision", json={"decision": None})
    assert client.get(f"/api/tenders/{tid}").json()["verdict"] is None  # cofnięcie decyzji ukrywa werdykt znowu


def test_blind_mode_off_by_default(tmp_path, monkeypatch):
    monkeypatch.delenv("TENDER_BLIND", raising=False)
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    assert wait_final(client, tid)["verdict"] == WPISAC


def test_blind_mode_can_be_enabled_from_env(tmp_path, monkeypatch):
    monkeypatch.setenv("TENDER_BLIND", "1")
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    assert wait_final(client, tid)["verdict"] is None


def test_rerun_fresh_bypasses_the_cache(tmp_path):
    from tender_explorer.llm import CachedProvider
    inner = FakeProvider(laptops(12))
    cached = CachedProvider(inner, tmp_path / "cache")
    client = make_client(tmp_path, cached)
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    wait_final(client, tid)
    assert len(inner.prompts) == 1

    client.post(f"/api/tenders/{tid}/rerun")
    wait_final(client, tid)
    assert len(inner.prompts) == 1  # zwykłe ponowienie trafia w cache

    client.post(f"/api/tenders/{tid}/rerun?fresh=1")
    t = wait_final(client, tid)
    assert len(inner.prompts) == 2  # fresh pyta model ponownie
    assert any("bez cache" in e["message"] for e in t["events"])


def test_provider_retry_messages_reach_the_event_log(tmp_path):
    class Retrying(FakeProvider):
        def set_notifier(self, notify):
            self.notify = notify

        def generate_json(self, system, prompt, schema):
            self.notify("Limit lub błąd API (HTTP 429), ponawiam za 5 s (próba 2/6)")
            return super().generate_json(system, prompt, schema)

    client = make_client(tmp_path, Retrying(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    t = wait_final(client, tid)
    assert t["verdict"] == WPISAC
    assert any("HTTP 429" in e["message"] for e in t["events"])


# --- regresje zgłoszone z ręcznych testów (2026-11-04) -------------------------------------------------

def test_blind_mode_does_not_leak_verdict_through_the_event_log(tmp_path):
    client = blind_client(tmp_path, FakeProvider(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    t = wait_final(client, tid)
    assert t["status"] == "gotowe"
    log = " ".join(e["message"] for e in t["events"])
    assert "Gotowe" in log
    assert not any(v in log for v in ("WPISAĆ", "ODPUŚCIĆ", "SPRAWDŹ")), log
    stream = client.get(f"/api/tenders/{tid}/events").text  # SSE ma to samo źródło
    assert not any(v in stream for v in ("WPISAĆ", "ODPUŚCIĆ", "SPRAWDŹ"))


def test_event_log_shows_verdict_when_not_blind(tmp_path):
    client = make_client(tmp_path, FakeProvider(laptops(12)))
    tid = client.post("/api/tenders", files=[("files", ("a.txt", b"12 laptopow", "text/plain"))]).json()["id"]
    assert any("Gotowe: WPISAĆ" in e["message"] for e in wait_final(client, tid)["events"])


def test_mode_endpoint_reports_blind_flag(tmp_path):
    assert blind_client(tmp_path / "a", FakeProvider([])).get("/api/mode").json() == {"blind": True}
    assert make_client(tmp_path / "b", FakeProvider([])).get("/api/mode").json() == {"blind": False}


def test_pipeline_error_names_the_unreadable_file_and_the_reason(tmp_path, monkeypatch):
    from tender_explorer import extract as extract_mod
    monkeypatch.setattr(extract_mod, "_find_antiword", lambda: None)
    d = tmp_path / "t"
    d.mkdir()
    (d / "Załącznik Nr 2 do SIWZ.doc").write_bytes(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 64)
    with pytest.raises(PipelineError) as e:
        run_pipeline(d, FakeProvider([]))
    msg = str(e.value)
    assert "Nie przeczytano" in msg and "Załącznik Nr 2 do SIWZ.doc" in msg and "antiword" in msg


# --- eksport decyzji z aplikacji do próbek (przycisk „Wyeksportuj”) ----------------------------------------

def export_client(tmp_path, provider, blind=False):
    app = create_app(tmp_path / "data", provider_factory=lambda: provider, blind=blind, samples_dir=tmp_path / "samples")
    return TestClient(app, base_url="http://localhost:8000")


def upload_and_wait(client, name, content=b"12 laptopow"):
    tid = client.post("/api/tenders", files=[("files", (name, content, "text/plain"))]).json()["id"]
    wait_final(client, tid)
    return tid


NOTE = "Część 1: 10 × laptop Dell.\nCzęść 2: serwer backup (1 szt.).\nPowód: serwer kwalifikuje."


def test_export_flow_copies_files_and_multiline_note_then_marks_exported(tmp_path):
    client = export_client(tmp_path, FakeProvider(laptops(12)))
    tid = upload_and_wait(client, "opz.txt")
    assert client.get("/api/export").json()["items"] == []  # bez decyzji nic do eksportu

    assert client.put(f"/api/tenders/{tid}/decision", json={"decision": WPISAC, "reason": NOTE}).status_code == 200
    plan = client.get("/api/export").json()
    assert [(i["id"], i["label"], i["number"], i["differs"], i["has_note"]) for i in plan["items"]] == [(tid, "wpisane", 1, False, True)]
    assert not (tmp_path / "samples").exists()  # podgląd niczego nie tworzy

    r = client.post("/api/export")
    assert r.status_code == 200 and r.json()["exported"][0]["path"] == "wpisane/1"
    sample = tmp_path / "samples" / "wpisane" / "1"
    assert (sample / "opz.txt").read_text(encoding="utf-8") == "12 laptopow"
    note = (sample / "notatka.txt").read_text(encoding="utf-8")
    assert NOTE in note and "Werdykt systemu: WPISAĆ" in note

    assert client.get(f"/api/tenders/{tid}").json()["exported_at"]
    assert client.get("/api/export").json()["items"] == []
    assert client.post("/api/export").json()["exported"] == []  # drugi eksport niczego nie duplikuje
    assert [p.name for p in (tmp_path / "samples" / "wpisane").iterdir()] == ["1"]


def test_export_uses_human_decision_for_label_and_flags_difference(tmp_path):
    client = export_client(tmp_path, FakeProvider(laptops(3)))  # system: ODPUŚCIĆ
    a = upload_and_wait(client, "a.txt")
    b = upload_and_wait(client, "b.txt")
    client.put(f"/api/tenders/{a}/decision", json={"decision": WPISAC, "reason": "serwer w części 2"})
    client.put(f"/api/tenders/{b}/decision", json={"decision": "SPRAWDŹ", "reason": None})
    items = {i["id"]: i for i in client.get("/api/export").json()["items"]}
    assert (items[a]["label"], items[a]["differs"]) == ("wpisane", True)
    assert (items[b]["label"], items[b]["has_note"]) == ("niepewne", False)
    done = client.post("/api/export").json()["exported"]
    assert sorted(d["path"] for d in done) == ["niepewne/1", "wpisane/1"]


def test_failed_analysis_can_still_be_decided_and_exported(tmp_path):
    client = export_client(tmp_path, FakeProvider(laptops(12)))
    tid = upload_and_wait(client, "pusty.txt", b"   ")  # błąd: brak czytelnych dokumentów
    assert client.get(f"/api/tenders/{tid}").json()["status"] == "błąd"
    client.put(f"/api/tenders/{tid}/decision", json={"decision": WPISAC, "reason": "system nie odczytał pliku"})
    assert client.post("/api/export").json()["exported"][0]["path"] == "wpisane/1"
    assert "system nie odczytał pliku" in (tmp_path / "samples" / "wpisane" / "1" / "notatka.txt").read_text(encoding="utf-8")


def test_export_does_not_overwrite_existing_sample(tmp_path):
    client = export_client(tmp_path, FakeProvider(laptops(12)))
    tid = upload_and_wait(client, "opz.txt")
    client.put(f"/api/tenders/{tid}/decision", json={"decision": WPISAC, "reason": "x"})
    (tmp_path / "samples" / "wpisane" / "1").mkdir(parents=True)
    # numeracja idzie od najwyższego istniejącego, więc kolizji nie ma: nowa próbka dostaje numer 2
    assert client.post("/api/export").json()["exported"][0]["path"] == "wpisane/2"


def test_export_works_in_blind_mode_after_decision(tmp_path):
    client = export_client(tmp_path, FakeProvider(laptops(12)), blind=True)
    tid = upload_and_wait(client, "opz.txt")
    client.put(f"/api/tenders/{tid}/decision", json={"decision": "ODPUŚCIĆ", "reason": "nie kwalifikuje się"})
    assert client.post("/api/export").json()["exported"][0]["path"] == "odrzucone/1"
    assert "Werdykt systemu: WPISAĆ" in (tmp_path / "samples" / "odrzucone" / "1" / "notatka.txt").read_text(encoding="utf-8")


def test_overlong_note_is_rejected(tmp_path):
    client = export_client(tmp_path, FakeProvider(laptops(12)))
    tid = upload_and_wait(client, "opz.txt")
    r = client.put(f"/api/tenders/{tid}/decision", json={"decision": WPISAC, "reason": "x" * 20_001})
    assert r.status_code == 422


def test_result_has_engine_version_and_cost(tender_dir, monkeypatch):
    import tender_explorer
    monkeypatch.delenv("TE_BUILD_SHA", raising=False)
    r = run_pipeline(tender_dir, FakeProvider(laptops(12)))
    assert r["engine_version"] == tender_explorer.ENGINE_VERSION
    assert r["usage"]["thinking_tokens"] == 0 and r["usage"]["cost_usd"] is None  # dostawca „fake” bez cennika
    monkeypatch.setenv("TE_BUILD_SHA", "abc1234")
    assert run_pipeline(tender_dir, FakeProvider(laptops(12)))["engine_version"] == f"{tender_explorer.ENGINE_VERSION}+abc1234"


def test_cost_includes_thinking_tokens(tender_dir):
    class Priced(FakeProvider):
        name = "gemini:gemini-3.5-flash-lite"

        def generate_json(self, system, prompt, schema):
            data, _ = super().generate_json(system, prompt, schema)
            return data, Usage(1_000_000, 100_000, thinking_tokens=100_000)

    r = run_pipeline(tender_dir, Priced(laptops(12)))
    assert r["usage"]["thinking_tokens"] == 100_000
    assert r["usage"]["cost_usd"] == pytest.approx(0.30 + 0.2 * 2.50)
