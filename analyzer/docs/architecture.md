# Tender Explorer – dokumentacja projektowa i architektura

Status (2026-11-01): **prototyp CLI działa** (etapy 1–3 w wersji podstawowej, trwa etap 4 „poligon"). Szczegóły stanu i instrukcje dla kolejnych sesji: `HANDOFF.md`. Diagram: `architecture-diagram.html`. Opis problemu: `description.md`.

Dokument opisuje architekturę docelową. Rzeczywiste odstępstwa od niej w obecnej implementacji są wyliczone w `HANDOFF.md`.

## 1. Cel

Użytkownik wrzuca dokumentację przetargową (pliki lub paczki), a system:

1. rozstrzyga, **czy przetarg jest do wpisania do raportu**, czy można go odpuścić,
2. wypisuje **zamawiane pozycje** (kategoria, ilość, część przetargu) wraz z **cytatami ze źródła**,
3. podaje **rodzaj postępowania** i **formę nabycia**.

Decyzję końcową zawsze podejmuje człowiek. System ma skrócić czytanie, a nie je zastąpić. W okresie testów każdy wynik jest dodatkowo sprawdzany „na oko".

Poza zakresem: odwzorowanie finalnego raportu (53 kolumny) i wprowadzanie danych do firmowej aplikacji.

## 2. Reguły domenowe

### 2.1 Kategorie i progi
| Próg | Kategorie |
|---|---|
| od 1 szt. | serwer, macierz dyskowa, serwer NAS, drukarka/MFP/skaner **A3**, ploter, skaner wielkoformatowy, usługi serwisowe urządzeń drukujących i systemów wydruku (PES) – kompletne, tj. z przeglądami, konserwacją, naprawami i dostawą materiałów eksploatacyjnych (jeśli przetarg mówi o „kompletnej obsłudze", ale nie wymienia czynności → `SPRAWDŹ`), centralny system druku (CPS) |
| od 10 szt. | komputer PC, laptop, komputer All-in-One, tablet, smartfon, monitor, drukarka 3D, drukarka/MFP/skaner/kopiarka **A4**, Microsoft Office / 365 (musi zawierać arkusz kalkulacyjny i edytor tekstu) |
| ignorowane | peryferia (urządzenia wskazujące), akcesoria, przełączniki, sprzęt sieciowy itp. |

### 2.2 Format urządzeń drukujących
Bierzemy **największy format wymieniony w specyfikacji**. Są parametry dla A3 (np. szybkość druku A3) → A3. Wspomniano tylko A4 → A4. Brak informacji o formacie → A4.

### 2.3 Przetargi dzielone na części
- Części o **różnych specyfikacjach** oceniamy osobno: próg musi być spełniony w obrębie jednej specyfikacji.
- Części o **identycznej specyfikacji** sumujemy (np. 10 części po 1 laptopie X = 10 szt.).
- Dwie specyfikacje uznajemy za identyczne po porównaniu parametrów (nie po nazwach). Model nadaje każdej pozycji etykietę `spec_group` (ta sama etykieta = to samo urządzenie o tych samych parametrach, także w różnych częściach), a reguły sumują po etykiecie. Gdy etykiety brakuje albo pewność jest niska, działa zabezpieczenie: suma w kategorii przekraczająca próg, ale rozbita na różne opisy → `SPRAWDŹ`.

### 2.4 Rodzaj postępowania
`przetarg` (SWZ, ezamowienia/TED) · `zapytanie ofertowe` · `zapytanie o informację cenową` (szacowanie wartości zamówienia, RFI) · `inne/nieznane`.
Zapytania o informację cenową są wysyłane mailowo do szefa, więc **ocenia się je tymi samymi regułami produktowymi**, a rodzaj postępowania jest osobnym polem wyniku.

### 2.5 Forma nabycia
`zakup` (domyślnie, gdy dokumentacja nie mówi inaczej) · `dzierżawa` · `najem` · `leasing` · `inna` · `niejasne`. To **parametr informacyjny**, który nie zmienia werdyktu. System tylko go podaje.

### 2.5a Wyjątki sprzętowe, prawo opcji, konflikty ilości
- **Wyjątki sprzętowe (nie nasze, choć wyglądają podobnie):** ploter tnący, grawerujący i laserowy, drukarka etykiet (etykieciarka), skaner i czytnik kodów kreskowych. Model oznacza je `INNE` (reguła 12 promptu), a `rules.EXCLUDED_DEVICE_PATTERNS` (wzorce po nazwie pozycji) łapie je, gdy model się pomyli; lista jest do rozbudowy. Zwykła drukarka laserowa i skaner dokumentów nie są wyjątkami. Ploter tnąco-drukujący → `SPRAWDŹ`.
- **Drukarka 3D** (`DRUKARKA_3D`): próg 10 szt., nie sumuje się ze zwykłymi drukarkami.
- **Prawo opcji:** pozycje opcjonalne (`option_right`) nie liczą się do progu, ale są pokazane w uzasadnieniu i tabeli pozycji z dopiskiem. Ryzyko: błędne oznaczenie zwykłej pozycji jako opcji daje fałszywe `ODPUŚĆ`, więc dopisek i cytat służą do kontroli.
- **Office / Microsoft 365** w planach E1, E3, E5 (także Business Standard/Premium, Apps) to oprogramowanie biurowe; Project, Visio, Teams Rooms i Power BI to `INNE`.
- **Sprzeczne ilości** w dokumentacji (np. OPZ vs formularz cenowy): model wypełnia `quantity_conflict` (w `quantity` najniższa ilość). Pozycja z konfliktem → minimum `SPRAWDŹ`, z opisem konfliktu w uzasadnieniu i w tabeli pozycji.
- **Pokrycie a formularze:** pliki o nazwie oświadczenia/RODO/ESPD/JEDZ (`triage.is_boilerplate_name`) nie blokują `ODPUŚĆ` nieczytelnością, a ich słowo kluczowe blokuje tylko z liczbą obok i tylko gdy model nie znalazł w przetargu pozycji tej kategorii (`coverage.KEYWORD_CATEGORIES`). Kompromis: formularz z inną ilością niż OPZ tej drogą nie zablokuje.

### 2.6 Werdykty
| Werdykt | Znaczenie |
|---|---|
| `WPISAĆ` | co najmniej jedna pozycja spełnia progi, pewność wysoka |
| `ODPUŚCIĆ` | żadna pozycja nie spełnia progów, pewność wysoka |
| `SPRAWDŹ` | niepewna kategoria, ilość graniczna lub niejasna, brak kluczowych plików, sprzeczności, nieczytelne skany, błędy przetwarzania |

Zasada nadrzędna: **pominięcie przetargu jest gorsze niż nadmiarowe „sprawdź"**. Odpuszczamy tylko przy dobrych podstawach.

## 3. Architektura wysokiego poziomu

```
 wejście (pliki / paczki)
        │
 [1] Rozpakowanie ─────────► drzewo plików (rekurencyjnie, z limitami)
        │
 [2] Ekstrakcja tekstu ────► tekst + lokalizacja (plik, strona/arkusz)
        │   └─ OCR dla stron bez warstwy tekstowej
        │
 [3] Triaż plików ─────────► rola każdego pliku (SWZ, OPZ, formularz…, pomijany)
        │   └─ mapa załączników z SWZ
        │
 [4] Ekstrakcja przez LLM ─► pozycje, rodzaj postępowania, forma nabycia (JSON + cytaty)
        │
 [5] Reguły w kodzie ──────► grupowanie części, format A3/A4, progi, werdykt
        │
 [6] Wynik + zapis ────────► CLI/raport → później UI w przeglądarce
```

Zasada podziału: **LLM wyciąga fakty i ocenia znaczenie, a kod stosuje reguły**. Progi, sumowanie części i werdykt są deterministyczne i testowalne, a nie ukryte w prompcie.

## 4. Komponenty

### 4.1 Rozpakowanie (`archive`)
- ZIP (stdlib); 7z i RAR jako opcja po stronie narzędzi zewnętrznych (patrz §9).
- Rekurencyjnie, z limitami: głębokość, liczba plików, łączny rozmiar po rozpakowaniu, ochrona przed zip-bombą i ścieżkami typu `../`.
- Poprawne nazwy w polskim kodowaniu (zip ze starymi nazwami CP852/CP1250).
- Pliki-stopki serwisów (`uwaga.txt`) oraz obrazy pomocnicze (zdjęcia) są oznaczane i traktowane jako małowartościowe.

### 4.2 Ekstrakcja tekstu (`extract`)
| Format | Metoda |
|---|---|
| PDF z tekstem | PyMuPDF |
| PDF skanowany / strony bez tekstu | OCR (§4.3) |
| DOCX | python-docx (akapity **i tabele**, w kolejności dokumentu) |
| XLSX | openpyxl (arkusze, komórki, scalone) |
| DOC | zewnętrzny konwerter (antiword / LibreOffice), do ustalenia |
| TXT | wykrywanie kodowania (UTF-8, CP1250) |

Wynik każdej ekstrakcji to tekst z **lokalizatorami** (plik, strona lub arkusz), aby cytaty można było odnaleźć w źródle. Błąd w jednym pliku nie przerywa przetwarzania całego przetargu. Jest zapisywany i podnosi werdykt do `SPRAWDŹ`.

### 4.3 OCR (`ocr`)
Skany są częste (zwłaszcza zapytania ofertowe z gmin i ośrodków). Decyzja o strategii: **dwie ścieżki za jednym interfejsem**:
- **Lokalny OCR (Tesseract z językiem polskim)**: tanio i szybko, ale wymaga instalacji programu systemowego.
- **Model wizyjny**: strony skanów jako obrazy przekazywane modelowi; bez dodatkowych zależności, lepsze dla tabel, droższe przy dużych plikach.

Domyślnie: wykrywamy strony bez warstwy tekstowej, wykonujemy lokalny OCR, a model wizyjny jest zapasem dla stron o niskiej jakości OCR. Wybór potwierdzamy na prawdziwych skanach z `samples`.

### 4.4 Triaż plików (`triage`)
Cel: nie wysyłać do modelu całej dokumentacji (czasem setki MB; oświadczenia, JEDZ i RODO to szum).

1. **Mapa załączników z SWZ/SIWZ**: znajdujemy SWZ, a model (jedno krótkie wywołanie na spisie treści) zwraca „załącznik nr N → rola". Dopasowujemy ją do plików po numerze w nazwie i po nagłówku w treści.
2. **Role plików**: SWZ, OPZ, formularz cenowy / asortymentowy, formularz ofertowy, wzór umowy, zapytanie ofertowe, ogłoszenie, wyjaśnienia/modyfikacje, **pomijane** (oświadczenia, JEDZ/ESPD, RODO, wykazy, pełnomocnictwa, zobowiązania podmiotów trzecich itd.).
3. **Plan awaryjny**: gdy brak mapy lub nic nie pasuje, klasyfikujemy po nazwie i początku treści. Plik uznajemy za nieistotny tylko wtedy, gdy mamy pewność.
4. **Dokumentacje budowlane / mieszane**: zamiast całych plików wybieramy fragmenty z kontekstem (słowa kluczowe: serwer, laptop, drukarka, licencja…) i dopiero je wysyłamy.
5. Wynik triażu jest widoczny dla użytkownika: które pliki użyto, które pominięto i dlaczego.

### 4.5 Ekstrakcja przez LLM (`llm`)
Wywołania ze strukturalnym wyjściem (JSON zgodny ze schematem), osobno dla:
- **mapy załączników** (krótkie, tanie),
- **pozycji zamówienia** (na plik lub porcję),
- **metadanych przetargu** (rodzaj postępowania, forma nabycia, podział na części).

Wymagania dla promptów:
- Pozycje mają być wyciągane także „między wierszami" (opis słowny, ilości wynikające z kontekstu, np. „po 1 szt. na każdą z 12 pracowni").
- Kategoria wynika z **parametrów, nie z samej nazwy** (macierz vs serwer: dyski hot-swap, kontrolery, RAID, iSCSI/FC → macierz; CPU, RAM, OS → serwer).
- Dla każdego ustalenia: cytat, lokalizacja, **pewność** i krótkie uzasadnienie.
- Jawne instrukcje, co jest ignorowane (peryferia, sieć, akcesoria).

Model i dostawca konfigurowalne (zmienna środowiskowa), klucz API poza repozytorium. Nazwa modelu nie jest zaszyta w kodzie.

### 4.6 Reguły (`rules`)
Czysty kod bez wywołań sieciowych, w pełni pokryty testami jednostkowymi:
- normalizacja kategorii,
- określenie formatu A3/A4 (§2.2),
- grupowanie części po specyfikacji i sumowanie (§2.3),
- porównanie z progami (§2.1),
- wyznaczenie werdyktu i powodów (§2.6), w tym degradacja do `SPRAWDŹ` przy niskiej pewności, graniczności, brakach i sprzecznościach.

### 4.7 Interfejs
**Etap 1: CLI** (folder/paczka → raport tekstowy i JSON).
**Etap 2: aplikacja w przeglądarce** (przeciągnij i upuść, postęp, lista pozycji z cytatami, werdykt i powody, podgląd użytych i pominiętych plików, historia przetargów). Backend (Python/FastAPI) uruchamiany lokalnie lub na małym serwerze. Aplikacja desktopowa nie daje tu przewagi.

## 5. Model danych wyniku (szkic)

```json
{
  "tender_id": "…",
  "procedure_type": "przetarg | zapytanie_ofertowe | zapytanie_o_informacje_cenowa | nieznane",
  "acquisition_form": "zakup | dzierżawa | najem | leasing | inna | niejasne",
  "verdict": "WPISAĆ | ODPUŚCIĆ | SPRAWDŹ",
  "reasons": ["…"],
  "items": [
    {
      "category": "laptop",
      "quantity": 12,
      "part": "2",
      "format": null,
      "spec_summary": "…",
      "confidence": 0.9,
      "evidence": [{"file": "…", "location": "s. 4", "quote": "…"}],
      "meets_threshold": true
    }
  ],
  "files": [{"name": "…", "role": "OPZ", "used": true, "ocr": false, "note": null}],
  "warnings": ["…"]
}
```

## 6. Obsługa dużych i trudnych danych
- Przetwarzanie w tle z postępem (duże paczki, OCR).
- Cache wyników ekstrakcji i wywołań LLM (powtórne uruchomienie tego samego przetargu nic nie kosztuje).
- Limity rozmiaru i czasu oraz czytelne komunikaty o pominięciu (np. pliki CAD, wielkie zdjęcia).
- Zdjęcia i rysunki (JPG itp.) domyślnie pomijane. OCR tylko dla dokumentów, nie dla fotografii.
- Zmiany w trakcie postępowania (modyfikacje SWZ, wyjaśnienia): wykrywamy po nazwach i treści, oznaczamy i podnosimy do `SPRAWDŹ`. Pełne rozstrzyganie jest poza pierwszą wersją.

## 7. Bezpieczeństwo i dane
- Dokumentacja jest publiczna, więc wysyłanie jej do zewnętrznego LLM jest akceptowane (potwierdzone przez użytkownika).
- Klucze API tylko ze zmiennych środowiskowych, nigdy w repozytorium.
- Pliki wejściowe traktujemy jako niezaufane: bezpieczne rozpakowywanie, limity, brak wykonywania zawartości (makra w DOC/XLSX nie są uruchamiane).
- Rozmiary i liczba plików ograniczone konfiguracją.
- Przykładowe dokumenty (`docs/samples`) zostają poza repozytorium (`.gitignore`).

## 8. Testowanie i ewaluacja
- **Testy jednostkowe** reguł (progi, A3/A4, sumowanie części, forma nabycia) i rozpakowywania (zip-bomba, zagnieżdżenia, kodowania).
- **Testy ekstrakcji** na próbkach z `docs/samples` (czy tekst i tabele są czytelne, czy skany przechodzą OCR).
- **Ewaluacja end-to-end**: `docs/samples/wpisane` i `docs/samples/odrzucone` to zbiór z prawdziwymi etykietami. Metryki: odsetek zgodnych werdyktów, przede wszystkim **liczba fałszywych `ODPUŚCIĆ`** (cel: zero), oraz odsetek `SPRAWDŹ` (im niższy, tym lepiej, ale kosztem nie bezpieczeństwa).
- Każdy przypadek, w którym narzeczona się nie zgadza z systemem, trafia do zbioru testowego.
- Oznaczenia „wpisane/odrzucone" mówią tylko o werdykcie. Dla każdego przykładu warto dopisać powód (np. „10 laptopów w części 2"), żeby sprawdzać też uzasadnienie.

## 9. Technologia i środowisko
- Python (wirtualne środowisko w `.venv`), CLI, później FastAPI + prosty frontend.
- Biblioteki: PyMuPDF, python-docx, openpyxl, pytest. Dostawca LLM (Gemini) przez REST z biblioteki standardowej, bez SDK.
- **Decyzje podjęte (2026-11-01):**
  - OCR: lokalny Tesseract z polskim modelem (`tessdata/` w projekcie). Model wizyjny jako opcja na później, jeśli OCR okaże się niewystarczający.
  - DOC: `antiword` na czas rozwoju. Docelowo przenośne rozwiązanie w obrazie kontenera.
  - 7z/RAR: na razie tylko ZIP (`py7zr` nie instaluje się na Pythonie 3.15). Do dołożenia przy wdrożeniu w kontenerze.
  - LLM: Gemini z darmowego planu, wymienialny dostawca (`llm.py`), model wybierany zmienną `GEMINI_MODEL`.

## 9a. Wdrożenie i koszty

- **Testy:** aplikacja działa lokalnie na komputerze autora, zdalny dostęp przez Tailscale (lub Cloudflare Tunnel), koszt 0 zł.
- **Docelowo:** jeden kontener Dockera na tanim VPS (rzędu 4–6 € miesięcznie) z reverse proxy i HTTPS (np. Caddy). Narzędzia systemowe (Tesseract z językiem polskim, konwerter DOC, obsługa 7z/RAR) instalowane raz w obrazie kontenera.
- **Wymagane przy dostępie z internetu:** uwierzytelnianie (1–2 użytkowników), limity uploadu, klucz API tylko w zmiennych środowiskowych serwera.
- **Przetwarzanie w tle:** zadania z postępem; stan i wyniki w bazie (SQLite), nie w pamięci procesu. Pliki wejściowe usuwane po określonym czasie.
- **Koszty zmienne:** głównie API modelu. Ograniczanie: triaż plików, cache, lokalny OCR jako domyślny, tańszy model do prostych zadań. Koszt na przetarg mierzony i pokazywany w wyniku (do zmierzenia na próbkach).
- **Wpływ na kod:** logika w pakiecie niezależnym od interfejsu, konfiguracja ze zmiennych środowiskowych.
- Ceny i limity hostingów należy zweryfikować przed decyzją.

## 10. Plan etapów
1. **Rozpakowanie i ekstrakcja tekstu** (bez LLM) + podgląd wyniku dla wszystkich próbek. Sprawdzenie OCR.
2. **Triaż plików** (mapa załączników, role, pomijanie).
3. **Ekstrakcja LLM + reguły + werdykt**, ewaluacja na próbkach.
4. **Iteracja nad jakością** na trudnych przypadkach.
5. **Interfejs w przeglądarce**, historia, eksport.
6. **Testy z użytkownikiem** (równoległe porównanie z ręczną pracą).

## 11. Otwarte kwestie
Rozstrzygnięte: zapytania o informację cenową oceniamy tymi samymi regułami (rodzaj postępowania to osobne pole); forma nabycia to tylko parametr; kopiarka i MFP to jedna grupa; oprogramowanie dołączone do urządzenia nie jest osobną pozycją; OCR lokalny; hosting: lokalnie + Tailscale na testy, potem tani VPS.

Otwarte:
1. **Porównywanie specyfikacji** przy sumowaniu części: dziś klucz to znormalizowany `spec_summary` od modelu; rozbieżne opisy kończą się werdyktem `SPRAWDŹ`. Wymaga dopracowania na przykładach.
2. **Sprzeczne ilości** w różnych plikach: proponowane pokazać obie wartości i `SPRAWDŹ` (nie zaimplementowane).
3. **Mapa załączników z SWZ**: wersja regexowa jest zbyt zaszumiona; plan to jedno krótkie wywołanie modelu na spisie załączników (nie zaimplementowane).
4. **Przetargi w jednym dużym PDF-ie** z załącznikami w środku (np. `wpisane/1`, `wpisane/2`) oraz dokumentacja budowlana: potrzebne dzielenie na sekcje lub wyszukiwanie fragmentów (nie zaimplementowane).
5. **Niedeterminizm modelu**: ta sama treść może dać nieco inny wynik (np. najem vs dzierżawa). Cache łagodzi problem tylko dla identycznego wejścia.
6. **Koszt na przetarg** i limity darmowego planu: do zmierzenia na większej liczbie przykładów.
7. **7z/RAR** i przenośna konwersja DOC przed wdrożeniem.
