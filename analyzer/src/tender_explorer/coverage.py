"""Pokrycie dokumentacji: co system faktycznie przeczytał, a czego nie.

Zasada: brak dowodu to nie dowód braku. `ODPUŚCIĆ` wolno wydać tylko wtedy, gdy model widział
całą dokumentację; każda luka (nieczytany plik, obcięty prompt, uszkodzona paczka, słowo
kluczowe w tekście, którego model nie dostał) zamienia je na `SPRAWDŹ` (patrz `rules.decide`).
Moduł jest czysty: bez sieci i bez zależności od modelu.
"""
from __future__ import annotations

import re
from dataclasses import asdict, dataclass, field

from .triage import CENOWY, NIEZNANY, OPZ, PARAMETRY, SWZ, ZAPYTANIE, normalize

# Siatka bezpieczeństwa niezależna od modelu. Wzorce stosujemy do tekstu znormalizowanego
# (małe litery, bez polskich znaków i interpunkcji). Fałszywy alarm kosztuje jedno SPRAWDŹ,
# pominięcie przetargu kosztuje więcej, więc lista jest szeroka.
KEYWORDS: dict[str, re.Pattern] = {
    label: re.compile(pattern)
    for label, pattern in {
        "laptop": r"\blaptop\w*",
        "notebook": r"\bnotebook\w*",
        # Samo „komputer” trafiało w boilerplate (warunki udziału, grupa kapitalowa), więc tylko frazy jednoznaczne.
        "komputer": r"\bkomputer\w* (?:stacjonarn\w*|przenosn\w*|osobist\w*|all in one)|\b(?:zestaw\w*|jednostk\w*) komputer\w*|\ball in one\b",
        "stacja robocza": r"\bstacj\w* (?:robocz\w*|graficzn\w*)",
        "serwer": r"\bserwer\w*",
        "macierz": r"\bmacierz\w*",
        "drukarka": r"\bdrukark\w*",
        "urządzenie wielofunkcyjne": r"\burzadzeni\w* wielofunkcyjn\w*",
        "MFP": r"\bmfp\b",
        "kopiarka": r"\bkopiark\w*",
        "ploter": r"\bploter\w*",
        "skaner": r"\bskaner\w*",
        "drukarka 3D": r"\bdruk\w* 3d\b|\b3d druk\w*",
        "monitor": r"\bmonitor(?:y|ow|em|ach)?\b",
        "tablet": r"\btablet\w*",
        "smartfon": r"\bsmartfon\w*",
        "pakiet biurowy": r"\boffice\b|\bmicrosoft 365\b|\boffice 365\b",
        "środowisko druku": r"\bsrodowisk\w* (?:wy)?druku\b|\bsystem\w* druku\b",
    }.items()
}

# Kategorie ekstrakcji, które „pokrywają” dane słowo kluczowe: jeśli model znalazł już takie pozycje,
# powtórzenie słowa w formularzu (np. tytuł zamówienia w ESPD) nie jest sygnałem o brakującym sprzęcie.
KEYWORD_CATEGORIES: dict[str, frozenset[str]] = {
    "laptop": frozenset({"LAPTOP"}), "notebook": frozenset({"LAPTOP"}),
    "komputer": frozenset({"KOMPUTER_PC", "ALL_IN_ONE", "LAPTOP"}), "stacja robocza": frozenset({"KOMPUTER_PC"}),
    "serwer": frozenset({"SERWER", "SERWER_NAS"}), "macierz": frozenset({"MACIERZ_DYSKOWA", "SERWER_NAS"}),
    "drukarka": frozenset({"DRUKARKA", "MFP", "KOPIARKA", "PLOTER"}),
    "urządzenie wielofunkcyjne": frozenset({"MFP", "DRUKARKA", "KOPIARKA"}), "MFP": frozenset({"MFP", "DRUKARKA", "KOPIARKA"}),
    "kopiarka": frozenset({"KOPIARKA", "MFP"}), "ploter": frozenset({"PLOTER"}),
    "skaner": frozenset({"SKANER", "SKANER_WIELKOFORMATOWY"}), "monitor": frozenset({"MONITOR"}),
    "tablet": frozenset({"TABLET"}), "smartfon": frozenset({"SMARTFON"}),
    "pakiet biurowy": frozenset({"OPROGRAMOWANIE_BIUROWE"}),
    "środowisko druku": frozenset({"USLUGA_SERWISOWA_DRUKU", "CENTRALNY_SYSTEM_DRUKU"}),
    "drukarka 3D": frozenset({"DRUKARKA_3D"}),
}

SHOWN = 5  # ile pozycji z listy pokazujemy w jednym uzasadnieniu

# Kontrola kompletności (TE-10): role plików, które niosą zamawiane pozycje. NIEZNANY liczy się jako nośnik,
# bo plik bez czytelnej nazwy („Załącznik 3.docx”) bywa właśnie opisem przedmiotu zamówienia.
ITEM_CARRIER_ROLES = frozenset({OPZ, CENOWY, PARAMETRY, ZAPYTANIE, NIEZNANY})
SWZ_MIN_CHARS = 15_000  # SWZ krótsza od tego to zwykle sam szkielet, a nie dokument z opisem przedmiotu


def completeness_gaps(files: list[dict], text_lengths: dict[str, int]) -> list[str]:
    """Powód, dla którego paczka wygląda na niepełną (brak dokumentu z pozycjami); pusta lista = wygląda kompletnie.

    Dokumentacja bywa publikowana partiami: samo ogłoszenie, umowa i oświadczenia nie zawierają sprzętu,
    więc brak pozycji w takiej paczce nie jest dowodem, że przetarg jest nieinteresujący.
    Patrz `files` z `pipeline.collect_documents` (pola `name`, `role`, `status`); `text_lengths`: nazwa → liczba znaków.
    """
    used = [f for f in files if f.get("status") == "użyty"]
    if not used:
        return []
    for f in used:
        if f["role"] in ITEM_CARRIER_ROLES:
            return []
        if f["role"] == SWZ and text_lengths.get(f["name"], 0) >= SWZ_MIN_CHARS:
            return []
    roles = sorted({f["role"] for f in used})
    return [
        "Dokumentacja wygląda na niepełną: brak opisu przedmiotu zamówienia, formularza cenowego, parametrów, "
        f"zapytania ofertowego i obszernej SWZ (przeczytane role: {', '.join(roles)}). "
        "Być może zamawiający nie opublikował jeszcze wszystkich dokumentów."
    ]


@dataclass
class Coverage:
    unreadable: list[str] = field(default_factory=list)  # pliki w ogóle nieczytane (format, błąd, brak tekstu, obraz)
    partial: list[str] = field(default_factory=list)  # pliki czytane niepełnie (np. strona bez tekstu, OCR nieudany)
    skipped_by_name: list[str] = field(default_factory=list)  # pominięte przez triaż; tylko informacja
    archive_problems: list[str] = field(default_factory=list)  # limity, uszkodzone paczki, pominięte wpisy
    truncated: list[str] = field(default_factory=list)  # dokumenty obcięte lub nieprzekazane modelowi (limit promptu)
    keyword_hits: list[str] = field(default_factory=list)  # słowa kluczowe poza tym, co widział model
    missing_inputs: list[str] = field(default_factory=list)  # pliki z manifestu, których nie udało się pobrać (nie istnieją na dysku)
    incomplete: list[str] = field(default_factory=list)  # paczka bez dokumentu z pozycjami (TE-10, patrz completeness_gaps)

    def blocking_reasons(self) -> list[str]:
        """Powody, dla których nie wolno wydać ODPUŚĆ. Puste = pełne pokrycie.

        `skipped_by_name` nie blokuje samo z siebie (oświadczenia i JEDZ pomijamy celowo);
        blokuje dopiero słowo kluczowe znalezione w takim pliku (`keyword_hits`).
        """
        out = []
        for prefix, items in (
            ("Nie przeczytano", self.unreadable),
            ("Przeczytano niepełnie", self.partial),
            ("Problem z paczką", self.archive_problems),
            ("Nie pobrano plików z platformy", self.missing_inputs),
            ("Model nie widział całości (limit rozmiaru)", self.truncated),
        ):
            if items:
                more = f" (+{len(items) - SHOWN} kolejnych)" if len(items) > SHOWN else ""
                out.append(f"{prefix}: {'; '.join(items[:SHOWN])}{more}")
        out.extend(self.incomplete)
        out.extend(self.keyword_hits[:SHOWN])
        if len(self.keyword_hits) > SHOWN:
            out.append(f"…i {len(self.keyword_hits) - SHOWN} kolejnych trafień słów kluczowych poza tym, co widział model.")
        return out

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict | None) -> "Coverage":
        data = data or {}
        return cls(**{k: list(data.get(k) or []) for k in cls.__dataclass_fields__})


QUANTITY_NEAR = 25  # znaków od słowa kluczowego, w których szukamy liczby („20 laptopów”, „laptopy – 20 szt.”)


_DIGIT = re.compile(r"\d")


def _near_number(pattern: re.Pattern, text: str) -> bool:
    return any(
        _DIGIT.search(text[max(0, m.start() - QUANTITY_NEAR):m.end() + QUANTITY_NEAR])
        for m in pattern.finditer(text)
    )


def scan_keywords(
    unseen: list[tuple[str, str, str]], forms: frozenset[str] = frozenset(), known_categories: frozenset[str] = frozenset(),
) -> list[str]:
    """Szuka słów kluczowych w tekście, którego model nie dostał.

    `unseen`: lista (nazwa pliku, powód braku w prompcie, tekst). Zwraca po jednym trafieniu
    na plik, z wypisanymi znalezionymi słowami. Dla `forms` (nazwy czystych formularzy: RODO,
    oświadczenia, ESPD) liczy się tylko słowo z liczbą obok, bo samo „komputer” w klauzuli
    informacyjnej to fałszywy alarm, a słowo, którego kategorię model już znalazł w innych
    plikach (`known_categories`), to zwykle powtórzony tytuł zamówienia.
    """
    hits = []
    for name, why, text in unseen:
        n = normalize(text)
        is_form = name in forms
        found = [
            label for label, pat in KEYWORDS.items()
            if pat.search(n) and (not is_form or (_near_number(pat, n) and not KEYWORD_CATEGORIES.get(label, frozenset()) & known_categories))
        ]
        if found:
            hits.append(f"W pliku {name} ({why}) występuje: {', '.join(found[:4])}.")
    return hits
