# Plan naprawczy po audycie (2026-11-03)

Źródło: `AUDYT.md` (oznaczenia P0/P1/P2 i paragrafy odnoszą się do niego). Zasada: każda poprawka zmniejszająca liczbę `SPRAWDŹ` musi przejść regresję z zerem fałszywych `ODPUŚCIĆ`; każda dodająca `SPRAWDŹ` ma test pokazujący, który scenariusz pominięcia zamyka. Użytkownik zaakceptował plan i decyzje 2026-11-03.

## Decyzje użytkownika (2026-11-03)
1. Zmiany promptu w etapie C (nagłówki arkuszy i stron, kolejność dokumentów według ról, `prompt_version`) są zaakceptowane, jako **jedna paczka z jedną pełną regresją**.
2. W pilotażu werdykt systemu jest ukryty do zapisania decyzji człowieka (etap E).
3. Kolejność: najpierw A i B, przegląd, dopiero potem C.
4. Wnioski z diagnozy (P1-2) zapisane w HANDOFF; ten plik jest rejestrem postępu.

## Etapy

| Etap | Zakres | Prompt? | Koszt API | Stan |
|---|---|---|---|---|
| **A** | P0-1 triaż; P0-5 format A3; P1-9 archiwa; P1-10 `TrustedHostMiddleware` + upload w wątku; P1-11 logowanie | nie | 0 | **zrobiony** (commit `260df35`) |
| **B** | P1-1 wspólna ścieżka `analyze_tender()`; §2 `Coverage` i `decide(extraction, coverage)`; P0-2; P0-4b; siatka słów kluczowych; błąd API zapisywany w `output/` | nie | jeden pełny przebieg (zmiana formatu wyniku) | **zrobiony** (niezacommitowany) |
| **C** | P0-3 lokalizatory segmentów; P0-4a kolejność wg ról; P1-7 `prompt_version` | **tak** | pełna regresja (~15 min, limity 429/503) | **kod zrobiony** (commit); regresja na 20 próbkach; pełna wykonana po etapie D |
| **D** | P1-3 sanity check kategorii; P1-4 walidacja i normalizacja `part` | nie | 0 | **zrobiony** (commit); pełna regresja 61 próbek wykonana |
| **E** | `bypass_cache` + skrypt stabilności; P1-12 migracje i kopia bazy; ukrycie werdyktu; eksport decyzji; P1-8 ponowienia; stałe kody statusów (P2-4) przed migracjami | nie | małe | **zrobiony** poza P2-4 (stałe kody statusów odłożone); niezacommitowany |
| **F** | P1-5 DOCX; P1-6 OCR; porządki P2 | nie | – | na żądanie danych |

## Etap A – zrobione (2026-11-03)
- `triage.py`: granice słów we wszystkich wzorcach; kolejność: budowlane jednoznaczne (STWiORB, przedmiar, projekt) → role istotne (OPZ, parametry, formularze, zapytanie) → pomijane → słabsze sygnały budowlane (`konserwator`, `bioz`, `rzut`) i reszta. `STOPKA` tylko dla plików `.txt`. Wynik na 216 plikach z `docs/samples`: 0 zmian ról względem poprzedniej wersji (uwaga: paczki ZIP w próbkach nie są rozpakowane, więc to słaby dowód).
- `rules.largest_format`: `findall` po każdym elemencie (`A3/A4`, `format A3`, `SRA3`, `A3+`). Usunięty nieużywany stary `_FORMAT_RE` (zastąpiony nowym).
- `archive.py`: błąd pojedynczego wpisu nie przerywa paczki; licznik zamiast `hash()`; powtórzone ścieżki dostają sufiks i ostrzeżenie; limit `MAX_FILES` sprawdzany przed zapisem na dysk.
- `web.py`: `TrustedHostMiddleware` (domyślnie `127.0.0.1`, `localhost`; dla Tailscale ustaw `TENDER_ALLOWED_HOSTS`, po przecinku); `upload` jako zwykła funkcja (wątek); `logging` do `data/tender.log` z tracebackiem.
- Testy: 62 → 89. Zbiór roboczy po zmianach: 61 zgodnych, 1 `SPRAWDŹ`, 0 fałszywych `ODPUŚCIĆ` (bez zmian względem stanu bazowego; liczone z zapisanych wyników, bez nowych zapytań do modelu).
- **Nie zweryfikowano:** działania w prawdziwej przeglądarce i pod Tailscale (testy tylko przez `TestClient`).

## Etap B – zrobione (2026-11-03)
- `coverage.py`: `Coverage` (nieczytane, czytane niepełnie, pominięte po nazwie, problemy paczek, obcięte, trafienia słów kluczowych) i siatka słów kluczowych. `rules.decide(extraction, coverage)`: ODPUŚĆ przy jakiejkolwiek luce → `SPRAWDŹ` z listą braków; `WPISAĆ` i `SPRAWDŹ` bez zmian. Pominięcie po nazwie samo nie blokuje, blokuje dopiero słowo kluczowe w takim pliku.
- `analyze.plan_prompt`: zwraca prompt i listę obciętych dokumentów oraz nieprzekazanego tekstu. Prompt identyczny bajt w bajt z dawnym (3000 losowych przypadków), więc cache LLM działa.
- `pipeline.run_pipeline(…, ignore=)` jest jedyną ścieżką analizy; `scripts/run_extract.py` używa jej zamiast `collect_documents` + `analyze`. Plik w `output/` = pełny wynik (z `coverage`, `files`, `extraction`); błąd zapisuje `{"error": …}`. `evaluate.py` liczy `decide(extraction, coverage)`, błędy liczy osobno (`bledy`).
- Testy: 89 → 111 (`tests/test_coverage.py`: każda przyczyna osobno, `WPISAĆ` bez zmian, słowa kluczowe, obcięcie, cała ścieżka).
- **Wynik zbioru roboczego po B** (przebieg w całości z cache, 0 zapytań do modelu): 57 zgodnych, 4 `SPRAWDŹ`, 0 fałszywych `ODPUŚĆ`, 0 fałszywych `WPISAĆ`, 1 błąd (było: 61 zgodnych, 1 `SPRAWDŹ`).
  - `odrzucone/1`: znany `SPRAWDŹ` (rozbite specyfikacje).
  - `odrzucone/8`: nowy; `Załącznik nr 5 - wzór wykazu usług.docx` (pominięty po nazwie) wymienia serwery i macierze jako przykłady doświadczenia wykonawcy. Trafienie uzasadnione, to koszt siatki.
  - `odrzucone/9`, `/14`: nowe; pojedyncze strony PDF, na których OCR nic nie rozpoznał (`Przeczytano niepełnie`). Do decyzji, czy takie strony (puste/graficzne) mają blokować ODPUŚĆ.
  - `odrzucone/15`: błąd `PipelineError`. Jedyny dokument (`oswiadczenie_o_gwarancji.pdf`) jest pominięty po nazwie, więc do modelu nie trafia nic. Dawny `run_extract.py` wysyłał pusty prompt i dostawał `ODPUŚĆ` (właśnie ta rozbieżność ze ścieżką aplikacji, którą opisał audyt P1-1). Aplikacja zgłaszała tu błąd już wcześniej.
  - Samo słowo „komputer” w siatce dawało szum (`odrzucone/6`: warunki udziału, grupa kapitalowa), więc zawężono je do fraz (komputer stacjonarny/przenośny/osobisty, zestaw/jednostka komputerowa, all in one).
- **Nie zrobione:** ostrzeżenia modelu w `warnings` (sprzeczne ilości, brakujące dokumenty) nie wpływają na werdykt, bo to tekst swobodny; do rozważenia osobno. Test kontraktowy „skrypt = aplikacja” sprowadza się do tego, że obie wołają tę samą `run_pipeline`.

## Etap C – kod zrobiony, regresja częściowa (2026-11-03)
- `extract.Extraction.located_text`: do modelu trafiają nagłówki segmentów (`--- arkusz: Część 2 ---`, `--- s. 4 ---`); segmenty „dokument”/„tekst” bez nagłówka. `Extraction.text` (triaż, siatka słów kluczowych) bez zmian.
- `analyze.SYSTEM`, reguła 4: objaśnienie znaczników i informacja, że nazwa arkusza może wskazywać część. **To zmiana promptu: cache LLM unieważniony dla wszystkich przetargów.**
- `pipeline`: dokumenty w prompcie według ról (formularz cenowy, OPZ, parametry, zapytanie, ofertowy, SWZ, umowa, ogłoszenie, nieznane); `prompt_version` (8 znaków SHA z promptu + schematu + modelu) w wyniku. Obecna wersja: `6445010d`.
- Testy: 111 → 117 (`tests/test_prompt_inputs.py`).
- **Regresja tylko na 20 próbkach** (decyzja użytkownika: oszczędzanie limitów Gemini): odrzucone 1, 2, 3, 5, 8, 10, 12, 16, 19, 20; wpisane 3, 7, 14, 17, 19, 36, 37, 38, 39, 40. Pominięte m.in. `wpisane/4` (136 tys. tokenów). Wynik: **10/10 wpisanych → `WPISAĆ` (0 fałszywych `ODPUŚĆ`)**; odrzucone: 8 × `ODPUŚĆ`, 2 × `SPRAWDŹ` (`odrzucone/1` znany, `odrzucone/8` z siatki słów kluczowych, oba jak po etapie B); 0 błędów API. Wynik policzony ręcznie z plików, bo `evaluate.py` nie mógł zostać uruchomiony (powłoka zwracała `Stream closed`); werdykty w plikach pochodzą z `run_pipeline`.
- `wpisane/39`: pozycje poprawnie w częściach I (10 szt. Dell) i II (1 szt. Apple). Przypadek z aplikacji (sam XLSX z dwoma arkuszami) **nie został odtworzony**, więc poprawy dzięki nagłówkom arkuszy nie potwierdzam; sprawdzono tylko, że regresji nie ma.
- `wpisane/40`: UPS to teraz `INNE`, serwer backup `SERWER_NAS` w części 2. UPS jako `SERWER_NAS` z aplikacji nie pojawił się w tym przebiegu, więc nie wiadomo, czy to efekt zmiany, czy niedeterminizm modelu; ryzyko zostaje do etapu D (P1-3).
- **Do zrobienia:** pełna regresja 62 próbek (zbiór roboczy ma w cache stary prompt, więc koszt jak w pułapce 15), zanim zmiana będzie uznana za zweryfikowaną na całym zbiorze.

## Decyzje po etapie C (2026-11-03)
- **`odrzucone/15` wyłączone ze zbioru roboczego** (decyzja użytkownika): jedyny dokument to oświadczenie o gwarancji, a w dokumentacji zamówienia były 4 tablety, więc próbka nie nadaje się do ewaluacji. Folder przeniesiony (nie skasowany; `docs/samples` jest poza gitem) do `docs/samples/_wykluczone/odrzucone_15`. Pytanie o zachowanie systemu bez żadnego dokumentu do analizy (błąd czy `SPRAWDŹ`) **pozostaje otwarte**; dziś zostaje błąd `PipelineError`, co jest zgodne z aplikacją.
- **Puste strony PDF nie są luką w pokryciu** (`extract._is_blank`: strona bez tekstu i z mniej niż 0,02% ciemnych pikseli przy 100 dpi, bez OCR i bez ostrzeżenia). Strona z jakąkolwiek treścią, której OCR nie odczytał, nadal blokuje `ODPUŚĆ`. Podstawa: obejrzano strony z `odrzucone/9` (s. 8 i 14: zeskanowane puste kartki ze śladami skanera) i `odrzucone/14` (s. 4: pusta). Po zmianie obie próbki mają pełne pokrycie (sprawdzone bez modelu: `collect_documents` + `build_coverage`). Testy: 117 → 119 (`tests/test_pdf_blank.py`). **Wynik werdyktów tych dwóch próbek z modelem nie jest jeszcze przeliczony** (nie były w regresji 20 próbek; wymagają zapytań do Gemini).

## Etap D i pełna regresja – zrobione (2026-11-03)
- `rules.py`:
  - **Sanity check kategorii (P1-3).** Pozycja z kategorii o progu 1 szt. (serwer, NAS, macierz, CPS, ploter), której **nazwa** wskazuje na sprzęt pomocniczy (UPS, zasilacz awaryjny, akumulator, przełącznik, router, firewall, UTM, agregat; na początku nazwy także szafa, listwa, dysk, karta, moduł, pamięć), nie kwalifikuje sama i nie wchodzi do sum, tylko daje wątpliwość „Podejrzana kategoria”. Sprawdzana jest tylko nazwa, bo opis prawdziwego serwera wymienia dyski, karty i zasilacze. Pierwsza wersja wzorca łapała „szafie” w „NAS do montażu w szafie rack” (`wpisane/24`), więc szafa/listwa/dysk/karta działają tylko na początku nazwy.
  - **Walidacja odpowiedzi modelu (P1-4).** Nieznana kategoria, pozycja bez kategorii, niepoprawny format pozycji, brak listy `items` lub nieczytelna/ujemna ilość dają `SPRAWDŹ` z powodem, nigdy wyjątek ani cichy `ODPUŚĆ`. Pusta lista `items` pozostaje poprawnym `ODPUŚĆ`; brak klucza `items` to dziś `SPRAWDŹ` (dawniej `ODPUŚĆ`). Pozycja niepoprawna nie blokuje poprawnego `WPISAĆ`.
  - **Numery części (P1-4)**: `normalize_part` („Część 1”, „CZĘŚĆ I”, „II”, „Zadanie nr 3” → „1”, „1”, „2”, „3”; nierozpoznany tekst bez zmian), używane w regułach i w `display_items`. Surowa odpowiedź modelu w `extraction` zostaje bez zmian.
  - Normalizacja tekstu zunifikowana z `triage.normalize` (wcześniej `rules._norm` gubił „ł”; dotyczy też kluczy grupowania specyfikacji).
- Testy: 119 → 169 (`tests/test_rules_validation.py`).
- **Pełna regresja 61 próbek** (po zmianach etapów C i D; 0 błędów API, 41 próbek poszło do Gemini, reszta z cache): **57 zgodnych, 4 `SPRAWDŹ`, 0 fałszywych `ODPUŚĆ`, 0 fałszywych `WPISAĆ`, 0 błędów.** Wszystkie 40 wpisanych → `WPISAĆ`, `niepewne/1` → `SPRAWDŹ`, 16 z 20 odrzuconych → `ODPUŚĆ` (w tym `odrzucone/9` i `/14` po regule pustych stron).
  - 4 × `SPRAWDŹ` w odrzuconych: `odrzucone/1` (rozbite specyfikacje, znany), `/8` (siatka słów kluczowych: wzór wykazu usług wymienia serwery i macierze), `/11` i `/13` (nowe: model zwrócił `quantity: null` dla komputera przemysłowego i MFP; reguła „nieznana ilość”, nie etap D). Nie ustalono, czy to skutek zmiany promptu w etapie C, czy niedeterminizm modelu.
  - Odsetek `SPRAWDŹ` w całym zbiorze: 5/61 (z `niepewne/1`).
- Reguły D nie zmieniły żadnego werdyktu na zapisanych odpowiedziach modelu z etapu B (sprawdzone na wszystkich 61).
- **Otwarte:** `odrzucone/11` i `/13` (czy zmiana promptu pogorszyła odczyt ilości; do obserwacji przy kolejnych przebiegach); zachowanie systemu bez żadnego dokumentu do analizy (błąd czy `SPRAWDŹ`).

## Etap E – zrobiony (2026-11-03), bez stałych kodów statusów
Uwaga o tempie użycia (użytkownik): regresja „naparza” plik za plikiem, czyli jest testem obciążeniowym limitów API, a realny ruch będzie wolniejszy; dlatego P1-8 sprowadzono do minimum, a test stabilności robi się na małej, jawnie wybranej próbce.
- **Cache LLM (P1-7):** zapis atomowy (plik tymczasowy + `os.replace`); uszkodzony plik cache = brak trafienia (naprawia się sam); `bypass_cache` pomija i odczyt, i zapis (nie rusza wpisów, na których opierają się regresje). `get_provider(model, bypass_cache=False)`, `run_extract.py --no-cache`, API: `POST /api/tenders/{id}/rerun?fresh=1`.
- **Test stabilności:** `scripts/stability.py odrzucone/11 … [-n 3] [--sleep S]`, przetargi podaje się jawnie (każde uruchomienie to zapytanie do modelu), przerywa po 3 błędach API z rzędu; wypisuje rozkład werdyktów i odsetek stabilnych przetargów (cel ≥ 95%).
- **Komunikaty o ponowieniach (P1-8, minimum):** klient Gemini zgłasza do dziennika etapów „Limit lub błąd API (HTTP 429), ponawiam za 40 s (próba 2/6)”; nagłówek `Retry-After` jest respektowany (do 120 s). Nie zrobiono łącznego limitu czasu na wywołanie.
- **Baza (P1-12):** `PRAGMA user_version` i lista migracji (`store.MIGRATIONS`); wersja 2 dodaje `prompt_version` i `exported_at`. Przed migracją istniejącej bazy powstaje kopia `tenders.sqlite.bak-v<wersja>-<data>` obok pliku (API `backup` SQLite); migracja w jednej transakcji z wycofaniem przy błędzie. **Pierwsze uruchomienie aplikacji (lub `export_decisions.py`) po aktualizacji zmigruje prawdziwą bazę `data/tenders.sqlite`** (z kopią); nie uruchamiano tego na prawdziwych danych.
- **Tryb ślepy (pilotaż w trybie cienia):** `TENDER_BLIND=1` (albo `create_app(blind=True)`) ukrywa werdykt, uzasadnienie i `main_reason` do czasu zapisania decyzji człowieka; pozycje zostają widoczne; po zapisaniu decyzji werdykt się odsłania, po jej cofnięciu znów znika; interfejs pokazuje „ukryty” i odsłania werdykt po zapisie. Domyślnie wyłączony. **Interfejs sprawdzono tylko składniowo (`node --check`), nie w przeglądarce.**
- **Eksport decyzji:** `scripts/export_decisions.py [--apply]`, domyślnie tylko plan; WPISAĆ → `holdout/wpisane`, ODPUŚCIĆ → `odrzucone`, SPRAWDŹ → `niepewne`; kopiuje wgrane pliki, powód i werdykt systemu zapisuje w `notatka.txt` (pasuje do filtra notatek, nie trafia do modelu), oznacza `exported_at`; decyzje różniące się od systemu wyróżnione i na początku listy; nie nadpisuje istniejących próbek.
- Interfejs: komunikat dla `przerwane` wskazuje przycisk „Ponów”.
- Testy: 169 → 197 (`test_llm.py`, `test_store_migrations.py`, `test_scripts.py`, rozszerzony `test_pipeline_web.py`).
- **Pierwszy test stabilności** (3 przetargi × 3 uruchomienia bez cache, 9 zapytań, 0 błędów API): `wpisane/40` stabilny (3 × `WPISAĆ`); `odrzucone/13` 3 × `ODPUŚĆ` (w regresji miało `SPRAWDŹ`); **`odrzucone/11` niestabilny: `SPRAWDŹ`, `ODPUŚĆ`, `SPRAWDŹ`**. Stabilne 2/3 przetargów; próba za mała, żeby oceniać kryterium ≥ 95%. Niestabilność dotyczy granicy `ODPUŚĆ`/`SPRAWDŹ` przy nieznanej ilości (model raz podaje ilość, raz `null`), a w tych przypadkach błąd poszedł w bezpieczną stronę; ta sama niestabilność mogłaby jednak odpuścić przetarg, który należy sprawdzić.
- **Odłożone:** stałe kody statusów zamiast polskich napisów w bazie/API/UI (P2-4; wymaga migracji danych i zmian we froncie), retencja wgranych plików (dopiero po eksporcie decyzji), łączny limit czasu wywołania modelu.

## Poprawki po pierwszych ręcznych testach aplikacji (2026-11-04)
- **Plik `.doc` nieczytelny w aplikacji** („nie znaleziono żadnego czytelnego dokumentu”): `antiword` jest w PATH tylko w Git Bashu. `extract._find_antiword`: `ANTIWORD_CMD` → PATH → `…\Git\mingw64\bin\antiword.exe`. Sprawdzone na pliku użytkownika (`Załącznik Nr 2 do SIWZ (1).doc`, 24 tys. znaków, rola OPZ) z procesu bez PATH Git Basha. Komunikat `PipelineError` wymienia teraz pliki nieczytane lub pominięte po nazwie wraz z powodem.
- **Wyciek werdyktu w trybie ślepym:** dziennik etapów (interfejs i SSE) zapisywał `Gotowe: WPISAĆ`, a ostrzeżenie o pokryciu wspominało o blokadzie `ODPUŚĆ`. W trybie ślepym dziennik mówi tylko „Gotowe”, ostrzeżenie jest neutralne. Zgłoszona etykieta w panelu po analizie wskazuje jednak, że aplikacja była uruchomiona **bez** trybu ślepego (panel ukrywa ją, gdy tryb działa); tryb włącza `uruchom.bat slepy` albo `TENDER_BLIND=1`.
- **Widoczny tryb pracy:** `GET /api/mode` i znacznik w nagłówku strony („tryb ślepy: werdykt ukryty” / „werdykt widoczny”).
- Testy: 197 → 204.

## Eksport decyzji z poziomu aplikacji (2026-11-04, na prośbę użytkownika)
Cel: ocena i zbieranie próbek bez ręcznych folderów i bez terminala: wgrywa plik, klika WPISAĆ/SPRAWDŹ/ODPUŚĆ, pisze notatkę, klika „Wyeksportuj”.
- Logika przeniesiona z `scripts/export_decisions.py` do `src/tender_explorer/export.py` (jedno źródło prawdy; skrypt zostaje jako cienka nakładka).
- API: `GET /api/export` (podgląd), `POST /api/export` (wykonanie, pod blokadą; 409 przy kolizji z istniejącą próbką). Przycisk „Wyeksportuj ocenione do próbek (N)” na liście: pokazuje plan (przetarg → folder, „różni się od systemu”, „bez notatki”), prosi o potwierdzenie, po eksporcie podaje foldery.
- Wieloliniowa notatka (`textarea`, do 20 tys. znaków) zastąpiła jednolinijkowe pole; karta „Twoja decyzja i notatka” jest dostępna także dla przetargów po błędzie analizy (np. plik, którego system nie odczytał) i dla przerwanych; oznaczenie „✔ wyeksportowano” na liście i w szczegółach.
- Eksport pomija przetargi w trakcie przetwarzania, nie nadpisuje istniejących próbek (numeracja od najwyższego istniejącego), przy błędzie kopiowania sprząta połowiczną próbkę; ponowny eksport niczego nie duplikuje. Decyzja zmieniona po eksporcie nie eksportuje się ponownie.
- `notatka.txt`: nazwa pasuje do filtra notatek (model jej nie czyta); zawiera notatkę, decyzję, werdykt systemu i wersję promptu.
- Testy: 204 → 211. **Interfejs (przycisk, okno potwierdzenia, textarea) sprawdzono tylko składniowo (`node --check`) i testami API, nie w przeglądarce.** Eksport nie był uruchamiany na prawdziwej bazie.

## Kryteria ukończenia etapów B–F
- B: każda przyczyna braku pokrycia (nieczytany plik, pominięty przez triaż, obcięty prompt, problem z archiwum) osobno zamienia `ODPUŚCIĆ` na `SPRAWDŹ`, nie zmienia `WPISAĆ`; skrypt i aplikacja dają ten sam wynik dla tego samego wejścia (test kontraktowy).
- C: XLSX z dwoma arkuszami → nazwa arkusza widoczna w tekście dla modelu; zbiór roboczy bez fałszywych `ODPUŚCIĆ`; wynik zapisany w HANDOFF.
- D: UPS jako `SERWER_NAS` daje wątpliwość, a nie kwalifikację; odpowiedź modelu niezgodna ze schematem daje `SPRAWDŹ`, nie wyjątek.
- E: 3 uruchomienia tego samego przetargu z `bypass_cache` dają rozkład werdyktów; migracja bazy robi kopię przed zmianą.
