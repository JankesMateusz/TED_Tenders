// Test integracyjny ocen wyników analizy (zapis, nadpisanie, odczyt własnej oceny) na emulatorze Firestore.
// Uruchamiany przez: npm run test:functions
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { beforeEach, describe, it } from 'node:test';

const PROJECT_ID = 'demo-tenders';
const requireFromFunctions = createRequire(new URL('../functions/package.json', import.meta.url));
const admin = requireFromFunctions('firebase-admin');
admin.initializeApp({ projectId: PROJECT_ID });
const db = admin.firestore();

const { saveFeedback, getOwnFeedback, parseFeedbackInput, feedbackId, MAX_NOTE_CHARS, MAX_MISSING } = await import('../functions/lib/analysis/feedback.js');

const DOC_ID = 'E_ZAMOWIENIA_2026_BZP_88_01';
const item = (category, quantity) => ({ category, name: null, quantity, part: null, threshold: null, bundled: false, option: false, quantityConflict: false, sourceFile: 'OPZ.pdf', quote: 'cytat', location: null, confidence: null });
const feedbackOf = async (uid) => (await db.doc(`analysisFeedback/${feedbackId(DOC_ID, uid)}`).get()).data();
const save = (extra = {}) => saveFeedback({ docId: DOC_ID, uid: 'u1', email: 'a@example.com', input: parseFeedbackInput({ verdictRating: 'ok' }), ...extra });
const code = (fn) => fn().then(() => null, (error) => error.code);

describe('parseFeedbackInput', () => {
    it('przyjmuje pełną ocenę i przycina tekst', () => {
        const input = parseFeedbackInput({
            verdictRating: 'too_lenient', itemRatings: [{ index: 0, rating: 'wrong_qty' }],
            missing: [{ category: ' SERWER ', quantity: 2, description: ' rack ' }], note: '  dobrze  ',
        });
        assert.deepEqual(input, {
            verdictRating: 'too_lenient', itemRatings: [{ index: 0, rating: 'wrong_qty' }],
            missing: [{ category: 'SERWER', quantity: 2, description: 'rack' }], note: 'dobrze',
        });
    });

    it('odrzuca ocenę pustą i nieprawidłowe wartości', () => {
        const bad = [
            null, [], {}, { note: '   ' }, { verdictRating: 'tak' }, { itemRatings: 'x' },
            { itemRatings: [{ index: -1, rating: 'ok' }] }, { itemRatings: [{ index: 1.5, rating: 'ok' }] },
            { itemRatings: [{ index: 0, rating: 'meh' }] }, { itemRatings: [{ index: 0, rating: 'ok' }, { index: 0, rating: 'wrong' }] },
            { missing: [{ category: '', quantity: 1 }] }, { missing: [{ category: 'A', quantity: -1 }] },
            { missing: [{ category: 'A', quantity: 'dwa' }] }, { missing: Array.from({ length: MAX_MISSING + 1 }, () => ({ category: 'A' })) },
            { note: 'x'.repeat(MAX_NOTE_CHARS + 1) }, { note: 5 },
        ];
        for (const data of bad) assert.throws(() => parseFeedbackInput(data), (error) => error.code === 'invalid-argument', JSON.stringify(data)?.slice(0, 60));
    });

    it('ilość brakującej pozycji jest opcjonalna', () => {
        assert.equal(parseFeedbackInput({ missing: [{ category: 'NAS' }] }).missing[0].quantity, null);
    });
});

describe('zapis ocen wyników analizy', () => {
    beforeEach(async () => {
        for (const path of ['analyses', 'tenders', 'analysisFeedback']) {
            for (const doc of (await db.collection(path).get()).docs) await db.recursiveDelete(doc.ref);
        }
        await db.doc(`tenders/${DOC_ID}`).set({
            source: 'E_ZAMOWIENIA', publicationNumber: '2026/BZP 88/01', title: 'Serwery', buyerName: 'Gmina', link: 'https://x/id/1',
        });
        await db.doc(`analyses/${DOC_ID}`).set({
            status: 'done', source: 'E_ZAMOWIENIA', publicationNumber: '2026/BZP 88/01', runId: 'run1',
            finishedAt: admin.firestore.Timestamp.fromDate(new Date('2026-11-09T10:00:00Z')),
            engine: { engineVersion: '1.1.0', promptVersion: 'p1', model: 'm1' },
            documents: { sourceUrl: 'https://ezamowienia.gov.pl/x', platform: 'ezamowienia' },
            result: { verdict: 'ODPUŚCIĆ', reasons: ['Brak pozycji'], items: [item('SERWER', 1), item('NAS', 2)] },
        });
    });

    it('zapisuje ocenę z migawką wyniku, wersjami i metadanymi przetargu', async () => {
        const input = parseFeedbackInput({
            verdictRating: 'too_strict', itemRatings: [{ index: 1, rating: 'wrong_qty' }],
            missing: [{ category: 'UPS', quantity: 3, description: 'w załączniku 2' }], note: 'brakuje UPS',
        });
        assert.deepEqual(await save({ input }), { revision: 1 });
        const saved = await feedbackOf('u1');
        assert.equal(saved.verdictRating, 'too_strict');
        assert.deepEqual(saved.items.map((entry) => [entry.category, entry.quantity, entry.rating]), [['SERWER', 1, null], ['NAS', 2, 'wrong_qty']]);
        assert.deepEqual(saved.missing, [{ category: 'UPS', quantity: 3, description: 'w załączniku 2' }]);
        assert.equal(saved.verdict, 'ODPUŚCIĆ');
        assert.equal(saved.runId, 'run1');
        assert.equal(saved.engine.promptVersion, 'p1');
        assert.equal(saved.tender.title, 'Serwery');
        assert.equal(saved.documents.platform, 'ezamowienia');
        assert.equal(saved.email, 'a@example.com');
        assert.equal(saved.expireAt, undefined); // bez TTL
    });

    it('ponowny zapis nadpisuje własną ocenę, zachowuje createdAt i zwiększa rewizję', async () => {
        await save();
        const first = await feedbackOf('u1');
        assert.deepEqual(await save({ input: parseFeedbackInput({ note: 'zmiana zdania' }), now: new Date(Date.now() + 60_000) }), { revision: 2 });
        const second = await feedbackOf('u1');
        assert.equal(second.note, 'zmiana zdania');
        assert.equal(second.verdictRating, null);
        assert.equal(second.createdAt.toMillis(), first.createdAt.toMillis());
        assert.ok(second.updatedAt.toMillis() > first.updatedAt.toMillis());
    });

    it('oceny różnych osób są osobnymi wpisami', async () => {
        await save();
        await save({ uid: 'u2', email: 'b@example.com', input: parseFeedbackInput({ verdictRating: 'too_lenient' }) });
        assert.equal((await feedbackOf('u1')).verdictRating, 'ok');
        assert.equal((await feedbackOf('u2')).verdictRating, 'too_lenient');
    });

    it('odrzuca ocenę pozycji spoza wyniku, brak analizy i analizę niezakończoną', async () => {
        assert.equal(await code(() => save({ input: parseFeedbackInput({ itemRatings: [{ index: 2, rating: 'ok' }] }) })), 'invalid-argument');
        assert.equal(await feedbackOf('u1'), undefined);
        await db.doc(`analyses/${DOC_ID}`).update({ status: 'running' });
        assert.equal(await code(() => save()), 'failed-precondition');
        await db.doc(`analyses/${DOC_ID}`).delete();
        assert.equal(await code(() => save()), 'failed-precondition');
    });

    it('ocena przeżywa wygaśnięcie przetargu i analizy', async () => {
        await save();
        await db.doc(`tenders/${DOC_ID}`).delete();
        await db.doc(`analyses/${DOC_ID}`).delete();
        assert.equal((await feedbackOf('u1')).tender.title, 'Serwery');
    });

    it('getOwnFeedback zwraca własną ocenę bez pól wewnętrznych, a cudzej nie widzi', async () => {
        assert.equal(await getOwnFeedback(DOC_ID, 'u1'), null);
        await save({ input: parseFeedbackInput({ verdictRating: 'ok', itemRatings: [{ index: 0, rating: 'wrong' }], note: 'n' }) });
        const own = await getOwnFeedback(DOC_ID, 'u1');
        assert.equal(own.verdictRating, 'ok');
        assert.deepEqual(own.itemRatings, [{ index: 0, rating: 'wrong' }]);
        assert.equal(own.note, 'n');
        assert.equal(own.runId, 'run1');
        assert.equal(own.revision, 1);
        assert.equal(own.email, undefined);
        assert.equal(await getOwnFeedback(DOC_ID, 'u2'), null);
    });
});
