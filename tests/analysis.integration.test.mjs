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

const { requestAnalysis, processAnalysis, budgetPath, MAX_ATTEMPTS } = await import('../functions/lib/analysis/analysisFlow.js');
const { AnalyzerHttpError } = await import('../functions/lib/analysis/analyzerClient.js');
const { ResolverError } = await import('../functions/lib/analysis/resolver/index.js');

const fixture = (name) => JSON.parse(readFileSync(new URL(`../functions/analysis/__fixtures__/${name}`, import.meta.url), 'utf8'));

const DOC_ID = 'E_ZAMOWIENIA_2026_BZP_77_01';
const NOW = new Date('2026-11-09T10:00:00Z');
const EXPIRE = admin.firestore.Timestamp.fromDate(new Date('2026-12-09T10:00:00Z'));

const resolved = {
    status: 'RESOLVED', platform: 'ezamowienia', sourceUrl: 'https://ezamowienia.gov.pl/x', excluded: [], fingerprint: 'fp1',
    files: [
        { path: 'SWZ/Załącznik nr 2 - OPZ.txt', url: 'https://ezamowienia.gov.pl/a', platformFileId: '1' },
        { path: 'Część 1/formularz cenowy.txt', url: 'https://ezamowienia.gov.pl/b', platformFileId: '2' }
    ]
};

const makeDeps = ({ resolve = async () => resolved, analyze = async () => fixture('response_done.json'), limit = 10, enabled = true } = {}) => {
    const state = { queued: [], requests: [] };
    return {
        state,
        now: () => NOW,
        enabled: () => enabled,
        dailyLimit: () => limit,
        enqueue: async (payload) => { state.queued.push(payload); },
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

    it('brak dokumentów i nieobsługiwana platforma: needs_manual, bez wywołania usługi i bez budżetu', async () => {
        for (const [status, platform] of [['NO_DOCUMENTS_YET', 'ezamowienia'], ['UNSUPPORTED_PLATFORM', undefined]]) {
            await db.doc(`analyses/${DOC_ID}`).delete();
            const deps = makeDeps({ resolve: async () => ({ status, note: 'n', sourceUrl: 'https://x', platform }) });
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
});
