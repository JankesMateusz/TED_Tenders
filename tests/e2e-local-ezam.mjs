// Lokalny przebieg end-to-end dla ścieżki z resolverem: prawdziwe ogłoszenie z eZamówień → resolver → pobranie plików
// przez usługę analizy → model. Uruchomienie (usługa analizy na 8099: `python analyzer/scripts/dev_service.py --storage-emulator http://127.0.0.1:9299 --port 8099`):
//   npx firebase emulators:exec --only auth,firestore,functions,storage --project demo-e2e "node tests/e2e-local-ezam.mjs <objectId ogłoszenia> [tytuł]"
// Wywołuje `analyzeTender` (jak przycisk „Analizuj” na karcie), z pominięciem warunku spokoju. Wymaga dostępu do internetu i klucza modelu.
import { createRequire } from 'node:module';
import { basename } from 'node:path';

const PROJECT_ID = 'demo-e2e';
const objectId = process.argv[2];
if (!objectId || !/^[0-9a-f-]{36}$/i.test(objectId)) throw new Error('Podaj objectId ogłoszenia z eZamówień (UUID z linku .../notice-details/id/<objectId>).');
const title = process.argv[3] ?? 'Przetarg z eZamówień (test lokalny)';

const requireFromFunctions = createRequire(new URL('../functions/package.json', import.meta.url));
const admin = requireFromFunctions('firebase-admin');
admin.initializeApp({ projectId: PROJECT_ID, storageBucket: `${PROJECT_ID}.appspot.com` });

const { initializeApp } = await import('firebase/app');
const { getAuth, connectAuthEmulator, signInWithCustomToken } = await import('firebase/auth');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = await import('firebase/functions');

const DOC_ID = `E_ZAMOWIENIA_E2E_${objectId.slice(-8)}`;
const db = admin.firestore();
await db.doc(`tenders/${DOC_ID}`).set({
    source: 'E_ZAMOWIENIA', publicationNumber: `E2E/${objectId.slice(-8)}`, title, isIT: true,
    expireAt: admin.firestore.Timestamp.fromDate(new Date(Date.now() + 30 * 24 * 3600 * 1000)),
    link: `https://ezamowienia.gov.pl/mo-client-board/bzp/notice-details/id/${objectId}`, documentsUrl: null
});

const user = await admin.auth().createUser({ uid: 'e2e-user', email: 'e2e@example.com' }).catch(() => admin.auth().getUser('e2e-user'));
await admin.auth().setCustomUserClaims(user.uid, { role: 'member' });

const app = initializeApp({ projectId: PROJECT_ID, apiKey: 'demo-key', authDomain: `${PROJECT_ID}.firebaseapp.com` });
const auth = getAuth(app);
connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
const functions = getFunctions(app, 'europe-central2');
connectFunctionsEmulator(functions, '127.0.0.1', 5001);
await signInWithCustomToken(auth, await admin.auth().createCustomToken(user.uid, { role: 'member' }));

const outcome = (await httpsCallable(functions, 'analyzeTender')({ docId: DOC_ID, skipQuiet: true })).data;
console.log('zlecenie:', outcome);

let analysis;
for (let attempt = 0; attempt < 120; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    analysis = (await db.doc(`analyses/${DOC_ID}`).get()).data();
    if (['done', 'failed', 'needs_manual', 'waiting_documents'].includes(analysis?.status)) break;
}
console.log('status:', analysis?.status, analysis?.error ?? '');
if (analysis?.documents?.files) console.log('pliki:', analysis.documents.files.map((file) => `${basename(file.path)}:${file.status}${file.bytes ? `(${file.bytes}B)` : ''}`).join(', '));
if (analysis?.documents?.excluded?.length) console.log('pominięte:', JSON.stringify(analysis.documents.excluded));
if (analysis?.result) {
    console.log('werdykt:', analysis.result.verdict, '|', JSON.stringify(analysis.result.reasons));
    const { files, ...documentsRest } = analysis.documents ?? {};
    console.log('dokumenty (bez listy plików):', JSON.stringify(documentsRest).slice(0, 1500));
    console.log('pozycje:', (analysis.result.items ?? []).map((item) => `${item.category} x${item.quantity}`).join(', '));
    console.log('koszt USD:', analysis.usage?.costUsd);
}
process.exit(analysis?.status === 'done' ? 0 : 1);
