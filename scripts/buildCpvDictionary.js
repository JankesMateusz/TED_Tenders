// Buduje src/data/cpvDictionary.json (kod 8 cyfr bez cyfry kontrolnej -> polska nazwa) z oficjalnego pliku CPV 2008.
// Źródło: https://ted.europa.eu/documents/d/ted/cpv_2008_xml (archiwum z cpv_2008.xml).
// Użycie: node scripts/buildCpvDictionary.js <ścieżka/do/cpv_2008.xml> [wyjście.json]
const fs = require('fs');
const path = require('path');

const [input, output = path.join(__dirname, '..', 'src', 'data', 'cpvDictionary.json')] = process.argv.slice(2);
if (!input) {
    console.error('Podaj ścieżkę do cpv_2008.xml');
    process.exit(1);
}

const decode = (text) =>
    text
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
        .replace(/&amp;/g, '&');

const xml = fs.readFileSync(input, 'utf8');
const dictionary = {};
for (const block of xml.matchAll(/<CPV CODE="(\d{8})-\d">([\s\S]*?)<\/CPV>/g)) {
    const polish = block[2].match(/<TEXT LANG="PL">([\s\S]*?)<\/TEXT>/);
    if (!polish) throw new Error(`Brak polskiej nazwy dla ${block[1]}`);
    dictionary[block[1]] = decode(polish[1]).trim();
}

const codes = Object.keys(dictionary).sort();
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(Object.fromEntries(codes.map((code) => [code, dictionary[code]]))) + '\n');
console.log(`Zapisano ${codes.length} kodów do ${output}`);
