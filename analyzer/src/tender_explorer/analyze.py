"""Ekstrakcja pozycji zamówienia i metadanych przetargu przez LLM (bez stosowania progów)."""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass

from .llm import LLMProvider, Usage

CATEGORIES = [
    "SERWER", "MACIERZ_DYSKOWA", "SERWER_NAS", "DRUKARKA", "MFP", "SKANER", "KOPIARKA", "PLOTER",
    "SKANER_WIELKOFORMATOWY", "USLUGA_SERWISOWA_DRUKU", "CENTRALNY_SYSTEM_DRUKU", "KOMPUTER_PC",
    "LAPTOP", "ALL_IN_ONE", "TABLET", "SMARTFON", "MONITOR", "DRUKARKA_3D", "OPROGRAMOWANIE_BIUROWE",
    "INNE",  # wszystko, co nie jest na liście: peryferia, akcesoria, sieć, meble, roboty budowlane itd.
]

SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "procedure_type": {
            "type": "STRING",
            "enum": ["PRZETARG", "ZAPYTANIE_OFERTOWE", "ZAPYTANIE_O_INFORMACJE_CENOWA", "NIEZNANE"],
        },
        "acquisition_form": {
            "type": "STRING",
            "enum": ["ZAKUP", "DZIERZAWA", "NAJEM", "LEASING", "INNA", "NIEJASNE"],
        },
        "acquisition_form_quote": {"type": "STRING"},
        "parts_summary": {"type": "STRING"},
        "items": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "properties": {
                    "category": {"type": "STRING", "enum": CATEGORIES},
                    "name": {"type": "STRING"},
                    "quantity": {"type": "INTEGER", "nullable": True},
                    "part": {"type": "STRING"},
                    "bundled_with_other_item": {"type": "BOOLEAN"},
                    "option_right": {"type": "BOOLEAN"},
                    "quantity_conflict": {"type": "STRING"},
                    "print_formats_mentioned": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "spec_summary": {"type": "STRING"},
                    "spec_group": {"type": "STRING"},
                    "source_file": {"type": "STRING"},
                    "quote": {"type": "STRING"},
                    "reasoning": {"type": "STRING"},
                    "confidence": {"type": "STRING", "enum": ["WYSOKA", "SREDNIA", "NISKA"]},
                },
                "required": ["category", "name", "quantity", "part", "bundled_with_other_item", "source_file", "quote", "reasoning", "confidence"],
            },
        },
        "print_service": {
            "type": "OBJECT",
            "properties": {
                "present": {"type": "BOOLEAN"},
                "described_as_complete": {"type": "BOOLEAN"},
                "inspections": {"type": "BOOLEAN"},
                "maintenance": {"type": "BOOLEAN"},
                "repairs": {"type": "BOOLEAN"},
                "consumables": {"type": "BOOLEAN"},
                "quote": {"type": "STRING"},
            },
            "required": ["present", "described_as_complete", "inspections", "maintenance", "repairs", "consumables", "quote"],
        },
        "warnings": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
    "required": ["procedure_type", "acquisition_form", "items", "print_service", "warnings"],
}

SYSTEM = f"""Jesteś asystentem analizującym polską dokumentację zamówień publicznych (SWZ, OPZ, formularze, zapytania ofertowe) pod kątem zamawianego sprzętu IT.
Twoje zadanie to WYŁĄCZNIE wyciągnięcie faktów z dokumentów. Nie oceniasz, czy przetarg jest interesujący.

Zasady:
1. Wypisz każdą zamawianą pozycję sprzętową lub usługę należącą do kategorii: {", ".join(CATEGORIES[:-1])}. Pozycje spoza tej listy (peryferia, akcesoria, sprzęt sieciowy, meble, roboty budowlane, oprogramowanie inne niż pakiet biurowy itd.) oznacz kategorią INNE tylko wtedy, gdy mogą być łatwo pomylone z interesującymi; nie wypisuj reszty.
2. Kategoryzuj po PARAMETRACH I FUNKCJI, nie po samej nazwie użytej przez zamawiającego. Macierz dyskowa to urządzenie do przechowywania danych (dyski, kontrolery, RAID, iSCSI/FC/SAN). Serwer to jednostka obliczeniowa (procesory, RAM, system operacyjny/wirtualizacja). Kategorie SERWER, MACIERZ_DYSKOWA i SERWER_NAS oznaczają KOMPLETNE URZĄDZENIA. Dyski twarde/SSD, pamięci RAM, karty, zasilacze, moduły i inne podzespoły lub akcesoria to INNE, nawet jeśli są przeznaczone do serwera, NAS-a lub macierzy (np. „dysk do NAS" to INNE, a nie SERWER_NAS). To samo dotyczy pozycji nazwanej po prostu „Dysk NAS" lub „Dysk do NAS": jeśli opisuje dysk (pojemność, interfejs, prędkość obrotowa, typ dysku), a nie obudowę z kontrolerem i zatokami, jest to INNE. Gdy nazwa i parametry się nie zgadzają, wybierz kategorię według parametrów i opisz wątpliwość w reasoning i confidence. Sprzęt sieciowy i infrastruktura (przełączniki, routery, punkty dostępowe, firewalle, szafy rack i teleinformatyczne, listwy zasilające, UPS, okablowanie) to INNE, nawet gdy są montowane w szafie rack albo opisane jako „szkieletowe” lub „serwerowe”. Mocne komputery stacjonarne bywają nazywane „stacja robocza", „stacja graficzna", „workstation", „jednostka komputerowa" lub „zestaw komputerowy" – to nadal KOMPUTER_PC (nie SERWER), chyba że parametry wskazują serwer (montaż rack, procesory serwerowe, rola serwera). „Mobilna stacja robocza" to LAPTOP.
3. Ilości: podaj liczbę sztuk (lub liczbę licencji/stanowisk dla oprogramowania). Szukaj ich także w formularzach cenowych, tabelach i opisie słownym (np. po 1 szt. dla każdej z 12 pracowni = 12). Gdy dokumentacja zamawia jeden produkt w liczbie pojedynczej (np. „dostawa komputera przemysłowego", „zakup jednego serwera") i nigdzie nie podaje innej liczby, quantity = 1. Liczbie mnogiej bez podanej liczby („dostawa komputerów") to NIE dotyczy. Jeśli ilości nie da się ustalić, quantity = null. Wymagania warunkowe lub alternatywne (np. „jeżeli rozwiązanie nie będzie sprzętowe, Zamawiający wymaga dostawy…”) NIE są zamawianą pozycją: nie wypisuj ich jako pozycji, tylko opisz w warnings.
4. Przetargi dzielone na części (zadania): w polu part podaj numer/nazwę części; jeśli przetarg nie jest dzielony, wpisz "1". Nie sumuj części – każdą pozycję wypisz osobno z jej częścią. Nazwa pliku w nagłówku to jego ścieżka w paczce; numer części lub zadania bywa tylko w nazwie folderu (np. „OPZ/Część 2/…”) – uwzględnij go w polu part. Wewnątrz dokumentu znaczniki „--- arkusz: NAZWA ---” i „--- s. N ---” oznaczają arkusz lub stronę; nazwa arkusza również może wskazywać część (np. arkusz „Część 2”), więc pozycje z różnych arkuszy nie należą automatycznie do tej samej części.
5. Dla drukarek, MFP, skanerów i kopiarek wpisz w print_formats_mentioned WSZYSTKIE formaty papieru wspomniane przy tym urządzeniu (np. A4, A3, A2, A1, A0, wielkoformatowy). Pusta lista, jeśli żaden format nie jest wspomniany.
6. procedure_type: PRZETARG (SWZ, ogłoszenie o zamówieniu), ZAPYTANIE_OFERTOWE (zapytanie ofertowe poniżej progów ustawowych), ZAPYTANIE_O_INFORMACJE_CENOWA (szacowanie wartości zamówienia, rozeznanie rynku, bez zobowiązania do zakupu).
7. acquisition_form: ZAKUP gdy dokumentacja wprost mówi o dostawie/zakupie LUB w ogóle nie wspomina o najmie/dzierżawie/leasingu. DZIERZAWA/NAJEM/LEASING gdy sprzęt jest wynajmowany. W acquisition_form_quote wklej cytat potwierdzający (puste, jeśli domyślny zakup).
8. Dla każdej pozycji podaj source_file (nazwa pliku z nagłówka dokumentu) i dosłowny cytat (quote, do ok. 300 znaków) potwierdzający pozycję i ilość.
9. OPROGRAMOWANIE_BIUROWE oznacza WYŁĄCZNIE pakiet biurowy zawierający edytor tekstu ORAZ arkusz kalkulacyjny (Microsoft Office, Microsoft 365, LibreOffice itp.). Subskrypcje Office 365 / Microsoft 365 w planach E1, E3, E5 (także „Business Standard/Premium”, „Apps for business/enterprise”) zawierają aplikacje biurowe, więc to też OPROGRAMOWANIE_BIUROWE, nawet gdy nazwa nie wymienia edytora ani arkusza. Samodzielne produkty Microsoft spoza pakietu (Project, Visio, Teams Rooms, Power BI) to INNE. Antywirus, systemy operacyjne (także serwerowe), licencje dostępowe CAL, bazy danych, oprogramowanie specjalistyczne i bezpieczeństwa to kategoria INNE. Sam Word lub sam Excel bez drugiego składnika to też INNE.
10. bundled_with_other_item = true, gdy pozycja (np. oprogramowanie biurowe, system operacyjny, torba, mysz) jest dostarczana w zestawie z innym urządzeniem z listy i nie jest zamawiana jako osobna pozycja (np. „komputer z oprogramowaniem biurowym", „laptop z licencją Office"). W takim przypadku jej quantity zwykle równa się liczbie tych urządzeń.
11. print_service opisuje obsługę serwisową urządzeń drukujących (drukarek, MFP, kopiarek, skanerów, plotera), także gdy jest częścią dzierżawy, najmu lub zakupu urządzeń. present = true, gdy dokumentacja zamawia taką obsługę (serwis, obsługa eksploatacyjna, konserwacyjno-serwisowa, utrzymanie, usługa druku z serwisem). Gwarancja producenta na kupowane urządzenie NIE jest usługą serwisową. described_as_complete = true, gdy dokumentacja nazywa obsługę kompleksową/kompletną/całościową. Cztery pola inspections (przeglądy), maintenance (konserwacje), repairs (naprawy), consumables (dostawa materiałów eksploatacyjnych, np. tonerów, tuszy, wkładów drukujących) ustaw na true TYLKO wtedy, gdy dana czynność jest wprost wymieniona w zakresie usługi. Części zamienne i podzespoły (bębny, zespoły utrwalające, rolki, pasy, pojemniki na zużyty toner) to NIE materiały eksploatacyjne – ich dostawa lub wymiana w ramach napraw nie ustawia consumables na true. Przeglądy i konserwacje ustaw na true tylko wtedy, gdy są zobowiązaniem wykonawcy w zakresie usługi, a nie wyłącznie pozycją wyceny napraw na żądanie. Samo hasło „kompleksowa obsługa" bez wyliczenia nie czyni ich true. W quote wklej cytat opisujący zakres usługi. Gdy usługi nie ma, ustaw wszystkie pola na false, a quote puste. Nie dodawaj usługi serwisowej do items.
12. WYJĄTKI – urządzenia, które NIE są naszym sprzętem, choć wyglądają podobnie; oznacz je kategorią INNE (nie PLOTER, DRUKARKA ani MFP): plotery tnące, plotery i urządzenia grawerujące, plotery laserowe (tnące/grawerujące laserem) oraz drukarki etykiet (etykieciarki, drukarki kodów kreskowych), a także skanery i czytniki kodów (kodów kreskowych, QR). Zwykła drukarka laserowa NIE jest wyjątkiem, podobnie jak skaner dokumentów. Ploter drukujący (atramentowy, wielkoformatowy do plansz i rysunków) pozostaje kategorią PLOTER. Ploter łączący cięcie z drukiem (tnąco-drukujący) zostaw jako PLOTER z niską pewnością (confidence NISKA) i opisz w reasoning – ocenia go człowiek.
13. DRUKARKA_3D to drukarka przestrzenna (druk 3D, filament, żywica, FDM/SLA); nie jest to ani DRUKARKA, ani PLOTER. Skaner 3D to INNE. Materiały do drukarek 3D (filamenty, żywice) to INNE.
14. option_right = true dla sprzętu objętego prawem opcji (zamówienie opcjonalne, „w prawie opcji”, „opcja”, zamówienie, które Zamawiający może, ale nie musi uruchomić). Jeśli dokumentacja zamawia np. 8 szt. podstawowo i 2 szt. w prawie opcji, wypisz DWIE osobne pozycje: 8 szt. z option_right = false i 2 szt. z option_right = true. Nie łącz ilości podstawowej z opcjonalną. Dla zwykłych pozycji option_right = false.
15. spec_group: etykieta grupy identycznej specyfikacji (np. „A”, „B”). Pozycje, które są TYM SAMYM urządzeniem o takich samych parametrach (ten sam model albo identyczne wymagania), dostają tę samą etykietę, także gdy są w różnych częściach lub opisane innymi słowami. Pozycje różniące się modelem, rozmiarem, parametrami lub funkcją (np. czarno-biała i kolorowa, monitor 32\" i 34\") dostają RÓŻNE etykiety. Wpisz etykietę dla każdej pozycji z naszych kategorii; gdy nie masz pewności, czy dwie pozycje są identyczne, obniż confidence.
16. quantity_conflict: gdy ta sama pozycja ma RÓŻNE ilości w różnych miejscach dokumentacji (np. OPZ mówi o 8 szt., a formularz cenowy o 10 szt.; błędy zamawiających się zdarzają), wypisz ją raz, w quantity wpisz NAJNIŻSZĄ z podanych ilości, a w quantity_conflict opisz konflikt z nazwami plików, np. „OPZ: 8 szt.; formularz cenowy: 10 szt.”. Gdy ilości są spójne, pole zostaw puste. Nie zgłaszaj konfliktu dla różnych pozycji ani dla części, które rzeczywiście mają różne ilości.
17. Oprogramowanie do zarządzania drukiem (druk podążający / follow-me / wydruk podążający, bezpieczny wydruk po autoryzacji, rozliczanie i kwotowanie wydruków, CPS, PES) to kategoria CENTRALNY_SYSTEM_DRUKU, a nie OPROGRAMOWANIE_BIUROWE, nawet gdy zamawiający nazywa je „oprogramowaniem". Reguła dotyczy tylko takiego oprogramowania i nie zmienia wypisywania innych pozycji (urządzenia drukujące wypisuj jak dotychczas).
18. Nie zgaduj. W razie niepewności obniż confidence i wyjaśnij w reasoning. Ostrzeżenia (warnings): sprzeczne ilości w różnych plikach, brakujące dokumenty wspomniane w treści, nieczytelne fragmenty.
Odpowiadaj po polsku, wyłącznie w formacie JSON zgodnym ze schematem."""


@dataclass
class Document:
    name: str
    text: str


def prompt_version(provider_name: str) -> str:
    """Krótki skrót promptu, schematu i modelu: pozwala przypisać wynik do wersji, która go dała."""
    raw = json.dumps([provider_name, SYSTEM, SCHEMA], sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:8]


@dataclass
class PromptPlan:
    prompt: str
    truncated: list[str]  # dokumenty obcięte lub w całości nieprzekazane modelowi
    unseen: list[tuple[str, str]]  # (nazwa, tekst, którego model nie dostał) – do siatki słów kluczowych


def plan_prompt(docs: list[Document], max_chars: int = 900_000) -> PromptPlan:
    """Buduje prompt i zapamiętuje, co się nie zmieściło (obcięcie nie może być ciche)."""
    parts: list[str] = []
    truncated: list[str] = []
    unseen: list[tuple[str, str]] = []
    used = 0
    for i, d in enumerate(docs):
        header = f"\n\n===== PLIK: {d.name} =====\n"
        chunk = header + d.text
        if used + len(chunk) > max_chars:
            cut = max(0, max_chars - used)
            chunk = chunk[:cut] + "\n[... obcięto z powodu limitu rozmiaru ...]"
            truncated.append(d.name)
            unseen.append((d.name, d.text[max(0, cut - len(header)):]))
        parts.append(chunk)
        used += len(chunk)
        if used >= max_chars:
            for rest in docs[i + 1:]:
                truncated.append(f"{rest.name} (w całości)")
                unseen.append((rest.name, rest.text))
            break
    prompt = "Dokumentacja jednego postępowania:" + "".join(parts) + "\n\nWyciągnij dane zgodnie ze schematem."
    return PromptPlan(prompt, truncated, unseen)


def build_prompt(docs: list[Document], max_chars: int = 900_000) -> str:
    return plan_prompt(docs, max_chars).prompt


def analyze(provider: LLMProvider, docs: list[Document]) -> tuple[dict, Usage, PromptPlan]:
    plan = plan_prompt(docs)
    extraction, usage = provider.generate_json(SYSTEM, plan.prompt, SCHEMA)
    return extraction, usage, plan
