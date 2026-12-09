// Eksport wyników analiz do CSV na potrzeby pilotażu (TT-11): werdykt obok decyzji człowieka, koszt, błędy.
// Tylko odczyt. Uruchamiać przed upływem TTL (30 dni), bo wyniki i statusy znikają razem z przetargiem.
//   npm --prefix functions run build
//   node functions/scripts/exportAnalyses.js <projectId> [plik.csv]
// Bez nazwy pliku zapisuje analizy-RRRR-MM-DD.csv w bieżącym katalogu. Wymaga poświadczeń Admin SDK
// (`gcloud auth application-default login`). Plik zawiera tytuły i nazwy zamawiających: nie wrzucaj go do repozytorium.
const fs = require('node:fs');
const admin = require('firebase-admin');
const { buildRow, summarize, toCsv } = require('../lib/analysis/exportAnalyses.js');

const [projectId, fileArg] = process.argv.slice(2);
if (!projectId) {
  console.error('Użycie: node functions/scripts/exportAnalyses.js <projectId> [plik.csv]');
  process.exit(1);
}

admin.initializeApp({ projectId });
const db = admin.firestore();

const run = async () => {
  const analyses = (await db.collection('analyses').get()).docs;
  const refs = analyses.map((doc) => db.doc(`tenders/${doc.id}`));
  // Przetargi czytamy paczkami, bo getAll przyjmuje listę referencji
  const tenders = new Map();
  for (let i = 0; i < refs.length; i += 200) {
    for (const snapshot of await db.getAll(...refs.slice(i, i + 200))) if (snapshot.exists) tenders.set(snapshot.id, snapshot.data());
  }

  const rows = analyses.map((doc) => buildRow(doc.id, doc.data(), tenders.get(doc.id)));
  rows.sort((a, b) => String(a.publicationDate).localeCompare(String(b.publicationDate)) || a.docId.localeCompare(b.docId));

  const file = fileArg ?? `analizy-${new Date().toISOString().slice(0, 10)}.csv`;
  fs.writeFileSync(file, toCsv(rows), 'utf8');

  const summary = summarize(rows);
  console.log(`Zapisano ${rows.length} wierszy do ${file}`);
  console.log(`Z werdyktem: ${summary.withVerdict}, rozkład: ${JSON.stringify(summary.byVerdict)}, koszt: ${summary.costUsd} USD`);
  console.log(`Fałszywe ODPUŚCIĆ (system: odpuść, człowiek: wpisać): ${summary.falseSkips}${summary.falseSkips ? '  <-- bramka pilotażu wymaga 0' : ''}`);
  const withoutTender = rows.filter((row) => row.title === null).length;
  if (withoutTender) console.log(`Uwaga: ${withoutTender} analiz bez przetargu (wygasł TTL), bez decyzji człowieka.`);
};

run().catch((error) => { console.error(error); process.exit(1); });
