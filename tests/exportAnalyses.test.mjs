// Testy eksportu analiz do CSV (TT-11). Wymagają zbudowanych funkcji: npm run test:unit
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { COLUMNS, agreement, buildRow, csvField, summarize, toCsv } from '../functions/lib/analysis/exportAnalyses.js';

const ts = (iso) => ({ toDate: () => new Date(iso) });

const analysis = {
    source: 'E_ZAMOWIENIA', publicationNumber: '2026/BZP 1/01', status: 'done', requestedByEmail: 'a@example.com',
    result: { verdict: 'WPISAĆ', items: [{}, {}], warnings: ['w'], coverage: { missingInputs: ['x'] } },
    documents: { files: [{ status: 'ok' }, { status: 'failed' }, { status: 'ok' }] },
    usage: { costUsd: 0.0191, seconds: 3.5, cached: false },
    engine: { engineVersion: '1.1.0', promptVersion: 'abc', model: 'm' },
    finishedAt: ts('2026-11-09T10:00:00Z'), unchanged: false, documentsMaybeIncomplete: true
};
const tender = { publicationDate: '2026-11-09', title: 'Laptopy', buyerName: 'Urząd', status: 'entered', statusAt: ts('2026-11-09T12:00:00Z') };

describe('zgodność werdyktu z decyzją człowieka', () => {
    it('wszystkie kombinacje', () => {
        assert.equal(agreement('ODPUŚCIĆ', 'entered'), 'FALSZYWE_ODPUSCIC');
        assert.equal(agreement('ODPUŚCIĆ', 'toEnter'), 'FALSZYWE_ODPUSCIC');
        assert.equal(agreement('ODPUŚCIĆ', 'notToEnter'), 'zgodne');
        assert.equal(agreement('WPISAĆ', 'entered'), 'zgodne');
        assert.equal(agreement('WPISAĆ', 'notToEnter'), 'fałszywe_wpisać');
        assert.equal(agreement('SPRAWDŹ', 'toClarify'), 'zgodne');
        assert.equal(agreement('SPRAWDŹ', 'entered'), 'sprawdź');
        assert.equal(agreement('WPISAĆ', 'toClarify'), 'różne');
        assert.equal(agreement('WPISAĆ', undefined), 'brak_decyzji');
        assert.equal(agreement(null, 'entered'), 'brak_werdyktu');
    });
});

describe('wiersz eksportu', () => {
    it('łączy analizę z przetargiem i liczy pliki, pozycje i braki', () => {
        const row = buildRow('E_1', analysis, tender);
        assert.equal(row.verdict, 'WPISAĆ');
        assert.equal(row.humanStatus, 'entered');
        assert.equal(row.agreement, 'zgodne');
        assert.equal(row.items, 2);
        assert.equal(row.filesTotal, 3);
        assert.equal(row.filesFailed, 1);
        assert.equal(row.missingInputs, 1);
        assert.equal(row.costUsd, 0.0191);
        assert.equal(row.finishedAt, '2026-11-09T10:00:00.000Z');
        assert.equal(row.documentsMaybeIncomplete, true);
        assert.deepEqual(Object.keys(row), [...COLUMNS]);
    });

    it('analiza bez wyniku i bez przetargu (wygasły TTL) nie psuje eksportu', () => {
        const row = buildRow('E_2', { status: 'needs_manual', error: { code: 'UNSUPPORTED_PLATFORM' } }, undefined);
        assert.equal(row.verdict, null);
        assert.equal(row.errorCode, 'UNSUPPORTED_PLATFORM');
        assert.equal(row.agreement, 'brak_werdyktu');
        assert.equal(row.title, null);
    });
});

describe('CSV', () => {
    it('escapuje cudzysłowy, średniki i nowe linie oraz blokuje formuły Excela', () => {
        assert.equal(csvField('a;b'), '"a;b"');
        assert.equal(csvField('mówi "cześć"'), '"mówi ""cześć"""');
        assert.equal(csvField('a\nb'), '"a\nb"');
        assert.equal(csvField('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
        assert.equal(csvField('+48 123'), "'+48 123");
        assert.equal(csvField(-1), '-1'); // liczby nie są prefiksowane
        assert.equal(csvField(null), '');
        assert.equal(csvField(true), 'true');
    });

    it('nagłówek, BOM i jeden wiersz na analizę', () => {
        const csv = toCsv([buildRow('E_1', analysis, tender), buildRow('E_2', { status: 'failed' }, undefined)]);
        assert.equal(csv.startsWith('﻿docId;source;'), true);
        const lines = csv.trim().split('\r\n');
        assert.equal(lines.length, 3);
        assert.equal(lines[1].split(';').length, COLUMNS.length);
        assert.equal(lines[1].startsWith('E_1;E_ZAMOWIENIA;'), true);
    });
});

describe('podsumowanie', () => {
    it('liczy werdykty, koszt i fałszywe ODPUŚCIĆ', () => {
        const bad = buildRow('E_3', { ...analysis, result: { ...analysis.result, verdict: 'ODPUŚCIĆ' } }, tender);
        const summary = summarize([buildRow('E_1', analysis, tender), bad, buildRow('E_4', { status: 'failed' }, undefined)]);
        assert.equal(summary.total, 3);
        assert.equal(summary.withVerdict, 2);
        assert.equal(summary.falseSkips, 1);
        assert.equal(summary.costUsd, 0.0382);
        assert.deepEqual(summary.byVerdict, { 'WPISAĆ': 1, 'ODPUŚCIĆ': 1 });
    });
});
