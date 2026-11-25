# Wdrożenie analizy na projekt testowy (`tenders-test-b5bb3`)

Stan: instrukcja do wykonania przez właściciela projektu. Nic z tego nie zostało wdrożone. **Tylko projekt testowy**:
produkcji (`tendersted`) nie dotykamy, dopóki nie przejdzie bramka etapu 2 z planu integracji i nie ustawimy
sekretu `ORDERS_DATABASE_URL` (patrz notatka o brakującym sekrecie Zamówień).

Przyjęte nazwy (można zmienić, ale wtedy zmień je też w poleceniach):

| Element | Nazwa |
|---|---|
| Projekt | `tenders-test-b5bb3` |
| Region | `europe-central2` (jak Firestore i Functions) |
| Repozytorium obrazów (Artifact Registry) | `te` |
| Usługa Cloud Run | `te-analyzer` |
| Konto usługi silnika | `te-analyzer@tenders-test-b5bb3.iam.gserviceaccount.com` |
| Sekret | `GEMINI_API_KEY` |
| Kubełek wgrań | domyślny kubełek Firebase Storage projektu (nazwa widoczna w kroku A3) |

## A. Sprawdzenie i przygotowanie w konsoli

Wszystko w projekcie `tenders-test-b5bb3` (przełącznik projektu na górze konsoli Google Cloud).

**A1. Plan rozliczeniowy.** Konsola Firebase → ikona koła zębatego → *Usage and billing*. Potrzebny plan Blaze
(Cloud Functions i Cloud Tasks już go wymagają, więc zapewne jest). Bez niego nie powstanie kubełek Storage.
Przy okazji: *Billing → Budgets & alerts* → utwórz budżet np. 5 USD/miesiąc z alertami na 50% i 100% (decyzja
właściciela: alert budżetowy GCP + limity w aplikacji).

**A2. Włączone API.** *APIs & Services → Library*, wyszukaj i sprawdź, że każde jest *Enabled* (jeśli nie, kliknij
*Enable*): Cloud Run Admin API, Artifact Registry API, Secret Manager API, Cloud Storage API,
Cloud Tasks API, Cloud Functions API.

**A3. Firebase Storage.** Konsola Firebase → *Build → Storage*. Jeśli widzisz *Get started*, kliknij je:
tryb produkcyjny reguł, **lokalizacja `europe-central2`** (nie da się jej potem zmienić). Zapisz nazwę kubełka
widoczną u góry listy plików (zwykle `tenders-test-b5bb3.firebasestorage.app` albo `...appspot.com`). Reguły
wdrożymy w kroku D, domyślne reguły zostaną wtedy zastąpione.

**A4. Automatyczne kasowanie wgranych plików (1 dzień).** Konsola Google Cloud → *Cloud Storage → Buckets* →
kubełek z A3 → zakładka *Lifecycle* → *Add a rule*: akcja *Delete object*, warunki *Age: 1 day* oraz
*Name prefix matches: `analysis-uploads/`* → *Create*. Bez tego pliki z dokumentacją zostają w chmurze.

**A5. Sekret z kluczem Gemini.** *Security → Secret Manager → Create secret*: nazwa `GEMINI_API_KEY`, w polu
*Secret value* wklej klucz (nie wysyłaj go nikomu w czacie), reszta domyślnie → *Create secret*.
Alternatywa bez wklejania klucza (PowerShell, czyta go z `analyzer/.env` i nie wypisuje):

```powershell
$key = (Select-String -Path analyzer\.env -Pattern '^GEMINI_API_KEY=(.+)$').Matches[0].Groups[1].Value.Trim()
$key | gcloud secrets create GEMINI_API_KEY --project tenders-test-b5bb3 --replication-policy=automatic --data-file=-
Remove-Variable key
```

**A6. Konto usługi silnika.** *IAM & Admin → Service Accounts → Create service account*: nazwa `te-analyzer`,
*Create and continue*, **bez ról na tym etapie** → *Done*. Potem nadaj dokładnie dwa uprawnienia:
- *Secret Manager* → sekret `GEMINI_API_KEY` → *Permissions* → *Grant access*: konto `te-analyzer`, rola
  *Secret Manager Secret Accessor*.
- *Cloud Storage → Buckets* → kubełek z A3 → *Permissions* → *Grant access*: konto `te-analyzer`, rola
  *Storage Object Viewer*.

Silnik nie ma dostępu do Firestore ani do innych kubełków.

**A7. Repozytorium obrazów.** *Artifact Registry → Create repository*: nazwa `te`, format *Docker*, tryb
*Standard*, region `europe-central2` → *Create*.

## B. Budowa i wysłanie obrazu (z Twojego komputera, Docker już działa)

```powershell
gcloud auth login
gcloud config set project tenders-test-b5bb3
gcloud auth configure-docker europe-central2-docker.pkg.dev

$sha = git rev-parse --short HEAD
$image = "europe-central2-docker.pkg.dev/tenders-test-b5bb3/te/te-analyzer:$sha"
docker build --build-arg TE_BUILD_SHA=$sha -t $image analyzer
docker push $image
```

## C. Wdrożenie usługi Cloud Run

Podmień `NAZWA_KUBEŁKA` na wartość z A3.

```powershell
gcloud run deploy te-analyzer `
  --project tenders-test-b5bb3 --region europe-central2 `
  --image $image `
  --service-account te-analyzer@tenders-test-b5bb3.iam.gserviceaccount.com `
  --no-allow-unauthenticated `
  --concurrency 1 --max-instances 2 --min-instances 0 `
  --memory 2Gi --cpu 1 --timeout 900 `
  --set-secrets GEMINI_API_KEY=GEMINI_API_KEY:latest `
  --set-env-vars "TE_UPLOAD_BUCKET=NAZWA_KUBEŁKA,TE_LLM_MAX_ATTEMPTS=3"
```

Polecenie wypisze adres usługi (`https://te-analyzer-...a.run.app`): będzie to `ANALYZER_URL`.

**Kto może wołać usługę.** Usługa jest prywatna. Funkcje 2. generacji działają na koncie usługi, które widać w
konsoli: *Cloud Run → (funkcja np. `analyzetender`) → Security → Service account* (domyślnie
`<numer projektu>-compute@developer.gserviceaccount.com`). Nadaj mu wywoływanie silnika:

```powershell
gcloud run services add-iam-policy-binding te-analyzer `
  --project tenders-test-b5bb3 --region europe-central2 `
  --member "serviceAccount:KONTO_FUNKCJI" --role roles/run.invoker
```

Kontrola, że usługa żyje i jest zamknięta dla anonimowych:

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" https://ADRES_USLUGI/v1/health            # oczekiwane: 403
curl.exe -s -H "Authorization: Bearer $(gcloud auth print-identity-token)" https://ADRES_USLUGI/v1/health   # oczekiwane: {"status":"ok",...}
```

## D. Funkcje, reguły i front na projekcie testowym

1. W `functions/` utwórz plik `.env.tenders-test-b5bb3` (nie jest w gitcie, jeśli dodasz go do `.gitignore`):

   ```
   ANALYZER_URL=https://ADRES_USLUGI
   ANALYSIS_ENABLED=true
   ANALYSIS_DAILY_LIMIT=10
   QUIET_MINUTES=60
   ```

2. Wdrożenie (ręcznie, tylko na test): `npx firebase deploy --only storage,firestore:rules,functions --project test`.
   Wdrożenie reguł Storage zastępuje domyślne reguły z A3.
3. Front z włączonym przyciskiem analizy: zmienna `REACT_APP_ANALYSIS_ENABLED=true` przy budowie hostingu testowego
   (sprawdź w `.github/workflows/deploy.yml`, skąd bierze zmienne środowiska testowego). **Uwaga:** CI wdraża po
   pushu gałęzi, więc nie pushuj `integracja-analiza`, dopóki nie chcesz wdrożenia na test.

## E. Pierwszy test w chmurze

1. W aplikacji testowej zaloguj się kontem z rolą (nie anonimowo), wybierz dowolny przetarg, *Wgraj pliki*.
2. Oczekiwany przebieg: plakietka „Analizuję…" → po kilku sekundach „Ocena".
3. Jeśli coś pójdzie nie tak: logi usługi w *Cloud Run → te-analyzer → Logs* (zawierają `request_id`, kody błędów i
   powody nieudanych pobrań, bez treści dokumentów), logi funkcji w *Cloud Functions → runAnalysis → Logs*.
   Typowe przyczyny: brak `run.invoker` (kod `CONFIG_ERROR`, HTTP 403), brak roli *Storage Object Viewer* dla konta
   silnika (`DOWNLOAD_FAILED`, HTTP 403), pusty `ANALYZER_URL`.

## F. Sprzątanie lub wyłączenie

- Wyłącznik awaryjny kosztów: `ANALYSIS_ENABLED=false` i ponowne wdrożenie funkcji.
- Usunięcie usługi: `gcloud run services delete te-analyzer --region europe-central2 --project tenders-test-b5bb3`.
