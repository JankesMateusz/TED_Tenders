# Audyt architektury i kodu – Tender Explorer (POC)

Data: 2026-11-03 · Zakres: `src/tender_explorer/*`, `scripts/*`, `tests/*`, `docs/architecture.md`, `docs/HANDOFF.md`, stan `data/tenders.sqlite` (odczyt).
Stan bazowy: commit `efd4397`, `pytest` → 62 testy przechodzą.

Dokument jest dla programisty. Każda uwaga ma priorytet:
- **P0** – realne ryzyko fałszywego `ODPUŚCIĆ`, czyli najgorszego błędu według zasady nadrzędnej projektu. Naprawić przed kolejną rundą holdout.
- **P1** – poprawność, niezawodność, bezpieczeństwo, wiarygodność pomiarów.
- **P2** – jakość i utrzymanie kodu.

Błędy oznaczone **[potwierdzone]** odtworzyłem małymi skryptami albo odczytem bazy. Pozostałe wynikają z analizy kodu.

---

## 1. Ocena ogólna

Fundament jest dobry i wart zachowania:
- Podział odpowiedzialności jest właściwy. **Model wyciąga fakty, kod stosuje reguły** (`analyze.py` / `rules.py`). Dzięki temu werdykt da się testować i odtwarzać, a `evaluate.py` liczy go ponownie bez kosztu.
- `pipeline.py` nie zna interfejsu (postęp przekazuje wywołaniem zwrotnym), a `LLMProvider` to wąski protokół. Testy aplikacji działają na sztucznym dostawcy.
- Zasada „pominięcie jest gorsze niż SPRAWDŹ” jest widoczna w kodzie: z treści pliku nigdy nie wnioskujemy o pominięciu, a brak czytelnych dokumentów daje `PipelineError`.
- Metodyka jest uczciwa: osobny holdout, wykryty i opisany wyciek przez notatki, metryka fałszywych ODPUŚĆ.
- Jak na POC kod jest zwięzły i czytelny. Nie ma zbędnych abstrakcji.

**Główna słabość architektury:** system traktuje **brak dowodu jak dowód braku**. Werdykt `ODPUŚCIĆ` powstaje tylko z listy pozycji od modelu. Nie uwzględnia, czy model w ogóle *widział* całą dokumentację: czy pliki były czytelne, czy triaż czegoś nie odrzucił, czy prompt nie został obcięty, czy archiwum rozpakowało się w całości. W `architecture.md` §4.2 obiecano, że błąd pliku „podnosi werdykt do SPRAWDŹ”. W kodzie tego nie ma. Większość uwag P0 to skutki tej jednej luki, dlatego najważniejsza zmiana architektoniczna to pojęcie **pokrycia (coverage)** opisane w §2.

---

## 2. Rekomendacja architektoniczna nr 1: pokrycie dokumentacji jako wejście do werdyktu (P0)

Dziś: `decide(extraction) -> Verdict`.
Docelowo: `decide(extraction, coverage) -> Verdict`, gdzie `coverage` to fakty z potoku, zebrane deterministycznie:

```python
@dataclass
class Coverage:
    unreadable: list[str]        # pliki nieczytane: nieobsługiwany format, błąd ekstrakcji, brak tekstu, obraz
    skipped_by_name: list[str]   # pliki pominięte przez triaż
    archive_problems: list[str]  # limity, uszkodzone/zaszyfrowane paczki, 7z/RAR
    truncated: list[str]         # dokumenty obcięte w build_prompt
    keyword_hits_outside_model: list[str]  # patrz niżej
```

Reguła: **`ODPUŚCIĆ` tylko przy pełnym pokryciu.** Przy każdym istotnym braku werdykt to `SPRAWDŹ`, a powód mówi wprost, czego system nie przeczytał (np. „Nie przeczytano: OPZ.rtf (nieobsługiwany format)”). Werdykt `WPISAĆ` zostaje bez zmian, bo braki go nie podważają.

Do tego **deterministyczna siatka bezpieczeństwa**, niezależna od modelu. Szybkie przeszukanie słowami kluczowymi (laptop, notebook, serwer, macierz, drukark, urządzeni wielofunkcyjn, MFP, kopiark, ploter, monitor, tablet, smartfon, „Office”, „środowisk(o|a) (wy)druku”…) całego wyciągniętego tekstu, **także plików pominiętych przez triaż i obciętych fragmentów**. Trafienie poza tym, co widział model, przy werdykcie `ODPUŚCIĆ` daje `SPRAWDŹ` z powodem „W pliku X (pominiętym) występuje ‘laptop’”. Koszt jest zerowy, a chroni przed błędami triażu (patrz P0-1) i obcięciem (P0-4).

Wymaganie: `coverage` musi trafiać do pliku wyniku w `output/*.json`, a `evaluate.py` musi go przekazywać do `decide`. Inaczej ewaluacja nie zmierzy tej zmiany (patrz P1-1).

Testy jednostkowe: każda przyczyna braku pokrycia osobno zamienia `ODPUŚCIĆ` na `SPRAWDŹ` i nigdy nie zamienia `WPISAĆ`.

---

## 3. P0 – ryzyko fałszywego ODPUŚCIĆ

### P0-1. Triaż po nazwie pomija kluczowe pliki [potwierdzone]
`triage.py:21-24`. Wzorce `POMIJANY` nie mają granic słów i są sprawdzane **przed** rolami istotnymi (OPZ, formularze):

| Nazwa pliku | Wynik dziś | Przyczyna |
|---|---|---|
| `OPZ - serwis środowiska druku.pdf` | `POMIJANY` | „ś**rodo**wiska” zawiera `rodo` |
| `Opis przedmiotu zamówienia - usługa środowiska wydruku.docx` | `POMIJANY` | jw. |
| `Formularz ofertowy wraz z oświadczeniami.docx` | `POMIJANY` | `oswiadcz` wygrywa z formularzem |
| `przyjedzie.pdf` | `POMIJANY` | `jedz` |
| `Opis przedmiotu zamówienia - konserwator sieci.pdf` | `BUDOWLANY` (pomijany) | `konserwator` wygrywa z OPZ |
| `Uwaga - zmiana ilości laptopów.pdf` | `STOPKA` (pomijany) | `^uwaga\b` |

Pierwszy przypadek dotyczy dokładnie tej usługi (PES), którą narzeczona uznała za ważną, i zdarzy się przy pierwszym takim przetargu.

Do zrobienia:
1. Granice słów we wszystkich wzorcach (`\brodo\b`, `\bjedz\b`, `\boswiadczeni`…).
2. **Najpierw sygnały istotne, potem pomijające.** Jeśli nazwa pasuje do OPZ, formularza cenowego lub ofertowego, SWZ albo zapytania, plik nigdy nie jest pomijany. `POMIJANY`/`BUDOWLANY` tylko wtedy, gdy nie pasuje nic istotnego.
3. `STOPKA` tylko dla małych plików `.txt` (to są stopki serwisów), nie dla dowolnego pliku zaczynającego się od „Uwaga”.
4. Testy parametryzowane z **przypadkami negatywnymi** (powyższa tabela) w `tests/test_triage.py`.
5. Siatka słów kluczowych z §2 jako druga linia obrony.

### P0-2. Braki w odczycie nie wpływają na werdykt
`pipeline.py:61-70`, `rules.py:132`. Pliki `nieczytany` (obraz, `.rtf`, `.ods`, `.7z`, błąd ekstrakcji, antiword niedostępny), ostrzeżenia z `archive.expand` (limity, uszkodzony ZIP) i ostrzeżenia modelu („brakujące dokumenty”, „sprzeczne ilości”) trafiają tylko do listy `warnings`. Scenariusz: SWZ w PDF i OPZ w `.rtf` → model nie znajduje pozycji → `ODPUŚCIĆ`. Rozwiązanie w §2.

### P0-3. Lokalizatory (arkusze, strony) nie trafiają do modelu [potwierdzone]
`extract.py:33-34`: `Extraction.text` skleja same teksty segmentów, a `Segment.location` jest gubione. Model nie widzi więc nazw arkuszy XLSX ani numerów stron.

Dowód w bazie aplikacji, przetarg #2 (`Załącznik nr 1a_Specyfikacja asortymentowo-cenowa MODYFIKACJA.xlsx`): dwie części są w osobnych arkuszach, a model zwrócił obie pozycje (10× Dell, 1× Apple) z `part = "1"`. To **potwierdza hipotezę z zadania na 2026-11-04** (HANDOFF §7, pkt 0). Werdykt wyszedł poprawny przypadkiem. Przy dwóch arkuszach z 6 i 5 identycznymi laptopami suma by się zgadzała, ale przy innej konfiguracji błędne części zmienią wynik.

Do zrobienia: w `pipeline.collect_documents` budować tekst z nagłówkami segmentów, np. `--- arkusz: Część 2 ---`, `--- s. 4 ---`. W regule 4 promptu dopisać, że nazwa arkusza może wskazywać część. To też warunek spełnienia `architecture.md` §5 (cytat z lokalizacją). **Zmienia prompt → unieważnia cache → pełna regresja.** Połącz z innymi zmianami promptu (P1-4) w jedną regresję.

### P0-4. Ciche obcięcie promptu i przypadkowa kolejność dokumentów
`analyze.py:91-102`. Po 900 tys. znaków reszta dokumentów jest ucinana. Kolejność to kolejność ścieżek (`sorted` w `archive.py:48`), więc OPZ lub formularz cenowy może trafić na koniec i zostać obcięty. Obcięcie widać tylko w tekście dla modelu, nie w wyniku.

Do zrobienia: (a) układać dokumenty według priorytetu roli: formularz cenowy, OPZ, PARAMETRY, zapytanie, SWZ, umowa, NIEZNANY; (b) zwracać listę obciętych plików do `coverage` (→ `SPRAWDŹ`); (c) w miarę możliwości liczyć limit w tokenach (`countTokens` w Gemini) zamiast znaków.

### P0-5. Rozpoznawanie formatu A3 jest zbyt wąskie [potwierdzone]
`rules.py:39-51`: `re.fullmatch(r"a ?(\d)", n)` działa tylko dla elementu listy będącego dokładnie „A3”.

| `print_formats_mentioned` | Wynik dziś | Powinno być |
|---|---|---|
| `["A4", "A3"]` | A3+ | A3+ |
| `["A3/A4"]` | **A4** | A3+ |
| `["format A3"]` | **A4** | A3+ |
| `["SRA3"]` | **A4** | A3+ |

Błędne A4 podnosi próg z 1 do 10 szt., więc jedna MFP A3 daje `ODPUŚCIĆ`. Schemat sugeruje listę pojedynczych formatów, ale model nie jest do tego zmuszony.

Do zrobienia: `re.findall(r"\b(?:sr)?a ?([0-9])\b", n)` po każdym elemencie (również „A3+”, „B4”, jeśli potrzebne) i minimum z numerów. Testy dla tabeli powyżej. Usunąć nieużywane `_FORMAT_RE` (`rules.py:30`).

---

## 4. P1 – poprawność, niezawodność, wiarygodność pomiarów

### P1-1. Ewaluacja mierzy inną ścieżkę niż aplikacja
`scripts/run_extract.py:45-49` wywołuje `collect_documents` i `analyze` bezpośrednio, z pominięciem `run_pipeline`. Nie ma tam `PipelineError` (pusta lista dokumentów idzie do modelu), a do `output/*.json` trafia tylko odpowiedź modelu. `evaluate.py` liczy `decide` na tym, co zostało. Każda logika dodana w potoku (pokrycie z §2, kolejność dokumentów, walidacja) **nie będzie mierzona** i aplikacja zacznie się różnić od tego, co wychodzi w ewaluacji.

Do zrobienia: jedna funkcja domenowa, np. `analyze_tender(source, provider, ignore=None) -> TenderResult`, używana przez aplikację i przez skrypt. Plik w `output/` = pełny wynik (ekstrakcja + `files` + `coverage` + wersja promptu). `evaluate.py` wywołuje `decide(extraction, coverage)`.

Przy okazji: `run_extract.py` przy błędzie API nie zapisuje nic, więc zostaje stary plik (pułapka opisana w HANDOFF). Zapisuj plik z `{"error": ...}`, a `evaluate.py` niech go liczy jako `BŁĄD`. Wtedy ręczne `mv output output_przed_X` przestanie być potrzebne.

### P1-2. Diagnoza obserwacji z 2026-11-03 (zadanie na 2026-11-04) [potwierdzone w bazie]
Z odczytu `data/tenders.sqlite`:
- **Przetarg #4 (`wpisane/39`, OPZ w DOCX) → `SPRAWDŹ`.** Przyczyna: `quantity = null` dla obu laptopów. OPZ nie podaje ilości, są tylko w formularzu cenowym. Reguły działają poprawnie, to nie błąd progu ani graniczności. Wniosek dla UI: przy „nieznanej ilości” podpowiedzieć „ilości zwykle są w formularzu cenowym – czy został wgrany?”.
- **Przetarg #3 (`wpisane/40`, `opz.zip`) → „SERWER_NAS 2 szt. w części 1”.** To **nie jest pomylona część serwera backup.** Serwer backup jest poprawnie oznaczony jako `SERWER`, część 2. Jako `SERWER_NAS` model sklasyfikował **UPS On-line 2000 VA, rack 19”** z części 1, mimo jawnej reguły 2 promptu („UPS … to INNE”). Werdykt `WPISAĆ` był poprawny dzięki serwerowi, ale to błąd kategorii, który w innym przetargu da fałszywe WPISAĆ. Patrz P1-3.
- **Przetarg #2 (XLSX z arkuszami)**: patrz P0-3.

Zapisz to w HANDOFF jako wynik zadania, a programista niech zacznie od P0-3 i P1-3.

### P1-3. Brak kontroli spójności kategorii po stronie kodu
Prompt to jedyna obrona przed błędną kategorią, a model nie zawsze go słucha (UPS → `SERWER_NAS`). Kategorie z progiem 1 szt. (`ALWAYS_ONE`) są najbardziej ryzykowne dla fałszywych `WPISAĆ`.

Do zrobienia: deterministyczny „sanity check” w `rules.py`. Gdy pozycja ma kategorię z `ALWAYS_ONE`, a `name`/`spec_summary` zawiera słowa z listy wykluczeń (UPS, zasilacz awaryjny, akumulator, przełącznik, switch, router, firewall, UTM, szafa, dysk, karta…), pozycja **nie kwalifikuje sama**, tylko daje wątpliwość („Podejrzana kategoria: UPS oznaczony jako SERWER_NAS”). Taka pozycja nie liczy się jako pewna do `WPISAĆ` i nie jest odrzucana po cichu, więc kierunek błędu pozostaje bezpieczny. Listę trzymaj w jednym miejscu, z testami.

### P1-4. Walidacja i normalizacja odpowiedzi modelu
`rules.py:95` (`it["category"]`) i całe `rules.py` ufają, że odpowiedź zgadza się ze schematem. Gemini zwykle go dotrzymuje, ale nie ma gwarancji (brak pola → `KeyError` → przetarg z błędem; kategoria spoza listy → cicho ignorowana → możliwe ODPUŚĆ).

Do zrobienia: cienka warstwa walidacji zaraz po `analyze` (pydantic jest już w zależnościach przez FastAPI). Błąd walidacji → `SPRAWDŹ` z powodem, nigdy `ODPUŚCIĆ`. Przy okazji normalizacja `part`: dziś w bazie są obok siebie `"1"`, `"Część 1"`, `"CZĘŚĆ I"`, `"CZĘŚC II"`. Zamiana na kanoniczną postać (cyfry arabskie, bez słowa „część”) przyda się w UI i w przyszłym porównywaniu części.

### P1-5. Ekstrakcja DOCX gubi treść
`extract.py:93-118`:
- Iteracja tylko po bezpośrednich dzieciach `body` z tagami `p`/`tbl`. Pomijane są **kontrolki treści (`w:sdt`)**, w których często leżą tabele formularzy, oraz pola tekstowe, nagłówki i stopki. `cell.text` nie zawiera tabel zagnieżdżonych w komórkach.
- Deduplikacja „sąsiednich takich samych” komórek (`:111`) ma usuwać powtórzenia scalonych komórek, ale usuwa też **różne komórki o tej samej wartości** (np. `Laptop | 10 | 10` – ilość i ilość w części). To przesuwa kolumny i może zmylić model przy ilościach.

Do zrobienia: deduplikować po tożsamości komórki (`cell._tc`), nie po tekście. Przechodzić rekurencyjnie także `w:sdt` i tabele zagnieżdżone. Kontrola: porównać długość wyniku z liczbą znaków wszystkich `w:t` w dokumencie, a przy dużej różnicy dodać ostrzeżenie (→ `coverage`).

### P1-6. Heurystyka OCR w PDF
`extract.py:72-79`: OCR tylko przy < 50 znakach na stronie. Strona z tekstowym nagłówkiem lub stopką („Załącznik nr 2 – Formularz cenowy, strona 1 z 3”) i **zeskanowaną tabelą** nie przejdzie przez OCR, więc tabela zniknie. Dodaj drugi warunek: obrazy zajmują dużą część strony (`page.get_image_info()` → suma pól bbox / pole strony > np. 50%).

Koszt: ekstrakcja i OCR działają **przed** triażem, więc OCR obejmuje też skany JEDZ i oświadczeń. Rozważ kolejność: triaż po nazwie → OCR tylko dla plików niepomijanych. Pliki pominięte po nazwie bez OCR objąć tylko tekstową siatką słów kluczowych. Dodaj też limit stron OCR na plik z ostrzeżeniem, bo 300-stronicowy skan zablokuje jedynego workera na długo.

### P1-7. Cache LLM
`llm.py:98-105`:
- Zapis nie jest atomowy (`write_text`). Przerwanie w trakcie zostawia uszkodzony JSON i każde kolejne uruchomienie tego przetargu kończy się błędem. Zapisuj do pliku tymczasowego i `os.replace`, a nieczytelny plik cache traktuj jak brak trafienia.
- „Ponów” zawsze trafia w cache, więc **kryterium PoC nr 4 (stabilność, 3 uruchomienia) jest dziś niemierzalne** w aplikacji. Dodaj parametr `bypass_cache` (w skrypcie `--no-cache`, w API `?fresh=1`) oraz skrypt „N uruchomień tego samego przetargu → rozkład werdyktów”.
- Zapisuj w wyniku `prompt_version` (np. 8 znaków skrótu SHA z `SYSTEM` + `SCHEMA` + modelu). Bez tego wyników w bazie i w `output/` nie da się później przypisać do wersji promptu.

### P1-8. Klient Gemini może zablokować kolejkę na długo
`llm.py:41, 65-86`: timeout 600 s × 6 prób plus przerwy, więc w najgorszym razie około godziny na jeden przetarg przy jednym workerze. W tym czasie użytkownik nie widzi żadnego zdarzenia. Nagłówek `Retry-After` przy 429 jest ignorowany.

Do zrobienia: łączny limit czasu na wywołanie (np. 10 min), respektowanie `Retry-After`, zdarzenie w dzienniku przy każdej ponownej próbie („Limit API, ponawiam za 40 s (2/5)”). Najprościej przekazać `on_event` do dostawcy albo zwracać informację o ponowieniach.

### P1-9. Rozpakowanie archiwów
`archive.py`:
- `:88` – pierwszy `OSError` (np. nazwa zarezerwowana w Windows `CON.pdf`, zbyt długa ścieżka, nazwa kończąca się kropką) przerywa **resztę archiwum**. Obsługuj błąd na poziomie pojedynczego wpisu i zapisuj go do `coverage`.
- `:70` – nazwa katalogu z `hash(rel)` jest losowana per proces i może kolidować. Użyj licznika.
- Dwa wpisy o tej samej ścieżce (np. po korekcie cp852) nadpisują się po cichu.
- Limit `MAX_FILES` sprawdzany jest dopiero po wypakowaniu pliku na dysk.
- Limit rozmiaru opiera się na `file_size` z nagłówka. `zipfile` ogranicza odczyt do tej wartości, więc to wystarcza, ale warto mieć na to test.

### P1-10. Bezpieczeństwo aplikacji przed wystawieniem przez Tailscale
`web.py:49-56`:
- Ochrona CSRF porównuje `Origin` z `Host`. **Nie chroni przed DNS rebinding**, bo przy nim oba nagłówki mają domenę atakującego, a GET-y (lista, wyniki) i tak nie są chronione. Bez logowania obca strona otwarta w przeglądarce mogłaby czytać dane, wgrywać pliki (zużywać limit API) i kasować przetargi. Dodaj `TrustedHostMiddleware` z jawną listą (`127.0.0.1`, `localhost`, nazwa MagicDNS z Tailscale) konfigurowaną zmienną środowiskową. To mała zmiana o dużym zysku.
- Przed jakimkolwiek dostępem spoza localhost potrzebne jest choćby proste logowanie (HTTP Basic przez reverse proxy albo token w zmiennej). Plan jest w `architecture.md` §9a, przypominam o kolejności.
- Upload w `async def` zapisuje pliki synchronicznie w pętli zdarzeń. Przy 300 MB serwer na chwilę przestaje odpowiadać (SSE też). Wystarczy `def` (FastAPI uruchomi to w wątku) albo `run_in_threadpool`.
- Wgrywanie luźnych plików gubi strukturę folderów (`Path(up.filename).name`), a numer części bywa tylko w nazwie folderu (HANDOFF §5). W UI napisz wprost „foldery wgrywaj jako ZIP” albo obsłuż `webkitRelativePath` z tą samą sanityzacją co w `archive._safe_parts`.

### P1-11. Diagnostyka błędów
`web.py:64-66` zapisuje tylko `str(e)`, bez tracebacka, a w projekcie nie ma `logging`. Przy pierwszym nietypowym błędzie u użytkownika nie da się ustalić przyczyny. Dodaj `logging` do pliku w `data/` (`logger.exception` w `process`). Użytkownikowi pokazuj krótki komunikat, w logu zapisuj pełny ślad.

### P1-12. Magazyn danych
`store.py`:
- Nie ma wersjonowania schematu. `CREATE TABLE IF NOT EXISTS` nie doda nowej kolumny (np. `prompt_version`, `exported_at` dla planowanego eksportu). Dodaj `PRAGMA user_version` i listę migracji, zanim w bazie pojawią się prawdziwe decyzje narzeczonej, bo to są dane, których nie wolno stracić.
- Zrób kopię zapasową `tenders.sqlite` przed każdą migracją. Decyzje człowieka to najcenniejszy zbiór w projekcie (źródło próbek).
- `events` jako JSON z odczytem-modyfikacją-zapisem wystarcza dla POC. Przy rozbudowie przenieś do osobnej tabeli.
- Retencja wgranych plików (`architecture.md` §9a) nie jest zrobiona. Zaplanuj ją **po** eksporcie decyzji do próbek, bo inaczej stracisz materiał do holdoutu.

---

## 5. P2 – jakość kodu i utrzymanie

1. **Zduplikowana normalizacja tekstu**: `rules._norm` i `triage.normalize` robią to samo, ale inaczej (tylko `triage` zamienia „ł” → „l”; w `rules` „ł” znika, więc „Dłuższy” → „d uzszy”). Jedna funkcja w module `text.py`.
2. **Zduplikowany `PROJECT_ROOT`** w `ocr.py:10` i `config.py:7`. Importuj z `config`.
3. **Martwy kod w produkcji**: `triage.attachment_map`, `attachment_number`, `ATTACH_LINE`, `NUM_IN_NAME` (używane tylko w testach, HANDOFF mówi „nieużywane”), `rules._FORMAT_RE`, `Extraction.chars` (tylko CLI). Usuń albo przenieś do jednego miejsca z adnotacją „eksperyment”.
4. **Statusy jako polskie napisy wspólne dla bazy, API i frontendu** (`'w kolejce'`, `'gotowe'` porównywane w `index.html:150,173`). Stałe kody (`queued`, `done`…) w bazie i API, a etykiety tylko w UI. Te same uwagi dotyczą wartości werdyktu z diakrytykami jako kluczy API. To niski priorytet, ale tańsze przed eksportem i migracjami niż po nich.
5. **Reguła ignorowania notatek** (`NOTE_RE`) żyje w skrypcie. Przenieś ją jako stałą do `pipeline.py`, żeby skrypt i ewentualny eksport (`export_decisions.py`) używały tej samej.
6. **`requirements.txt` bez wersji.** Przypnij wersje (`pip freeze > requirements.lock` albo `==` w `requirements.txt`). Bez tego odtworzenie środowiska na VPS/w kontenerze będzie loterią, zwłaszcza na Pythonie 3.15.
7. **Parsowanie argumentów w skryptach ręcznie** (`run_extract.py:29-32`: model to pierwszy argument, więc `run_extract.py wpisane/3` potraktuje `wpisane/3` jako nazwę modelu). Użyj `argparse` (`--model`, `--only`).
8. **Frontend:**
   - Komunikat dla `przerwane` każe „wgrać ponownie”, choć jest przycisk „Ponów” (`index.html:266`).
   - Lista nie odświeża się sama, gdy w kolejce jest kilka przetargów (SSE śledzi tylko ostatni). Wystarczy okresowe `loadList()`, gdy którykolwiek jest w toku.
   - Widok szczegółów nie odświeża się po zakończeniu przetwarzania.
   - Kotwiczenie decyzji (HANDOFF §7 pkt 4): przy pilotażu w trybie cienia **ukrywaj werdykt systemu do momentu zapisania decyzji człowieka**. Bez tego statystyka zgodności będzie zawyżona i pilotaż nie zmierzy tego, co ma mierzyć. To raczej P1 dla pilotażu.
9. **Stare katalogi** `output_z_notatkami/`, `output_przed_*` usunąć albo przenieść poza projekt (są w `.gitignore`, ale mylą).
10. **2 ostrzeżenia w `pytest`**: przejrzeć i usunąć albo świadomie wyciszyć.

---

## 6. Testy – czego brakuje

Obecne testy są sensowne (reguły, archiwa, ścieżka aplikacji na sztucznym dostawcy). Do dopisania, w kolejności wartości:
1. **Triaż – przypadki negatywne** (tabela z P0-1). Każda zmiana regexów musi je przejść.
2. **Pokrycie → werdykt** (§2): każda przyczyna braku daje `SPRAWDŹ` zamiast `ODPUŚCIĆ` i nie zmienia `WPISAĆ`.
3. **`largest_format`** dla `A3/A4`, `format A3`, `SRA3`, `A3+`, pustej listy.
4. **Ekstrakcja z lokalizatorami**: XLSX z dwoma arkuszami → nazwa arkusza w tekście dla modelu. DOCX z `w:sdt`, tabelą zagnieżdżoną i wierszem `X | 10 | 10`.
5. **Sanity check kategorii** (P1-3): UPS jako `SERWER_NAS` → wątpliwość, nie kwalifikacja.
6. **Walidacja odpowiedzi modelu** (P1-4): brak pola lub nieznana kategoria → `SPRAWDŹ`, nie wyjątek.
7. **Cache**: uszkodzony plik cache = brak trafienia.
8. Test kontraktowy, że `run_extract` i aplikacja dają ten sam wynik dla tego samego wejścia i sztucznego dostawcy (P1-1).

---

## 7. Proponowana kolejność prac

Zmiany wpływające na prompt (P0-3, ewentualnie P0-4a i reguła arkuszy) **zbierz w jedną paczkę**, bo każda z nich unieważnia cache i wymaga pełnej regresji (~15 min, limity API).

1. **Bez wpływu na prompt, tanie, duży zysk:** P0-1 (triaż), P0-5 (format), P1-9 (pojedyncze wpisy ZIP), P1-10 (`TrustedHostMiddleware`), P1-11 (logowanie) wraz z testami. `evaluate.py` od razu pokaże, czy coś się zmieniło na zbiorze roboczym (bez kosztu).
2. **Wspólna ścieżka wyniku** (P1-1) + **pokrycie i siatka słów kluczowych** (§2, P0-2, P0-4b). Format pliku `output/*.json` się zmienia, więc potrzebny jest jeden pełny przebieg.
3. **Paczka promptowa:** lokalizatory segmentów (P0-3), kolejność dokumentów według ról (P0-4a), `prompt_version` (P1-7). Potem pełna regresja i wynik w HANDOFF.
4. **Kontrole po stronie kodu:** sanity check kategorii (P1-3), walidacja i normalizacja (P1-4). To czysty kod, mierzalny przez `evaluate.py` bez kosztu.
5. **Przed pilotażem:** `bypass_cache` i test stabilności (P1-7, kryterium PoC 4), migracje i kopia bazy (P1-12), ukrycie werdyktu do decyzji (P2-8), eksport decyzji do próbek (HANDOFF §7 pkt 2), limity i komunikaty ponowień (P1-8).
6. **Później, gdy dane tego zażądają:** DOCX `w:sdt` i tabele zagnieżdżone (P1-5; wcześniej, jeśli kontrola długości tekstu z P1-5 zacznie zgłaszać różnice), heurystyka OCR (P1-6), porządki P2.

Zasada, którą warto utrzymać: każda poprawka zmniejszająca liczbę `SPRAWDŹ` musi przejść regresję z zerem fałszywych `ODPUŚCIĆ`. Każda poprawka z tego audytu, która dodaje `SPRAWDŹ`, powinna mieć test pokazujący, który scenariusz pominięcia zamyka.
