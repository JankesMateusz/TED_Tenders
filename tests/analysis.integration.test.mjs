// Test integracyjny przebiegu analizy (TT-3/TT-4/TT-5) na emulatorze Firestore: resolver, usługa i kolejka są atrapami,
// odpowiedzi usługi to przykłady kontraktu od Tender Explorera. Uruchamiany przez: npm run test:functions
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { beforeEach, describe, it } from 'node:test';

const PROJECT_ID = 'demo-tenders';
const requireFromFunctions = createRequire(new URL('../functions/package.json', import.meta.url));
const admin = requireFromFunctions('firebase-admin');
admin.initializeApp({ projectId: PROJECT_ID });
const db = admin.firestore();

const { requestAnalysis, processAnalysis, cancelWaiting, budgetPath, MAX_ATTEMPTS } = await import('../functions/lib/analysis/analysisFlow.js');
const { AnalyzerHttpError } = await import('../functions/lib/analysis/analyzerClient.js');
const { ResolverError } = await import('../functions/lib/analysis/resolver/index.js');

const fixture = (name) => JSON.parse(readFileSync(new URL(`../functions/analysis/__fixtures__/${name}`, import.meta.url), 'utf8'));

const DOC_ID = 'E_ZAMOWIENIA_2026_BZP_77_01';
const NOW = new Date('2026-11-09T10:00:00Z');
const EXPIRE = admin.firestore.Timestamp.fromDate(new Date('2026-12-09T10:00:00Z'));

const resolved = {
    status: 'RESOLVED', platform: 'ezamowienia', sourceUrl: 'https://ezamowienia.gov.pl/x', excluded: [], fingerprint: 'fp1',
    noticePublishedAt: '2026-11-01T08:00:00Z', // stare ogłoszenie: warunek spokoju spełniony od razu
    files: [
        { path: 'SWZ/Załącznik nr 2 - OPZ.txt', url: 'https://ezamowienia.gov.pl/a', platformFileId: '1' },
        { path: 'Część 1/formularz cenowy.txt', url: 'https://ezamowienia.gov.pl/b', platformFileId: '2' }
    ]
};

const makeDeps = ({ resolve = async () => resolved, analyze = async () => fixture('response_done.json'), limit = 10, enabled = true } = {}) => {
    const state = { queued: [], scheduled: [], requests: [] };
    return {
        state,
        now: () => NOW,
        enabled: () => enabled,
        dailyLimit: () => limit,
        quietMinutes: () => 60,
        enqueue: async (payload, when) => { if (when) state.scheduled.push({ payload, when }); else state.queued.push(payload); },
        resolve,
        analyze: async (request) => { state.requests.push(request); return analyze(request); }
    };
};
const input = (extra = {}) => ({ docId: DOC_ID, uid: 'u1', email: 'a@example.com', ...extra });
const analysisOf = async () => (await db.doc(`analyses/${DOC_ID}`).get()).data();
const tenderOf = async () => (await db.doc(`tenders/${DOC_ID}`).get()).data();
const budgetOf = async () => (await db.doc(budgetPath(NOW)).get()).data();

const queueAndRun = async (deps, attempt = 1, extra = {}) => {
    const outcome = await requestAnalysis(input(extra), deps);
    assert.equal(outcome.state, 'queued');
    await processAnalysis(deps.state.queued.at(-1), attempt, deps);
    return outcome;
};

describe('analiza przetargu', () => {
    beforeEach(async () => {
        for (const path of ['analyses', 'meta', 'tenders']) {
            for (const doc of (await db.collection(path).get()).docs) await db.recursiveDelete(doc.ref);
        }
        await db.doc(`tenders/${DOC_ID}`).set({
            source: 'E_ZAMOWIENIA', publicationNumber: '2026/BZP 77/01', title: 'Laptopy', isIT: true, expireAt: EXPIRE, link: 'https://x/id/1', documentsUrl: null
        });
    });

    it('zlecenie zakłada przebieg queued, kopiuje expireAt, ustawia podsumowanie i kolejkuje zadanie', async () => {
        const deps = makeDeps();
        const outcome = await requestAnalysis(input(), deps);
        assert.equal(outcome.state, 'queued');
        const analysis = await analysisOf();
        assert.equal(analysis.status, 'queued');
        assert.equal(analysis.runId, outcome.runId);
        assert.equal(analysis.requestedByEmail, 'a@example.com');
        assert.equal(analysis.expireAt.toMillis(), EXPIRE.toMillis());
        assert.equal((await tenderOf()).analysisSummary.status, 'queued');
        assert.deepEqual(deps.state.queued, [{ docId: DOC_ID, runId: outcome.runId }]);
        assert.equal(await budgetOf(), undefined); // samo zlecenie nie zużywa budżetu
    });

    it('drugie zlecenie w trakcie przebiegu: already-running, bez kolejkowania', async () => {
        const deps = makeDeps();
        await requestAnalysis(input(), deps);
        assert.deepEqual(await requestAnalysis(input(), deps), { state: 'already-running' });
        assert.equal(deps.state.queued.length, 1);
    });

    it('ręcznie wgrane pliki: pomijają resolver, idą do usługi jako gcs_uri i zastępują istniejący wynik', async () => {
        const upload = {
            uploadId: 'up123456',
            files: [{ path: 'Część 1/formularz cenowy.xlsx', gcsUri: 'gs://bucket/analysis-uploads/x/up123456/Część 1/formularz cenowy.xlsx', bytes: 1234 }]
        };
        await queueAndRun(makeDeps()); // zwykła analiza kończy się wynikiem...
        const deps = makeDeps({ resolve: async () => { throw new Error('resolver nie powinien być wołany'); } });
        const again = await requestAnalysis(input({ upload }), deps); // ...a wgranie zastępuje go bez force
        assert.equal(again.state, 'queued');
        await processAnalysis(deps.state.queued.at(-1), 1, deps);

        const request = deps.state.requests.at(-1);
        assert.deepEqual(request.files, [{ path: upload.files[0].path, gcs_uri: upload.files[0].gcsUri, expected_bytes: 1234 }]);
        const analysis = await analysisOf();
        assert.equal(analysis.status, 'done');
        assert.equal(analysis.upload.uploadId, 'up123456');
        assert.equal(analysis.documents.files[0].url, null);
        assert.equal(deps.state.scheduled.length, 0); // bez kontroli po analizie
    });

    it('wyłączona analiza i nieistniejący przetarg to błędy HttpsError', async () => {
        await assert.rejects(requestAnalysis(input(), makeDeps({ enabled: false })), { code: 'failed-precondition' });
        await assert.rejects(requestAnalysis(input({ docId: 'brak' }), makeDeps()), { code: 'not-found' });
    });

    it('wyczerpany limit dzienny: resource-exhausted, bez dokumentu analizy', async () => {
        await db.doc(budgetPath(NOW)).set({ count: 2 });
        await assert.rejects(requestAnalysis(input(), makeDeps({ limit: 2 })), { code: 'resource-exhausted' });
        assert.equal(await analysisOf(), undefined);
    });

    it('pełny przebieg: done, wynik w camelCase, extraction w private/raw, licznik i koszt', async () => {
        const deps = makeDeps();
        await queueAndRun(deps);

        const analysis = await analysisOf();
        assert.equal(analysis.status, 'done');
        assert.equal(analysis.result.verdict, 'WPISAĆ');
        assert.equal(analysis.result.items[0].sourceFile, 'SWZ/Załącznik nr 2 - OPZ.txt');
        assert.equal('extraction' in analysis.result, false);
        assert.equal(analysis.engine.engineVersion, '1.1.0');
        assert.equal(analysis.documents.platform, 'ezamowienia');
        assert.equal(analysis.documents.files[0].url, 'https://ezamowienia.gov.pl/a');
        assert.equal(analysis.documents.inputHash.startsWith('sha256:'), true);
        assert.equal(analysis.leaseUntil, null);
        assert.ok(analysis.finishedAt);

        assert.equal((await tenderOf()).analysisSummary.verdict, 'WPISAĆ');
        const raw = (await db.doc(`analyses/${DOC_ID}/private/raw`).get()).data();
        assert.ok(raw.extraction.items);
        assert.equal(raw.truncated, false);
        const budget = await budgetOf();
        assert.equal(budget.count, 1);
        assert.equal(budget.costUsd, 0.0191);

        const request = deps.state.requests[0];
        assert.equal(request.contract_version, '1');
        assert.equal(request.files.length, 2);
        assert.equal(request.skip_if_unchanged, undefined);
    });

    it('nieobsługiwana platforma i profil zamawiającego: needs_manual, bez wywołania usługi i bez budżetu', async () => {
        for (const status of ['UNSUPPORTED_PLATFORM', 'PROFILE_NOT_MATCHED', 'NO_SOURCE_URL']) {
            await db.doc(`analyses/${DOC_ID}`).delete();
            const deps = makeDeps({ resolve: async () => ({ status, note: 'n', sourceUrl: 'https://x' }) });
            await queueAndRun(deps);
            const analysis = await analysisOf();
            assert.equal(analysis.status, 'needs_manual');
            assert.equal(analysis.error.code, status);
            assert.equal(analysis.documents.sourceUrl, 'https://x');
            assert.equal(deps.state.requests.length, 0);
            assert.equal((await tenderOf()).analysisSummary.errorCode, status);
            assert.equal(await budgetOf(), undefined);
        }
    });

    it('platforma spoza listy auto (polityka pobierania): needs_manual, bez usługi, bez budżetu i bez czekania', async () => {
        for (const platform of ['platformazakupowa', 'logintrade', 'ezamawiajacy', 'epropublico', 'bazakonkurencyjnosci', 'sidaspzp', 'nieznana']) {
            await db.doc(`analyses/${DOC_ID}`).delete();
            // Świeże ogłoszenie i zmieniony zestaw plików: gdyby bramka nie zadziałała, analiza czekałaby na spokój
            const deps = makeDeps({ resolve: async () => ({ ...resolved, platform, sourceUrl: 'https://platforma.example/x', noticePublishedAt: NOW.toISOString() }) });
            await queueAndRun(deps);
            const analysis = await analysisOf();
            assert.equal(analysis.status, 'needs_manual', platform);
            assert.equal(analysis.error.code, 'UNSUPPORTED_PLATFORM');
            assert.match(analysis.error.message, /wgraj ręcznie/);
            assert.equal(analysis.documents.platform, platform);
            assert.equal(analysis.documents.sourceUrl, 'https://platforma.example/x');
            assert.equal(deps.state.requests.length, 0, platform);
            assert.equal(deps.state.scheduled.length, 0, platform);
            assert.equal(await budgetOf(), undefined, platform);
        }
    });

    it('platforma z listy auto (eZamówienia) jest pobierana, a ręczne wgranie nie podlega polityce', async () => {
        const auto = makeDeps();
        await queueAndRun(auto);
        assert.equal((await analysisOf()).status, 'done');
        assert.equal(auto.state.requests.length, 1);

        const deps = makeDeps();
        const upload = { uploadId: 'up123456', files: [{ path: 'OPZ.pdf', gcsUri: 'gs://bucket/analysis-uploads/x/up123456/OPZ.pdf', bytes: 10 }] };
        await requestAnalysis(input({ upload }), deps);
        await processAnalysis(deps.state.queued.at(-1), 1, deps);
        assert.equal((await analysisOf()).status, 'done');
        assert.equal(deps.state.requests.length, 1);
    });

    it('błąd resolvera: wyjątek do ponowienia, a po ostatniej próbie failed RESOLVER_ERROR', async () => {
        const deps = makeDeps({ resolve: async () => { throw new ResolverError('sieć'); } });
        const outcome = await requestAnalysis(input(), deps);
        await assert.rejects(processAnalysis(deps.state.queued[0], 1, deps), ResolverError);
        assert.equal((await analysisOf()).status, 'resolving');
        await processAnalysis(deps.state.queued[0], MAX_ATTEMPTS, deps);
        assert.equal((await analysisOf()).error.code, 'RESOLVER_ERROR');
        assert.equal(outcome.state, 'queued');
    });

    it('błędy usługi: 503 ponawiane i na końcu MODEL_UNAVAILABLE, 504 od razu TIMEOUT, 403 CONFIG_ERROR', async () => {
        const retried = makeDeps({ analyze: async () => { throw new AnalyzerHttpError(503); } });
        await requestAnalysis(input(), retried);
        await assert.rejects(processAnalysis(retried.state.queued[0], 1, retried), AnalyzerHttpError);
        assert.equal((await analysisOf()).status, 'analyzing');
        // ponowienie nie zużywa budżetu po raz drugi
        await assert.rejects(processAnalysis(retried.state.queued[0], 2, retried), AnalyzerHttpError);
        assert.equal((await budgetOf()).count, 1);
        await processAnalysis(retried.state.queued[0], MAX_ATTEMPTS, retried);
        assert.equal((await analysisOf()).error.code, 'MODEL_UNAVAILABLE');
        assert.equal((await analysisOf()).status, 'failed');

        for (const [status, code] of [[504, 'TIMEOUT'], [403, 'CONFIG_ERROR'], [400, 'INVALID_REQUEST']]) {
            await db.doc(`analyses/${DOC_ID}`).delete();
            const deps = makeDeps({ analyze: async () => { throw new AnalyzerHttpError(status); } });
            await queueAndRun(deps); // bez wyjątku: błąd nieponawialny kończy przebieg
            assert.equal((await analysisOf()).error.code, code);
        }
    });

    it('odpowiedź failed z usługi (200): nieponawialny DOWNLOAD_FAILED nie rzuca, ponawialny MODEL_UNAVAILABLE rzuca', async () => {
        const download = makeDeps({ analyze: async () => ({ ...fixture('response_failed_download.json'), error: { ...fixture('response_failed_download.json').error, retryable: false } }) });
        await queueAndRun(download);
        assert.equal((await analysisOf()).error.code, 'DOWNLOAD_FAILED');

        await db.doc(`analyses/${DOC_ID}`).delete();
        const model = makeDeps({ analyze: async () => fixture('response_failed_model.json') });
        await requestAnalysis(input(), model);
        await assert.rejects(processAnalysis(model.state.queued[0], 1, model), AnalyzerHttpError);
    });

    it('nie pobrane pliki zostają widoczne i nie psują zapisu', async () => {
        const deps = makeDeps({ analyze: async () => fixture('response_done_missing_inputs.json') });
        await queueAndRun(deps);
        const analysis = await analysisOf();
        assert.equal(analysis.result.verdict, 'SPRAWDŹ');
        assert.deepEqual(analysis.result.coverage.missingInputs, ['Część 1/formularz cenowy.txt']);
        assert.equal(analysis.documents.files.find((f) => f.status === 'failed').path, 'Część 1/formularz cenowy.txt');
    });

    it('spóźniony worker starego przebiegu niczego nie nadpisuje', async () => {
        const deps = makeDeps();
        const first = await requestAnalysis(input(), deps);
        // użytkownik zleca nową analizę po wygaśnięciu dzierżawy: nowy runId zastępuje stary
        await db.doc(`analyses/${DOC_ID}`).update({ leaseUntil: admin.firestore.Timestamp.fromMillis(NOW.getTime() - 1000) });
        const second = await requestAnalysis(input(), deps);
        assert.notEqual(first.runId, second.runId);
        await processAnalysis({ docId: DOC_ID, runId: first.runId }, 1, deps);
        assert.equal((await analysisOf()).status, 'queued');
        assert.equal(deps.state.requests.length, 0);
    });

    it('ponowna analiza (force): zachowuje poprzedni wynik, przekazuje skip_if_unchanged, unchanged nie woła modelu', async () => {
        await queueAndRun(makeDeps());
        const done = await analysisOf();

        // bez force: exists
        assert.deepEqual(await requestAnalysis(input(), makeDeps()), { state: 'exists' });

        const deps = makeDeps({ analyze: async () => fixture('response_unchanged.json') });
        await queueAndRun(deps, 1, { force: true });
        const request = deps.state.requests[0];
        assert.equal(request.skip_if_unchanged.input_hash, done.documents.inputHash);
        assert.equal(request.skip_if_unchanged.engine_version, '1.1.0');
        assert.equal(request.skip_if_unchanged.prompt_version, '5229c5a5');

        const again = await analysisOf();
        assert.equal(again.status, 'done');
        assert.equal(again.unchanged, true);
        assert.equal(again.result.verdict, 'WPISAĆ'); // poprzedni wynik zachowany
        assert.equal((await tenderOf()).analysisSummary.verdict, 'WPISAĆ');
    });

    it('ponowna analiza z nowym wynikiem zapisuje poprzedni werdykt w previous', async () => {
        await queueAndRun(makeDeps());
        await queueAndRun(makeDeps({ analyze: async () => fixture('response_done_missing_inputs.json') }), 1, { force: true });
        const analysis = await analysisOf();
        assert.equal(analysis.result.verdict, 'SPRAWDŹ');
        assert.equal(analysis.previous.verdict, 'WPISAĆ');
    });

    it('przekroczenie limitu między zleceniem a uruchomieniem: failed BUDGET_EXHAUSTED, bez wywołania usługi', async () => {
        const deps = makeDeps({ limit: 1 });
        await requestAnalysis(input(), deps);
        await db.doc(budgetPath(NOW)).set({ count: 1 }); // inny przebieg zajął ostatni slot
        await processAnalysis(deps.state.queued[0], 1, deps);
        assert.equal((await analysisOf()).error.code, 'BUDGET_EXHAUSTED');
        assert.equal(deps.state.requests.length, 0);
    });

    describe('czekanie na dokumenty (TT-14)', () => {
        const none = { status: 'NO_DOCUMENTS_YET', note: 'n', platform: 'ezamowienia', sourceUrl: 'https://ezamowienia.gov.pl/x' };
        const recent = (extra = {}) => ({
            ...resolved, noticePublishedAt: '2026-11-09T11:00:00', fingerprint: 'fp-recent',
            files: [{ path: 'a.pdf', url: 'https://ezamowienia.gov.pl/a', platformFileId: '1', publishedAt: '2026-11-09T11:30:00' }], ...extra
        });

        it('brak dokumentów: waiting_documents, następne sprawdzenie +1 h, bez budżetu i bez usługi', async () => {
            const deps = makeDeps({ resolve: async () => none });
            await requestAnalysis(input(), deps);
            await processAnalysis(deps.state.queued[0], 1, deps);

            const analysis = await analysisOf();
            assert.equal(analysis.status, 'waiting_documents');
            assert.equal(analysis.waiting.reason, 'NO_DOCUMENTS_YET');
            assert.equal(analysis.waiting.checks, 1);
            assert.equal(analysis.waiting.sourceUrl, 'https://ezamowienia.gov.pl/x');
            assert.equal(analysis.waiting.nextCheckAt.toDate().toISOString(), '2026-11-09T11:00:00.000Z');
            assert.equal(analysis.leaseUntil, null);
            assert.equal((await tenderOf()).analysisSummary.status, 'waiting_documents');
            assert.equal((await tenderOf()).analysisSummary.nextCheckAt.toDate().toISOString(), '2026-11-09T11:00:00.000Z');
            assert.deepEqual(deps.state.scheduled.map((item) => [item.payload.check, item.when.toISOString()]), [[2, '2026-11-09T11:00:00.000Z']]);
            assert.equal(deps.state.requests.length, 0);
            assert.equal(await budgetOf(), undefined);

            // kolejne zlecenie bez force: informacja o czekaniu, bez nowego przebiegu
            const again = await requestAnalysis(input(), deps);
            assert.equal(again.state, 'waiting');
            assert.equal(again.nextCheckAt, '2026-11-09T11:00:00.000Z');
        });

        it('pliki się pojawiły: kolejne sprawdzenie kończy się analizą, a zdublowane lub stare zadanie nic nie robi', async () => {
            let current = none;
            const deps = makeDeps({ resolve: async () => current });
            await requestAnalysis(input(), deps);
            const first = deps.state.queued[0];
            await processAnalysis(first, 1, deps);
            await processAnalysis(first, 1, deps); // zadanie bez numeru sprawdzenia przy stanie czekania: ignorowane
            assert.equal(deps.state.scheduled.length, 1);

            current = resolved;
            const second = deps.state.scheduled[0].payload;
            await processAnalysis(second, 1, deps);
            const analysis = await analysisOf();
            assert.equal(analysis.status, 'done');
            assert.equal(analysis.waiting, null);
            assert.equal((await budgetOf()).count, 1);
            await processAnalysis(second, 1, deps); // zdublowane po zakończeniu
            assert.equal(deps.state.requests.length, 1);
        });

        it('po wyczerpaniu sprawdzeń (ok. 36 h): needs_manual NO_DOCUMENTS_YET', async () => {
            const deps = makeDeps({ resolve: async () => none });
            await requestAnalysis(input(), deps);
            await db.doc(`analyses/${DOC_ID}`).update({
                status: 'waiting_documents', waiting: { reason: 'NO_DOCUMENTS_YET', checks: 5, firstCheckAt: admin.firestore.Timestamp.fromDate(NOW) }
            });
            await processAnalysis({ ...deps.state.queued[0], check: 6 }, 1, deps);
            const analysis = await analysisOf();
            assert.equal(analysis.status, 'needs_manual');
            assert.equal(analysis.error.code, 'NO_DOCUMENTS_YET');
            assert.equal(deps.state.scheduled.length, 0);
        });

        it('pliki dodane przed chwilą: czeka QUIET_MINUTES od najnowszego pliku, bez budżetu', async () => {
            const deps = makeDeps({ resolve: async () => recent() });
            await requestAnalysis(input(), deps);
            await processAnalysis(deps.state.queued[0], 1, deps);
            const analysis = await analysisOf();
            assert.equal(analysis.status, 'waiting_documents');
            assert.equal(analysis.waiting.reason, 'QUIET_PERIOD');
            // plik z 11:30 czasu polskiego (10:30Z) + 60 min = 11:30Z
            assert.equal(analysis.waiting.nextCheckAt.toDate().toISOString(), '2026-11-09T11:30:00.000Z');
            assert.equal(deps.state.requests.length, 0);
            assert.equal(await budgetOf(), undefined);
        });

        it('analizuj teraz mimo to: ruszy od razu i oznacza wynik jako możliwie niepełny', async () => {
            const deps = makeDeps({ resolve: async () => recent() });
            await requestAnalysis(input(), deps);
            await processAnalysis(deps.state.queued[0], 1, deps);
            assert.equal((await analysisOf()).status, 'waiting_documents');

            const outcome = await requestAnalysis(input({ skipQuiet: true }), deps);
            assert.equal(outcome.state, 'queued');
            await processAnalysis(deps.state.queued.at(-1), 1, deps);
            const analysis = await analysisOf();
            assert.equal(analysis.status, 'done');
            assert.equal(analysis.documentsMaybeIncomplete, true);
            assert.equal((await tenderOf()).analysisSummary.maybeIncomplete, true);
            assert.equal(deps.state.requests.length, 1);
        });

        it('platforma bez dat plików: dwa kolejne sprawdzenia z tym samym odciskiem spełniają warunek spokoju', async () => {
            const undated = { ...resolved, noticePublishedAt: '2026-11-09T11:00:00', fingerprint: 'fp-undated' };
            const deps = makeDeps({ resolve: async () => undated });
            await requestAnalysis(input(), deps);
            await processAnalysis(deps.state.queued[0], 1, deps);
            const waiting = await analysisOf();
            assert.equal(waiting.status, 'waiting_documents');
            assert.equal(waiting.waiting.lastFingerprint, 'fp-undated');
            await processAnalysis(deps.state.scheduled[0].payload, 1, deps);
            assert.equal((await analysisOf()).status, 'done');
        });

        it('anulowanie czekania: needs_manual, późniejsze zadanie nic nie robi, a poza czekaniem zwraca false', async () => {
            const deps = makeDeps({ resolve: async () => none });
            await requestAnalysis(input(), deps);
            await processAnalysis(deps.state.queued[0], 1, deps);

            assert.equal(await cancelWaiting(DOC_ID, deps), true);
            const analysis = await analysisOf();
            assert.equal(analysis.status, 'needs_manual');
            assert.equal(analysis.cancelled, true);
            assert.equal((await tenderOf()).analysisSummary.status, 'needs_manual');
            await processAnalysis(deps.state.scheduled[0].payload, 1, deps);
            assert.equal((await analysisOf()).status, 'needs_manual');
            assert.equal(await cancelWaiting(DOC_ID, deps), false);
        });

        it('anulowanie w okresie spokoju: pliki są, więc kod CANCELLED zamiast NO_DOCUMENTS_YET', async () => {
            const deps = makeDeps({ resolve: async () => none });
            await requestAnalysis(input(), deps);
            await processAnalysis(deps.state.queued[0], 1, deps);
            await db.doc(`analyses/${DOC_ID}`).update({ 'waiting.reason': 'QUIET_PERIOD' });

            assert.equal(await cancelWaiting(DOC_ID, deps), true);
            const analysis = await analysisOf();
            assert.equal(analysis.status, 'needs_manual');
            assert.equal(analysis.error.code, 'CANCELLED');
            assert.equal((await tenderOf()).analysisSummary.errorCode, 'CANCELLED');
        });

        it('świeże ogłoszenie: po analizie planuje kontrolę na następny dzień roboczy 9:00, a zmiana listy plików oznacza wynik jako nieaktualny', async () => {
            const initial = recent({ files: [{ path: 'a.pdf', url: 'https://ezamowienia.gov.pl/a', platformFileId: '1', publishedAt: '2026-11-09T09:00:00' }] });
            let current = initial;
            // usługa odpowiada listą pobrań zgodną z manifestem, jak w produkcji
            const mirror = async (request) => ({ ...fixture('response_done.json'), downloads: request.files.map((file) => ({ path: file.path, status: 'ok', bytes: 1 })) });
            const deps = makeDeps({ resolve: async () => current, analyze: mirror });
            await requestAnalysis(input(), deps);
            await processAnalysis(deps.state.queued[0], 1, deps);
            assert.equal((await analysisOf()).status, 'done');

            const stale = deps.state.scheduled.find((item) => item.payload.kind === 'stale');
            assert.equal(stale.when.toISOString(), '2026-11-10T08:00:00.000Z'); // wtorek 9:00 w Warszawie

            // bez zmian: brak flagi
            await processAnalysis(stale.payload, 1, deps);
            assert.equal((await analysisOf()).stale, null);

            // doszedł plik: nieaktualny, z listą zmian; wynik zostaje
            current = { ...initial, fingerprint: 'fp-new', files: [...initial.files, { path: 'OPZ.docx', url: 'https://ezamowienia.gov.pl/c', platformFileId: '3', publishedAt: '2026-11-09T12:00:00' }] };
            await processAnalysis(stale.payload, 1, deps);
            const analysis = await analysisOf();
            assert.deepEqual(analysis.stale.changedFiles, ['OPZ.docx']);
            assert.equal((await tenderOf()).analysisSummary.stale, true);
            assert.equal((await tenderOf()).analysisSummary.verdict, 'WPISAĆ');
            assert.ok(analysis.stale.detectedAt);
            assert.equal(analysis.status, 'done');
            assert.equal(analysis.result.verdict, 'WPISAĆ');
        });

        it('stare ogłoszenie nie dostaje kontroli po analizie', async () => {
            const deps = makeDeps();
            await queueAndRun(deps);
            assert.equal(deps.state.scheduled.length, 0);
        });
    });
});
