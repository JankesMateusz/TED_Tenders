"""Migracje schematu bazy: dane nie mogą zginąć, a przed zmianą istniejącej bazy powstaje kopia."""
import sqlite3

import pytest

from tender_explorer import store as store_mod
from tender_explorer.store import SCHEMA_VERSION_CURRENT, Store

OLD_SCHEMA = """
CREATE TABLE tenders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL,
    events TEXT NOT NULL DEFAULT '[]', result TEXT, error TEXT, verdict TEXT, main_reason TEXT,
    human_decision TEXT, human_reason TEXT, decided_at TEXT
)
"""


def make_old_db(path):
    conn = sqlite3.connect(path)
    conn.execute(OLD_SCHEMA)
    conn.execute(
        "INSERT INTO tenders (name, created_at, status, verdict, human_decision, human_reason, decided_at) "
        "VALUES ('stary przetarg', '2026-11-01T10:00:00', 'gotowe', 'WPISAĆ', 'ODPUŚCIĆ', 'za mało', '2026-11-01T11:00:00')"
    )
    conn.commit()
    conn.close()


def columns(path):
    with sqlite3.connect(path) as c:
        return {r[1] for r in c.execute("PRAGMA table_info(tenders)")}


def version(path):
    with sqlite3.connect(path) as c:
        return c.execute("PRAGMA user_version").fetchone()[0]


def backups(path):
    return sorted(p for p in path.parent.iterdir() if ".bak-" in p.name)


def test_fresh_database_gets_current_schema_without_backup(tmp_path):
    path = tmp_path / "t.sqlite"
    Store(path)
    assert {"prompt_version", "exported_at"} <= columns(path)
    assert version(path) == SCHEMA_VERSION_CURRENT
    assert backups(path) == []


def test_old_database_is_migrated_keeping_decisions_and_backed_up_first(tmp_path):
    path = tmp_path / "t.sqlite"
    make_old_db(path)
    s = Store(path)
    row = s.get(1)
    assert (row["name"], row["human_decision"], row["human_reason"]) == ("stary przetarg", "ODPUŚCIĆ", "za mało")
    assert row["prompt_version"] is None and row["exported_at"] is None
    assert version(path) == SCHEMA_VERSION_CURRENT
    (bak,) = backups(path)
    assert "bak-v1" in bak.name
    assert "prompt_version" not in columns(bak)  # kopia to stan sprzed migracji
    with sqlite3.connect(bak) as c:
        assert c.execute("SELECT human_decision FROM tenders").fetchone()[0] == "ODPUŚCIĆ"


def test_reopening_does_not_migrate_or_back_up_again(tmp_path):
    path = tmp_path / "t.sqlite"
    make_old_db(path)
    Store(path)
    Store(path)
    assert len(backups(path)) == 1


def test_failed_migration_rolls_back_and_keeps_data(tmp_path, monkeypatch):
    path = tmp_path / "t.sqlite"
    make_old_db(path)
    bad = [(2, ["ALTER TABLE tenders ADD COLUMN ok_kolumna TEXT", "ALTER TABLE brak_tabeli ADD COLUMN x TEXT"])]
    monkeypatch.setattr(store_mod, "MIGRATIONS", bad)
    with pytest.raises(sqlite3.OperationalError):
        Store(path)
    assert "ok_kolumna" not in columns(path)  # pierwsza instrukcja też wycofana
    assert version(path) == 1
    with sqlite3.connect(path) as c:
        assert c.execute("SELECT human_decision FROM tenders").fetchone()[0] == "ODPUŚCIĆ"
    assert len(backups(path)) == 1


def test_finish_records_prompt_version_and_rerun_clears_it(tmp_path):
    s = Store(tmp_path / "t.sqlite")
    tid = s.create("p")
    s.finish(tid, {"verdict": "SPRAWDŹ", "reasons": ["x"], "prompt_version": "abc12345"})
    assert s.get(tid)["prompt_version"] == "abc12345"
    assert s.reset_for_rerun(tid)
    assert s.get(tid)["prompt_version"] is None


def test_exportable_lists_only_decided_and_not_yet_exported(tmp_path):
    s = Store(tmp_path / "t.sqlite")
    a, b, c = s.create("a"), s.create("b"), s.create("c")
    for t in (a, b, c):
        s.finish(t, {"verdict": "WPISAĆ", "reasons": []})
    s.set_decision(a, "WPISAĆ", None)
    s.set_decision(b, "ODPUŚCIĆ", "powód")
    assert [t["id"] for t in s.exportable()] == [a, b]
    s.mark_exported(a)
    assert [t["id"] for t in s.exportable()] == [b]


def test_exportable_skips_tenders_still_being_processed(tmp_path):
    s = Store(tmp_path / "t.sqlite")
    queued, running, done = s.create("w kolejce"), s.create("w toku"), s.create("gotowy")
    s.set_status(running, store_mod.RUNNING)
    s.finish(done, {"verdict": "WPISAĆ", "reasons": []})
    for t in (queued, running, done):
        s.set_decision(t, "WPISAĆ", None)
    assert [t["id"] for t in s.exportable()] == [done]
