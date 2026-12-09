"""Deterministyczne reguły kwalifikacji: progi, format A3/A4, grupowanie specyfikacji, werdykt.

Wejście: wynik ekstrakcji LLM (dict z analyze.SCHEMA). Żadnych wywołań sieciowych.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from .analyze import CATEGORIES
from .coverage import Coverage
from .triage import normalize as _norm  # jedna normalizacja tekstu w projekcie (ł → l, bez diakrytyków)

WPISAC, ODPUSCIC, SPRAWDZ = "WPISAĆ", "ODPUŚCIĆ", "SPRAWDŹ"

# Urządzenia drukujące: kopiarka i MFP bywają nazywane zamiennie, więc traktujemy je jako jedną grupę.
PRINT_DEVICES = {"DRUKARKA", "MFP", "KOPIARKA", "SKANER"}
LARGE_FORMAT_CATEGORIES = {"PLOTER", "SKANER_WIELKOFORMATOWY"}
PRINT_SERVICE_CATEGORY = "USLUGA_SERWISOWA_DRUKU"
PRICE_INQUIRY = "ZAPYTANIE_O_INFORMACJE_CENOWA"
ALWAYS_ONE = {
    "SERWER", "MACIERZ_DYSKOWA", "SERWER_NAS", "CENTRALNY_SYSTEM_DRUKU",
    *LARGE_FORMAT_CATEGORIES,
}
# Elementy kompletnej obsługi serwisowej według wytycznych firmy (pole print_service ze schematu).
SERVICE_ELEMENTS = {
    "inspections": "przeglądy", "maintenance": "konserwacje", "repairs": "naprawy",
    "consumables": "dostawa materiałów eksploatacyjnych",
}
TEN_OR_MORE = {"KOMPUTER_PC", "LAPTOP", "ALL_IN_ONE", "TABLET", "SMARTFON", "MONITOR", "DRUKARKA_3D", "OPROGRAMOWANIE_BIUROWE"}

THRESHOLD_ONE, THRESHOLD_TEN = 1, 10
_FORMAT_RE = re.compile(r"\b(?:sr)?a ?(\d)\b")  # po _norm: małe litery, bez „+” i „/”


# Słowa w NAZWIE pozycji, które przeczą kategorii z progiem 1 szt. (serwer, NAS, macierz, ploter…):
# prompt każe takie rzeczy oznaczać jako INNE, ale model nie zawsze słucha (UPS jako SERWER_NAS).
# Tylko nazwa, nie opis: opis prawdziwego serwera/macierzy wymienia dyski, karty i zasilacze.
_NOT_A_SERVER = re.compile(
    r"\bups\b|\bzasilacz\w* (?:awaryjn|bezprzerwow)\w*|\bakumulator\w*|\bprzelacznik\w*|\bswitch\w*|\brouter\w*|"
    r"\bfirewall\w*|\butm\b|\bagregat\w*|"
    # Tylko na początku nazwy: „NAS … do montażu w szafie rack” to serwer, a nie szafa.
    r"^(?:szaf\w*|listw\w*|dysk\w*|karta|karty|modul\w*|pamiec\w*)\b"
)

# Systemy ERP/CRM (Dynamics 365) nie są pakietem biurowym, choć model bywa je tak oznacza („365” w nazwie).
# Prompt (reguła 9) mówi, że oprogramowanie specjalistyczne to INNE, ale nie wymienia Dynamics wprost, a wynik
# zależy od wersji promptu (odrzucone/12 przeszło z INNE na OPROGRAMOWANIE_BIUROWE). Tylko nazwa pozycji.
_NOT_OFFICE_SUITE = re.compile(r"\bd365\b|\bdynamics\b|\berp\b")

# Urządzenia, które wyglądają na interesujące (ploter, drukarka), ale firmy nie dotyczą. LISTA WYJĄTKÓW:
# dopisuj tu kolejne wzorce (po _norm: małe litery, bez diakrytyków). Sprawdzamy NAZWĘ pozycji w kategoriach
# urządzeń drukujących i wielkoformatowych. Uwaga: „drukarka laserowa” to zwykła drukarka, więc „laser”
# wyklucza tylko w połączeniu z ploterem albo grawerem.
EXCLUDED_DEVICE_PATTERNS: dict[str, str] = {
    r"\bplot\w*\W+(?:\w+\W+){0,3}(?:tnac|tnie|tnacy|tnacym)\w*|\b(?:tnac|tnie)\w*\W+(?:\w+\W+){0,3}plot\w*": "ploter tnący",
    r"\bplot\w*\W+(?:\w+\W+){0,3}graw\w*|\bgraw\w*\W+(?:\w+\W+){0,3}plot\w*|\bgrawer\w*": "ploter/urządzenie grawerujące",
    r"\bplot\w*\W+(?:\w+\W+){0,3}laser\w*|\blaser\w*\W+(?:\w+\W+){0,3}plot\w*": "ploter laserowy",
    r"\bdrukark\w*\W+(?:\w+\W+){0,3}etykiet\w*|\betykieciark\w*|\bdrukark\w*\W+(?:\w+\W+){0,3}kod\w* kresk\w*": "drukarka etykiet",
    # Tylko „skaner kodów” bezpośrednio: „skaner dokumentów z separacją po kodach kreskowych” to zwykły skaner.
    r"\bskaner\w*\W+(?:kod\w*|kresk\w*)|\bczytnik\w*\W+(?:\w+\W+){0,2}kod\w*": "skaner kodów kreskowych",
}
_EXCLUDED_DEVICE_RES = [(re.compile(p), label) for p, label in EXCLUDED_DEVICE_PATTERNS.items()]


def excluded_device(name: str) -> str | None:
    """Powód wykluczenia urządzenia po nazwie (None, gdy nie jest na liście wyjątków)."""
    n = _norm(name)
    for rx, label in _EXCLUDED_DEVICE_RES:
        if rx.search(n):
            return label
    return None


_ROMAN = {"i": 1, "ii": 2, "iii": 3, "iv": 4, "v": 5, "vi": 6, "vii": 7, "viii": 8, "ix": 9, "x": 10}
_PART_RE = re.compile(r"^(?:czesc|cz|zadanie|zad|pakiet|lot)?\s*(?:nr\s*)?([0-9]+[a-z]?|[ivx]+)\b")


def normalize_part(part: object) -> str:
    """Kanoniczny numer części: „Część 1”, „CZĘŚĆ I”, „II”, „Zadanie nr 3” → „1”, „1”, „2”, „3”.

    Tekst, którego nie umiemy rozpoznać, zostaje bez zmian (nie zgadujemy). Brak części → „1”.
    """
    raw = str(part or "").strip()
    if not raw:
        return "1"
    m = _PART_RE.match(_norm(raw))
    if not m:
        return raw
    token = m.group(1)
    return str(_ROMAN[token]) if token in _ROMAN else token


def largest_format(formats: list[str]) -> str:
    """Największy wymieniony format (reguła biznesowa): A0..A3 → 'A3+', inaczej 'A4'.

    Brak informacji o formacie → A4 (domyślnie). 'wielkoformatowy' → A3+.
    """
    for f in formats:
        n = _norm(f)
        if "wielkoformat" in n or "ploter" in n:
            return "A3+"
        # Model nie zawsze zwraca pojedyncze formaty: „A3/A4”, „format A3”, „SRA3”, „A3+”.
        if any(int(d) <= 3 for d in _FORMAT_RE.findall(n)):
            return "A3+"
    return "A4"


def category_group(category: str) -> str:
    return "URZADZENIE_DRUKUJACE" if category in PRINT_DEVICES else category


def threshold_for(category: str, fmt: str) -> int | None:
    """Wymagana liczba sztuk lub None, gdy kategoria nas nie interesuje."""
    if category in ALWAYS_ONE:
        return THRESHOLD_ONE
    if category in PRINT_DEVICES:
        return THRESHOLD_ONE if fmt == "A3+" else THRESHOLD_TEN
    if category in TEN_OR_MORE:
        return THRESHOLD_TEN
    return None


@dataclass
class Line:
    category: str
    group: str
    fmt: str
    quantity: int | None
    part: str
    threshold: int
    spec_key: str
    spec_declared: bool  # spec_key pochodzi z etykiety spec_group nadanej przez model (a nie z porównania opisów)
    confidence: str
    name: str
    quote: str
    suspicious: str | None = None  # powód podejrzenia błędnej kategorii; taka pozycja nie kwalifikuje sama
    excluded: str | None = None  # urządzenie z listy wyjątków (np. ploter tnący); nie liczy się, ale jest wspomniane w uzasadnieniu
    model_only: bool = False  # urządzenie drukujące znane tylko z modelu, bez formatu i parametrów (może być A3)


@dataclass
class Verdict:
    verdict: str
    reasons: list[str] = field(default_factory=list)
    qualifying: list[str] = field(default_factory=list)


_QUANTITY_WORDS = {"szt", "sztuk", "sztuki", "sztuka"}


def _model_only(name: str, spec_summary: str, formats: list) -> bool:
    """Urządzenie drukujące opisane samym modelem (np. „Konica Minolta Bizhub C3300i”), bez formatu i parametrów.

    Bez specyfikacji nie wiemy, czy to A4 czy A3 (domyślne A4 w largest_format to założenie), więc przy ilości
    poniżej progu A4 decyduje człowiek. Model rozpoznajemy po tokenie z cyfrą w nazwie; ogólne „drukarka
    laserowa” bez modelu zostaje przy domyślnym A4. Parametry = słowa w spec_summary spoza nazwy i ilości.
    """
    if formats:
        return False
    name_tokens = re.findall(r"\w+", _norm(name))
    if not any(re.search(r"\d", t) for t in name_tokens):
        return False
    extra = [
        t for t in re.findall(r"\w+", _norm(spec_summary))
        if t not in name_tokens and not t.isdigit() and t not in _QUANTITY_WORDS
    ]
    return not extra


def _quantity(raw: object) -> tuple[int | None, str | None]:
    """(ilość, problem). Nie rzucamy wyjątków: nieczytelna ilość to ilość nieznana (→ SPRAWDŹ)."""
    if raw is None:
        return None, None
    if isinstance(raw, bool):
        return None, "ilość ma typ logiczny"
    if isinstance(raw, int):
        return (raw, None) if raw >= 0 else (None, f"ujemna ilość ({raw})")
    if isinstance(raw, float) and raw.is_integer() and raw >= 0:
        return int(raw), None
    if isinstance(raw, str) and raw.strip().isdigit():
        return int(raw.strip()), None
    return None, f"nieczytelna ilość ({raw!r})"


def _lines(extraction: dict) -> tuple[list[Line], list[str]]:
    """Pozycje do oceny i problemy z odpowiedzią modelu (każdy problem to minimum SPRAWDŹ).

    Odpowiedź niezgodna ze schematem nie może dać ODPUŚĆ ani wyjątku: nieznana kategoria
    albo pozycja bez kategorii zostałaby inaczej po cichu pominięta.
    """
    out: list[Line] = []
    problems: list[str] = []
    items = extraction.get("items")
    if not isinstance(items, list):
        return out, ["Odpowiedź modelu nie zawiera listy pozycji."]
    for n, it in enumerate(items, 1):
        if not isinstance(it, dict):
            problems.append(f"Pozycja {n} w odpowiedzi modelu ma niepoprawny format.")
            continue
        if it.get("bundled_with_other_item"):
            continue  # dodatek do innego urządzenia – nie liczy się osobno
        if it.get("option_right"):
            continue  # prawo opcji: Zamawiający może nie skorzystać, więc nie liczymy (notatka: option_notes)
        cat = it.get("category")
        label = str(it.get("name") or f"pozycja {n}")
        if cat not in CATEGORIES:
            problems.append(f"Nieznana kategoria {cat!r} w odpowiedzi modelu: {label}.")
            continue
        if cat == PRINT_SERVICE_CATEGORY:
            continue  # serwis oceniamy osobno, po zakresie usługi (_print_service)
        if cat == "OPROGRAMOWANIE_BIUROWE" and _NOT_OFFICE_SUITE.search(_norm(label)):
            continue  # system ERP/CRM, a nie pakiet biurowy: kategoria INNE, nie liczy się do progu
        fmt = largest_format(it.get("print_formats_mentioned") or []) if cat in PRINT_DEVICES else ""
        thr = threshold_for(cat, fmt)
        if thr is None:
            continue
        qty, qty_problem = _quantity(it.get("quantity"))
        if qty_problem:
            problems.append(f"{label}: {qty_problem}.")
        conflict = str(it.get("quantity_conflict") or "").strip()
        if conflict:
            # Błąd w dokumentacji (np. inna liczba w OPZ i w formularzu cenowym): decyduje człowiek.
            problems.append(f"Sprzeczne ilości w dokumentacji: {label} ({cat}, część {normalize_part(it.get('part'))}): {conflict}.")
        name = str(it.get("name") or "")
        suspicious = None
        excluded = excluded_device(name) if cat in PRINT_DEVICES | LARGE_FORMAT_CATEGORIES else None
        if cat in ALWAYS_ONE and _NOT_A_SERVER.search(_norm(name)):
            suspicious = f"Podejrzana kategoria: „{name}” oznaczono jako {cat}, a nazwa wskazuje na sprzęt pomocniczy."
        if excluded and excluded.startswith("ploter") and re.search(r"\bdruk\w*", _norm(name)):
            # Ploter tnąco-drukujący: może drukować wielkoformatowo, więc decyduje człowiek (SPRAWDŹ, nie ODPUŚĆ).
            excluded = None
            suspicious = f"Ploter łączący cięcie/grawerowanie z drukiem – do sprawdzenia: {name}."
        spec_group = _norm(str(it.get("spec_group") or ""))
        spec_key = f"grupa:{spec_group}" if spec_group else _norm(it.get("spec_summary") or it.get("name") or "")
        out.append(Line(
            category=cat, group=category_group(cat), fmt=fmt, quantity=qty,
            part=normalize_part(it.get("part")), threshold=thr,
            spec_key=spec_key, spec_declared=bool(spec_group),
            confidence=it.get("confidence", "NISKA"), name=name, quote=str(it.get("quote") or ""),
            suspicious=suspicious, excluded=excluded,
            model_only=cat in PRINT_DEVICES and _model_only(
                name, str(it.get("spec_summary") or ""), it.get("print_formats_mentioned") or []),
        ))
    return out, problems


def _print_service(extraction: dict) -> tuple[str | None, str | None]:
    """Serwis urządzeń drukujących: (kwalifikuje, wątpliwość). Obie None, gdy usługi nie ma.

    Usługa przeważa nad progami sprzętu (nawet 1 urządzenie A4 z kompletnym serwisem wystarcza).
    Kompletna = przeglądy + konserwacje + naprawy + materiały eksploatacyjne. Niepełny lub
    ogólnikowy zakres („kompleksowa obsługa" bez wyliczenia) to minimum SPRAWDŹ.
    """
    ps = extraction.get("print_service") or {}
    items = extraction.get("items")
    item_present = isinstance(items, list) and any(
        isinstance(it, dict) and it.get("category") == PRINT_SERVICE_CATEGORY for it in items
    )
    if not (ps.get("present") or item_present):
        return None, None
    missing = [label for key, label in SERVICE_ELEMENTS.items() if not ps.get(key)]
    if not missing and extraction.get("procedure_type") == PRICE_INQUIRY:
        # Wycena, a nie zamówienie: zakres bywa tylko szacunkowy (np. naprawy na żądanie), więc decyduje człowiek.
        return None, "Serwis urządzeń drukujących w zapytaniu o informację cenową – zakres do oceny przez człowieka."
    if not missing:
        return "Serwis urządzeń drukujących: kompletny (przeglądy, konserwacje, naprawy, materiały eksploatacyjne)", None
    note = "opisany jako kompletny, ale nie wymienia" if ps.get("described_as_complete") else "niepełny zakres, brak"
    return None, f"Serwis urządzeń drukujących {note}: {', '.join(missing)}."


def option_notes(extraction: dict) -> list[str]:
    """Pozycje w prawie opcji z naszych kategorii: nie liczą się do progu, ale pokazujemy je w uzasadnieniu."""
    items = extraction.get("items")
    if not isinstance(items, list):
        return []
    return [
        f"W prawie opcji (nie liczone do progu): {it.get('name') or it.get('category')} ({it['category']}, ilość {it.get('quantity')}, część {normalize_part(it.get('part'))})."
        for it in items
        if isinstance(it, dict) and it.get("option_right") and not it.get("bundled_with_other_item")
        and threshold_for(it.get("category"), "A4") is not None  # format zmienia tylko próg, nie przynależność
    ]


def decide(extraction: dict, coverage: Coverage | None = None) -> Verdict:
    """Zasada nadrzędna: pominięcie przetargu jest gorsze niż nadmiarowe SPRAWDŹ.

    ODPUŚCIĆ tylko przy pełnym pokryciu dokumentacji: model mógł nie zobaczyć pozycji,
    których nie przeczytał. Brak pokrycia nigdy nie zmienia WPISAĆ ani SPRAWDŹ.
    """
    v = _decide_from_items(extraction)
    gaps = coverage.blocking_reasons() if coverage else []
    if v.verdict == ODPUSCIC and gaps:
        v = Verdict(SPRAWDZ, ["Brak pozycji z interesujących kategorii, ale dokumentacja nie została przeczytana w całości:", *gaps])
    v.reasons += option_notes(extraction)
    return v


def _decide_from_items(extraction: dict) -> Verdict:
    all_lines, problems = _lines(extraction)
    service_ok, service_doubt = _print_service(extraction)
    v = Verdict(ODPUSCIC)
    # Pozycje o podejrzanej kategorii nie kwalifikują same i nie wchodzą do sum; nie są też
    # odrzucane po cichu: każda to wątpliwość, więc kierunek błędu pozostaje bezpieczny.
    excluded = [ln for ln in all_lines if ln.excluded]
    lines = [ln for ln in all_lines if not ln.suspicious and not ln.excluded]
    uncertain: list[str] = [*problems, *(ln.suspicious for ln in all_lines if ln.suspicious and not ln.excluded)]
    if service_doubt:
        uncertain.append(service_doubt)
        if not service_ok:
            # Wątpliwa usługa druku: wykaz urządzeń to zwykle park serwisowany (już posiadany), a nie zamawiany
            # sprzęt, więc jego ilości nie kwalifikują przetargu. Decyduje człowiek (SPRAWDŹ z powodu usługi).
            lines = [ln for ln in lines if ln.category not in PRINT_DEVICES | LARGE_FORMAT_CATEGORIES]
    if not lines and not service_ok and not uncertain:
        v.reasons.append("Brak pozycji z interesujących kategorii.")
        v.reasons += [f"Pominięto urządzenie z listy wyjątków ({ln.excluded}): {ln.name}." for ln in excluded]
        return v

    if service_ok:
        v.qualifying.append(service_ok)
    for ln in lines:
        if ln.quantity is None:
            uncertain.append(f"Nieznana ilość: {ln.name} ({ln.category}, część {ln.part}).")
        elif ln.confidence == "NISKA":
            uncertain.append(f"Niska pewność: {ln.name} ({ln.category}, ilość {ln.quantity}, część {ln.part}).")
        elif ln.model_only and ln.quantity < ln.threshold:
            uncertain.append(
                f"Brak specyfikacji, tylko model: {ln.name} ({ln.quantity} szt.) – sprawdź, czy nie jest A3 "
                f"(dla A3 próg to {THRESHOLD_ONE})."
            )

    # Grupowanie: ta sama grupa kategorii + format + identyczna specyfikacja → sumujemy (także między częściami).
    groups: dict[tuple, list[Line]] = {}
    for ln in lines:
        if ln.quantity is not None:
            groups.setdefault((ln.group, ln.fmt, ln.spec_key), []).append(ln)

    for (group, fmt, _), members in groups.items():
        total = sum(m.quantity for m in members)
        thr = min(m.threshold for m in members)
        if total >= thr:
            confident = all(m.confidence != "NISKA" for m in members)
            label = f"{group}{' ' + fmt if fmt else ''}: {total} szt. (próg {thr}), części: {sorted({m.part for m in members})}"
            if confident:
                v.qualifying.append(label)
            else:
                uncertain.append(f"Próg spełniony, ale niska pewność: {label}")

    # Sumy w obrębie kategorii bez względu na specyfikację: jeśli przekraczają próg, a żadna grupa nie –
    # to możliwe, że specyfikacje są w rzeczywistości identyczne (opisane różnie) → SPRAWDŹ.
    if not v.qualifying:
        by_cat: dict[tuple, int] = {}
        unsure: set[tuple] = set()
        for ln in lines:
            if ln.quantity is not None:
                key = (ln.group, ln.fmt, ln.threshold)
                by_cat[key] = by_cat.get(key, 0) + ln.quantity
                # Model jednoznacznie rozdzielił specyfikacje (etykiety spec_group i pewność ≥ ŚREDNIA): to nie wątpliwość.
                if not ln.spec_declared or ln.confidence == "NISKA":
                    unsure.add(key)
        for (group, fmt, thr), total in by_cat.items():
            if total >= thr and (group, fmt, thr) in unsure:
                uncertain.append(
                    f"Suma {group} {fmt} = {total} szt. (próg {thr}), ale rozbita na różne specyfikacje – "
                    "sprawdź, czy nie są identyczne."
                )

    if v.qualifying and not uncertain:
        v.verdict = WPISAC
        v.reasons = list(v.qualifying)
    elif v.qualifying:
        v.verdict = WPISAC
        v.reasons = list(v.qualifying) + [f"(dodatkowo wątpliwe) {u}" for u in uncertain]
    elif uncertain:
        v.verdict = SPRAWDZ
        v.reasons = uncertain
    else:
        v.reasons = ["Żadna specyfikacja nie przekracza progu."]
    return v
