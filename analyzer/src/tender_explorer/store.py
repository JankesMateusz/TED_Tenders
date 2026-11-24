"""Zapis przetargów w SQLite: stan przetwarzania, wynik, dziennik etapów i decyzja człowieka."""
from __future__ import annotations

import json
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from .rules import ODPUSCIC, SPRAWDZ, WPISAC

QUEUED = "w kolejce"
RUNNING = "w toku"
DONE = "gotowe"
FAILED = "błąd"
INTERRUPTED = "przerwane"
FINAL_STATUSES = {DONE, FAILED, INTERRUPTED}
DECISIONS = {WPISAC, SPRAWDZ, ODPUSCIC}

# Schemat wersja 1 (stan sprzed wersjonowania). Nowe kolumny dodają WYŁĄCZNIE migracje poniżej,
# bo CREATE TABLE IF NOT EXISTS nie zmieni istniejącej tabeli, a w bazie są decyzje człowieka.
_BASE_SCHEMA = """
CREATE TABLE IF NOT EXISTS tenders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL,
    events TEXT NOT NULL DEFAULT '[]',
    result TEXT,
    error TEXT,
    verdict TEXT,
    main_reason TEXT,
    human_decision TEXT,
    human_reason TEXT,
    decided_at TEXT
)
"""

# (wersja docelowa, instrukcje SQL). Każda migracja idzie w jednej transakcji, po kopii zapasowej bazy.
MIGRATIONS: list[tuple[int, list[str]]] = [
    (2, [
        "ALTER TABLE tenders ADD COLUMN prompt_version TEXT",  # wersja promptu, która dała wynik
        "ALTER TABLE tenders ADD COLUMN exported_at TEXT",  # kiedy decyzję wyeksportowano do próbek
    ]),
]


SCHEMA_VERSION_CURRENT = max(version for version, _ in MIGRATIONS)


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


class Store:
    """Każda operacja otwiera własne połączenie, więc można jej używać z wielu wątków."""

    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        self._migrate()
        with self._conn() as c:
            # Po awarii lub zamknięciu serwera nic nie przetwarza się dalej.
            c.execute("UPDATE tenders SET status=? WHERE status IN (?, ?)", (INTERRUPTED, QUEUED, RUNNING))

    def _migrate(self) -> None:
        """Doprowadza schemat do aktualnej wersji; przed zmianą istniejącej bazy robi jej kopię."""
        conn = sqlite3.connect(self.path, timeout=10, isolation_level=None)  # transakcjami zarządzamy ręcznie
        try:
            version = conn.execute("PRAGMA user_version").fetchone()[0]
            has_table = conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tenders'").fetchone()
            if not has_table:
                conn.execute(_BASE_SCHEMA)
                version = 1
                conn.execute(f"PRAGMA user_version={version}")
            elif version == 0:
                version = 1  # baza sprzed wersjonowania ma schemat wersji 1
                conn.execute(f"PRAGMA user_version={version}")
            pending = [m for m in MIGRATIONS if m[0] > version]
            if pending and has_table:
                self._backup(conn, version)
            for target, statements in pending:
                conn.execute("BEGIN")
                try:
                    for sql in statements:
                        conn.execute(sql)
                    conn.execute(f"PRAGMA user_version={target}")
                    conn.execute("COMMIT")
                except BaseException:
                    conn.execute("ROLLBACK")
                    raise
        finally:
            conn.close()

    def _backup(self, conn: sqlite3.Connection, version: int) -> Path:
        """Kopia zapasowa obok bazy (API backup SQLite, spójna także przy otwartym połączeniu)."""
        dest = self.path.with_name(f"{self.path.name}.bak-v{version}-{time.strftime('%Y%m%d-%H%M%S')}")
        with sqlite3.connect(dest) as out:
            conn.backup(out)
        out.close()
        return dest

    @contextmanager
    def _conn(self):
        """Połączenie z transakcją (zatwierdzenie lub wycofanie) i zamknięciem na końcu."""
        conn = sqlite3.connect(self.path, timeout=10)
        conn.row_factory = sqlite3.Row
        try:
            with conn:
                yield conn
        finally:
            conn.close()

    def create(self, name: str) -> int:
        with self._conn() as c:
            cur = c.execute("INSERT INTO tenders (name, created_at, status) VALUES (?, ?, ?)", (name, _now(), QUEUED))
            return int(cur.lastrowid)

    def set_status(self, tender_id: int, status: str) -> None:
        with self._conn() as c:
            c.execute("UPDATE tenders SET status=? WHERE id=?", (status, tender_id))

    def add_event(self, tender_id: int, message: str) -> None:
        with self._conn() as c:
            row = c.execute("SELECT events FROM tenders WHERE id=?", (tender_id,)).fetchone()
            events = json.loads(row["events"])
            events.append({"time": _now(), "message": message})
            c.execute("UPDATE tenders SET events=? WHERE id=?", (json.dumps(events, ensure_ascii=False), tender_id))

    def finish(self, tender_id: int, result: dict) -> None:
        main_reason = result["reasons"][0] if result.get("reasons") else None
        with self._conn() as c:
            c.execute(
                "UPDATE tenders SET status=?, result=?, verdict=?, main_reason=?, prompt_version=? WHERE id=?",
                (DONE, json.dumps(result, ensure_ascii=False), result["verdict"], main_reason,
                 result.get("prompt_version"), tender_id),
            )

    def fail(self, tender_id: int, error: str) -> None:
        with self._conn() as c:
            c.execute("UPDATE tenders SET status=?, error=? WHERE id=?", (FAILED, error, tender_id))

    def reset_for_rerun(self, tender_id: int) -> bool:
        """Cofa przetarg do kolejki, zachowując decyzję człowieka. False, gdy jeszcze się przetwarza."""
        with self._conn() as c:
            cur = c.execute(
                "UPDATE tenders SET status=?, events='[]', result=NULL, error=NULL, verdict=NULL, main_reason=NULL, prompt_version=NULL "
                "WHERE id=? AND status IN (?, ?, ?)",
                (QUEUED, tender_id, DONE, FAILED, INTERRUPTED),
            )
            return cur.rowcount > 0

    def delete(self, tender_id: int) -> bool:
        """Usuwa przetarg z bazą decyzji. False, gdy jeszcze się przetwarza (albo go nie ma)."""
        with self._conn() as c:
            cur = c.execute("DELETE FROM tenders WHERE id=? AND status IN (?, ?, ?)", (tender_id, DONE, FAILED, INTERRUPTED))
            return cur.rowcount > 0

    def set_decision(self, tender_id: int, decision: str | None, reason: str | None) -> bool:
        """Zapisuje decyzję człowieka (None ją cofa). Zwraca False, gdy przetargu nie ma."""
        if decision is not None and decision not in DECISIONS:
            raise ValueError(f"Nieznana decyzja: {decision}")
        with self._conn() as c:
            cur = c.execute(
                "UPDATE tenders SET human_decision=?, human_reason=?, decided_at=? WHERE id=?",
                (decision, reason or None, _now() if decision else None, tender_id),
            )
            return cur.rowcount > 0

    def exportable(self) -> list[dict]:
        """Przetargi z decyzją człowieka, jeszcze niewyeksportowane do próbek (pełne rekordy)."""
        with self._conn() as c:
            # Tylko przetargi po przetwarzaniu: w trakcie analizy pliki i wynik jeszcze się zmieniają.
            rows = c.execute(
                "SELECT * FROM tenders WHERE human_decision IS NOT NULL AND exported_at IS NULL "
                "AND status IN (?, ?, ?) ORDER BY id",
                (DONE, FAILED, INTERRUPTED),
            ).fetchall()
        return [_row_to_dict(r, full=True) for r in rows]

    def mark_exported(self, tender_id: int) -> None:
        with self._conn() as c:
            c.execute("UPDATE tenders SET exported_at=? WHERE id=?", (_now(), tender_id))

    def get(self, tender_id: int) -> dict | None:
        with self._conn() as c:
            row = c.execute("SELECT * FROM tenders WHERE id=?", (tender_id,)).fetchone()
        return _row_to_dict(row, full=True) if row else None

    def list(self) -> list[dict]:
        with self._conn() as c:
            rows = c.execute("SELECT * FROM tenders ORDER BY id DESC").fetchall()
        return [_row_to_dict(r, full=False) for r in rows]

    def stats(self) -> dict:
        """Porównanie werdyktów systemu z decyzjami człowieka (tylko przetargi ocenione przez człowieka)."""
        with self._conn() as c:
            rows = c.execute(
                "SELECT verdict, human_decision FROM tenders WHERE human_decision IS NOT NULL AND verdict IS NOT NULL"
            ).fetchall()
            total = c.execute("SELECT COUNT(*) FROM tenders").fetchone()[0]
        agree = sum(1 for r in rows if r["verdict"] == r["human_decision"])
        # Najgorszy błąd: system odpuścił coś, co człowiek chciał wpisać lub zobaczyć.
        false_skip = sum(1 for r in rows if r["verdict"] == ODPUSCIC and r["human_decision"] in (WPISAC, SPRAWDZ))
        false_enter = sum(1 for r in rows if r["verdict"] == WPISAC and r["human_decision"] == ODPUSCIC)
        check = sum(1 for r in rows if r["verdict"] == SPRAWDZ)
        return {
            "tenders_total": total,
            "decided": len(rows),
            "agree": agree,
            "false_skip": false_skip,
            "false_enter": false_enter,
            "system_check": check,
        }


def _row_to_dict(row: sqlite3.Row, full: bool) -> dict:
    d = {k: row[k] for k in row.keys()}
    if full:
        d["events"] = json.loads(d["events"])
        d["result"] = json.loads(d["result"]) if d["result"] else None
    else:  # lista nie niesie ciężkiego wyniku ani dziennika
        d.pop("events")
        d.pop("result")
    return d
