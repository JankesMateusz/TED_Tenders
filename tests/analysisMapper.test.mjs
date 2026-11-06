// Testy mappera kontraktu v1 (TT-6) na przykładach skopiowanych z Tender Explorera (functions/analysis/__fixtures__).
// Wymagają zbudowanych funkcji: npm run test:unit
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { mapResponse, RAW_MAX_BYTES } from '../functions/lib/analysis/analysisMapper.js';
import { ERROR_CODES } from '../functions/lib/analysis/contract.js';

const dir = new URL('../functions/analysis/__fixtures__/', import.meta.url);
const load = (name) => JSON.parse(readFileSync(new URL(name, dir), 'utf8'));

describe('mapper odpowiedzi silnika', () => {
    it('wszystkie przykłady odpowiedzi dają jeden z trzech wyników i nie rzucają', () => {
        const files = readdirSync(dir).filter((name) => name.startsWith('response_'));
        assert.ok(files.length >= 5);
        for (const name of files) assert.ok(['done', 'unchanged', 'failed'].includes(mapResponse(load(name)).kind), name);
    });

    it('done: camelCase, pozycje, pokrycie i koszt', () => {
        const mapped = mapResponse(load('response_done.json'));
        assert.equal(mapped.kind, 'done');
        assert.equal(mapped.result.verdict, 'WPISAĆ');
        assert.equal(mapped.result.procedureType, 'PRZETARG');
        assert.equal(mapped.result.items[0].sourceFile, 'SWZ/Załącznik nr 2 - OPZ.txt');
        assert.equal(mapped.result.items[0].location, null); // v1: brak pola oznacza null
        assert.equal(mapped.result.items[0].quantityConflict, false); // pusty napis = brak konfliktu
        assert.deepEqual(mapped.result.coverage.missingInputs, []);
        assert.equal(mapped.usage.thinkingTokens, 900);
        assert.equal(mapped.usage.costUsd, 0.0191);
        assert.equal(mapped.engine.engineVersion, '1.1.0');
        assert.equal(mapped.inputHash.startsWith('sha256:'), true);
        assert.equal(mapped.downloads[0].bytes, 105);
    });

    it('wynik nie zawiera surowego extraction, jest ono osobno w raw', () => {
        const mapped = mapResponse(load('response_done.json'));
        assert.equal('extraction' in mapped.result, false);
        assert.equal(mapped.raw.truncated, false);
        assert.ok(mapped.raw.extraction.items);
    });

    it('done z missing_inputs: braki zostają widoczne, pobranie nieudane ma kod HTTP', () => {
        const mapped = mapResponse(load('response_done_missing_inputs.json'));
        assert.equal(mapped.kind, 'done');
        assert.equal(mapped.result.verdict, 'SPRAWDŹ');
        assert.deepEqual(mapped.result.coverage.missingInputs, ['Część 1/formularz cenowy.txt']);
        const failed = mapped.downloads.find((d) => d.status === 'failed');
        assert.equal(failed.httpStatus, 503);
        assert.equal(failed.bytes, null);
    });

    it('unchanged: bez wyniku, z odciskiem', () => {
        const mapped = mapResponse(load('response_unchanged.json'));
        assert.equal(mapped.kind, 'unchanged');
        assert.equal('result' in mapped, false);
        assert.ok(mapped.inputHash);
    });

    it('failed: kod, komunikat i retryable przechodzą bez zmian', () => {
        const model = mapResponse(load('response_failed_model.json'));
        assert.deepEqual(model.error, { code: 'MODEL_UNAVAILABLE', message: 'Model jest chwilowo niedostępny, spróbuj później.', retryable: true });
        const download = mapResponse(load('response_failed_download.json'));
        assert.equal(download.error.code, 'DOWNLOAD_FAILED');
        assert.equal(download.downloads.length, 2);
    });

    it('nieznany kod błędu i odpowiedź niezgodna z kontraktem kończą się INTERNAL, nie sukcesem', () => {
        const unknown = mapResponse({ ...load('response_failed_model.json'), error: { code: 'COS_NOWEGO', message: 'x', retryable: true } });
        assert.equal(unknown.error.code, 'INTERNAL');
        const noResult = mapResponse({ ...load('response_done.json'), result: null });
        assert.equal(noResult.kind, 'failed');
        assert.equal(noResult.error.code, 'INTERNAL');
        assert.equal(noResult.error.retryable, false);
    });

    it('quantity_conflict jako niepusty napis albo true daje true', () => {
        const base = load('response_done.json');
        for (const value of ['2 szt. w OPZ, 3 w formularzu', true]) {
            const response = structuredClone(base);
            response.result.items[0].quantity_conflict = value;
            assert.equal(mapResponse(response).result.items[0].quantityConflict, true);
        }
    });

    it('duże extraction nie jest zapisywane i dostaje flagę truncated', () => {
        const response = structuredClone(load('response_done.json'));
        response.result.extraction = { blob: 'x'.repeat(RAW_MAX_BYTES + 10) };
        const mapped = mapResponse(response);
        assert.equal(mapped.raw.truncated, true);
        assert.equal(mapped.raw.extraction, null);
    });

    it('słownik kodów błędów nie ma duplikatów', () => {
        assert.equal(new Set(ERROR_CODES).size, ERROR_CODES.length);
    });
});
