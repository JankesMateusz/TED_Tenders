// Lokalny przebieg end-to-end na emulatorach (Auth, Firestore, Functions, Storage) z prawdziwą usługą analizy i modelem.
// Uruchomienie (usługa analizy musi działać na 8099, patrz analyzer/scripts/dev_service.py):
//   npx firebase emulators:exec --only auth,firestore,functions,storage --project demo-e2e "node tests/e2e-local.mjs <folder z plikami>"
// Naśladuje klienta aplikacji: logowanie kontem z rolą, wgranie plików do Storage, wywołanie `analyzeUploadedFiles`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';

const PROJECT_ID = 'demo-e2e';
const BUCKET = `${PROJECT_ID}.appspot.com`;
const folder = process.argv[2];
if (!folder) throw new Error('Podaj folder z plikami dokumentacji.');

const requireFromFunctions = createRequire(new URL('../functions/package.json', import.meta.url));
const admin = requireFromFunctions('firebase-admin');
admin.initializeApp({ projectId: PROJECT_ID, storageBucket: BUCKET });

const { initializeApp } = await import('firebase/app');
const { getAuth, connectAuthEmulator, signInWithCustomToken } = await import('firebase/auth');
const { getFunctions, connectFunctionsEmulator, httpsCallable } = await import('firebase/functions');
const { getStorage, connectStorageEmulator, ref, uploadBytes } = await import('firebase/storage');

const DOC_ID = 'E_ZAMOWIENIA_2026_BZP_E2E_01';
const db = admin.firestore();
await db.doc(`tenders/${DOC_ID}`).set({
    source: 'E_ZAMOWIENIA', publicationNumber: '2026/BZP E2E/01', title: 'Serwer NAS (test lokalny)', isIT: true,
    expireAt: admin.firestore.Timestamp.fromDate(new Date(Date.now() + 30 * 24 * 3600 * 1000)), link: 'https://x/id/1', documentsUrl: null
});

// Konto z rolą `member` (custom claim), jak prawdziwy użytkownik aplikacji
const user = await admin.auth().createUser({ uid: 'e2e-user', email: 'e2e@example.com' });
await admin.auth().setCustomUserClaims(user.uid, { role: 'member' });

const app = initializeApp({ projectId: PROJECT_ID, apiKey: 'demo-key', authDomain: `${PROJECT_ID}.firebaseapp.com`, storageBucket: BUCKET });
const auth = getAuth(app);
connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
const functions = getFunctions(app, 'europe-central2');
connectFunctionsEmulator(functions, '127.0.0.1', 5001);
const storage = getStorage(app);
connectStorageEmulator(storage, '127.0.0.1', 9299);
await signInWithCustomToken(auth, await admin.auth().createCustomToken(user.uid, { role: 'member' }));

const uploadId = 'e2e' + Math.random().toString(16).slice(2, 10);
const names = readdirSync(folder).filter((name) => statSync(join(folder, name)).isFile());
for (const name of names) {
    await uploadBytes(ref(storage, `analysis-uploads/${DOC_ID}/${uploadId}/${name}`), readFileSync(join(folder, name)));
    console.log('wgrano', name);
}

const outcome = (await httpsCallable(functions, 'analyzeUploadedFiles')({ docId: DOC_ID, uploadId })).data;
console.log('zlecenie:', outcome);

let analysis;
for (let attempt = 0; attempt < 90; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    analysis = (await db.doc(`analyses/${DOC_ID}`).get()).data();
    if (['done', 'failed', 'needs_manual'].includes(analysis?.status)) break;
}
console.log('status:', analysis?.status, analysis?.error ?? '');
if (analysis?.result) {
    console.log('werdykt:', analysis.result.verdict, '|', analysis.result.reasons?.[0]);
    console.log('pozycje:', analysis.result.items.map((item) => `${item.category} x${item.quantity}`).join(', '));
    console.log('koszt USD:', analysis.usage?.costUsd, '| pliki:', analysis.documents.files.map((file) => `${basename(file.path)}:${file.status}`).join(', '));
}
console.log('podsumowanie na karcie:', JSON.stringify((await db.doc(`tenders/${DOC_ID}`).get()).data().analysisSummary?.status));
process.exit(analysis?.status === 'done' ? 0 : 1);
