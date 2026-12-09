"""Triaż plików: przypisanie ról (SWZ, OPZ, formularze…) bez użycia modelu."""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass

# Role istotne dla analizy
SWZ, OPZ, CENOWY, OFERTOWY, PARAMETRY = "SWZ", "OPZ", "FORMULARZ_CENOWY", "FORMULARZ_OFERTOWY", "PARAMETRY"
UMOWA, ZAPYTANIE, OGLOSZENIE = "UMOWA", "ZAPYTANIE_OFERTOWE", "OGLOSZENIE"
# Role pomijane
POMIJANY, STOPKA, OBRAZ, NIEZNANY = "POMIJANY", "STOPKA", "OBRAZ", "NIEZNANY"
# Dokumentacja budowlana: niski priorytet, przeszukiwana tylko słowami kluczowymi
BUDOWLANY = "BUDOWLANY"

RELEVANT = {SWZ, OPZ, CENOWY, OFERTOWY, PARAMETRY, UMOWA, ZAPYTANIE, OGLOSZENIE}

# Kolejność ma znaczenie: pierwsze trafienie wygrywa. Najpierw wzorce jednoznacznie
# budowlane (STWiORB zawiera „specyfikacja techniczna”), potem role istotne (OPZ, formularze,
# zapytanie), dopiero potem pomijane: nazwa „Formularz ofertowy wraz z oświadczeniami”
# lub „OPZ – serwis środowiska druku” nigdy nie może zostać pominięta. Wszystkie wzorce
# mają granice słów, bo „środowiska” zawiera „rodo”, a „przyjedzie” – „jedz”.
RULES: list[tuple[str, re.Pattern]] = [
    (BUDOWLANY, re.compile(r"\bstwior\w*|\bprzedmiar\w*|\bprojekt budowlany|\bprojekt wykonawczy")),
    (OPZ, re.compile(r"\bopz\b|\bopis przedmiotu|\bszczegolowy opis|\bspecyfikacja techniczna")),
    (PARAMETRY, re.compile(r"\bparametr\w*|\bformularz techniczny|\bspecyfikacja sprzetu")),
    (CENOWY, re.compile(r"\bformularz cenow\w*|\basortymentowo|\boferta cenowa|\bkosztorys ofertowy|\bformularz rzeczowo")),
    (OFERTOWY, re.compile(r"\bformularz ofert\w*|\bwzor (formularza )?oferty")),
    (ZAPYTANIE, re.compile(r"\bzapytanie ofertowe|\bzapytanie o (informacj|cen)\w*|\bzapytanie cenowe")),
    (POMIJANY, re.compile(
        r"\boswiadcz\w*|\bjedz\b|\bespd\b|\brodo\b|\bwykaz\w* (osob|dostaw|uslug|robot|elementow)\b|"
        r"\bpelnomocnictw\w*|\bzobowiazanie podmiotu|\bgrup\w* kapitalow\w*|\bwarunk\w* udzialu|"
        r"\buzasadnienie braku podzialu|\bprotokol\w*|\bklauzula informacyjna|\breferencj\w*")),
    # Słabsze sygnały budowlane: po OPZ, żeby „OPZ – konserwator sieci” nie był pomijany.
    (BUDOWLANY, re.compile(r"\bbioz\b|\bkonserwator\w*|\brzut\b")),
    (OFERTOWY, re.compile(r"\boferta\b")),
    (UMOWA, re.compile(r"\bumow\w*")),
    (OGLOSZENIE, re.compile(r"\bogloszenie|\bogl zamow")),
    (SWZ, re.compile(r"\bs?i?wz\b|\bspecyfikacja warunkow")),
]

# Stopki serwisów z ogłoszeniami to małe pliki .txt; „Uwaga – zmiana ilości laptopów.pdf” nią nie jest.
_STOPKA_NAME = re.compile(r"^uwaga\b")


# Formularze, które nie zawierają zamawianego sprzętu (oświadczenia, RODO, ESPD/JEDZ, grupa kapitałowa).
# Węższe niż POMIJANY: „wykaz elementów ICT” czy „wykaz dostaw” mogą wymieniać sprzęt, więc tu ich nie ma.
# Nazwy z rozsypanymi polskimi znakami (kodowanie archiwum) łapie „do grupy kapit…”.
_BOILERPLATE_NAME = re.compile(
    r"\boswiadcz\w*|\bjedz\b|\bespd\b|\bjednolit\w* europejsk\w* dok\w*|\brodo\b|\bklauzul\w* informacyjn\w*|"
    r"\bwykaz\w* uslug\w*|"  # formularz doświadczenia wykonawcy; „wykaz dostaw” zostaje poza wzorcem
    r"\bpelnomocnictw\w*|\bzobowiazanie podmiotu|\bgrup\w* kapital\w*|\bdo grupy kapit\w*"
)


def is_boilerplate_name(filename: str) -> bool:
    """Plik, którego nazwa wskazuje czysty formularz (oświadczenie, RODO, ESPD); jego treść nie wpływa na pokrycie.

    Nazwa z rolą istotną (OPZ, formularz ofertowy/cenowy…) nigdy nie jest formularzem:
    „Formularz ofertowy wraz z oświadczeniami” musi zostać przeczytany.
    """
    base = normalize(filename.rsplit("/", 1)[-1].rsplit(".", 1)[0])
    role = classify_text(base)
    return role in (None, POMIJANY) and bool(_BOILERPLATE_NAME.search(base))


def normalize(s: str) -> str:
    s = s.replace("ł", "l").replace("Ł", "L")
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def classify_text(text: str) -> str | None:
    n = normalize(text)
    for role, pat in RULES:
        if pat.search(n):
            return role
    return None


@dataclass
class Triage:
    role: str
    source: str  # "nazwa" | "treść" | "mapa SWZ" | "brak"


def classify_file(filename: str, content_head: str = "", skipped_image: bool = False) -> Triage:
    if skipped_image:
        return Triage(OBRAZ, "nazwa")
    name = filename.rsplit("/", 1)[-1]
    base = name.rsplit(".", 1)[0]
    if name.lower().endswith(".txt") and _STOPKA_NAME.search(normalize(base)):
        return Triage(STOPKA, "nazwa")
    role = classify_text(base)
    if role:
        return Triage(role, "nazwa")
    # Nazwa nic nie mówi (np. "Załącznik 3.docx") – patrzymy na początek treści.
    # Z treści nigdy nie wnioskujemy o POMINIĘCIU pliku: nagłówek dokumentu często
    # wspomina o oświadczeniach itp., a pomylone pominięcie kosztuje najwięcej.
    role = classify_text(content_head[:600])
    if role in RELEVANT or role == BUDOWLANY:
        return Triage(role, "treść")
    return Triage(NIEZNANY, "brak")


ATTACH_LINE = re.compile(r"zalacznik\w*\s*(?:nr|numer|no)?\.?\s*(\d+)\s*([a-z])?\b\s*[-:–—]?\s*(.{3,160})")


def attachment_map(swz_text: str) -> dict[str, str]:
    """Wyciąga z tekstu SWZ wpisy 'Załącznik nr N – <rola>' → {numer: rola}."""
    found: dict[str, str] = {}
    for line in swz_text.splitlines():
        n = normalize(line)
        m = ATTACH_LINE.search(n)
        if not m:
            continue
        num = m.group(1) + (m.group(2) or "")
        role = classify_text(m.group(3))
        if role and role not in (SWZ, OGLOSZENIE):
            found.setdefault(num, role)
    return found


NUM_IN_NAME = re.compile(r"(?:zalacznik|zal)\w*\s*(?:nr\s*)?(\d+)\s*([a-z])?(?=\s|$)")


def attachment_number(filename: str) -> str | None:
    n = normalize(filename.rsplit("/", 1)[-1].rsplit(".", 1)[0])
    n = re.sub(r"^\d+ (?=zal)", "", n)  # prefiks porządkowy np. "05 zal nr 4"
    m = NUM_IN_NAME.search(n)
    return (m.group(1) + (m.group(2) or "")) if m else None
