// Testy czystej logiki czekania na dokumentację (TT-14). Wymagają zbudowanych funkcji: npm run test:unit
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { changedPaths, evaluateQuiet, parsePlatformTime, shouldScheduleStaleCheck, staleCheckTime } from '../functions/lib/analysis/waiting.js';

const at = (value) => value?.toISOString();
const NOW = new Date('2026-11-09T10:00:00Z'); // poniedziałek 11:00 w Warszawie

describe('parsePlatformTime', () => {
    it('czas bez strefy to czas polski (zima +1, lato +2), ze strefą wprost', () => {
        assert.equal(at(parsePlatformTime('2026-11-09T11:30:00')), '2026-11-09T10:30:00.000Z');
        assert.equal(at(parsePlatformTime('2026-07-01T11:30:00')), '2026-07-01T09:30:00.000Z');
        assert.equal(at(parsePlatformTime('2026-11-09T10:30:00Z')), '2026-11-09T10:30:00.000Z');
        assert.equal(at(parsePlatformTime('2026-11-09T11:30:00.1234567+01:00')), '2026-11-09T10:30:00.123Z');
    });
    it('puste i błędne wartości to null', () => {
        assert.equal(parsePlatformTime(undefined), null);
        assert.equal(parsePlatformTime('wczoraj'), null);
    });
});

describe('evaluateQuiet', () => {
    const base = { fingerprint: 'f', now: NOW, quietMinutes: 60 };
    it('ogłoszenie starsze niż 24 h jest spokojne od razu', () => {
        assert.deepEqual(evaluateQuiet({ ...base, files: [{ publishedAt: '2026-11-09T11:30:00' }], noticePublishedAt: '2026-11-08T08:00:00' }), { quiet: true });
    });
    it('najnowszy plik starszy niż próg: spokój; młodszy: czekaj do chwili plik + próg', () => {
        assert.deepEqual(evaluateQuiet({ ...base, files: [{ publishedAt: '2026-11-09T09:30:00' }, { publishedAt: '2026-11-09T09:50:00' }] }), { quiet: true });
        const waiting = evaluateQuiet({ ...base, files: [{ publishedAt: '2026-11-09T11:30:00' }] });
        assert.equal(waiting.quiet, false);
        assert.equal(at(waiting.nextCheckAt), '2026-11-09T11:30:00.000Z');
    });
    it('termin przed 9:00 przesuwa się na 9:00', () => {
        const waiting = evaluateQuiet({ ...base, now: new Date('2026-11-09T06:00:00Z'), files: [{ publishedAt: '2026-11-09T07:00:00' }] });
        assert.equal(at(waiting.nextCheckAt), '2026-11-09T08:00:00.000Z'); // 9:00 w Warszawie
    });
    it('bez dat plików: spokój dopiero przy tym samym odcisku co poprzednio', () => {
        const first = evaluateQuiet({ ...base, files: [{}] });
        assert.equal(first.quiet, false);
        assert.equal(at(first.nextCheckAt), '2026-11-09T11:00:00.000Z');
        assert.deepEqual(evaluateQuiet({ ...base, files: [{}], lastFingerprint: 'f' }), { quiet: true });
        assert.equal(evaluateQuiet({ ...base, files: [{}], lastFingerprint: 'inny' }).quiet, false);
    });
});

describe('kontrola po analizie', () => {
    it('tylko dla ogłoszeń do 48 h', () => {
        assert.equal(shouldScheduleStaleCheck('2026-11-08T10:00:00', NOW), true);
        assert.equal(shouldScheduleStaleCheck('2026-11-05T10:00:00', NOW), false);
        assert.equal(shouldScheduleStaleCheck(undefined, NOW), false);
    });
    it('następny dzień roboczy 9:00 (piątek → poniedziałek)', () => {
        assert.equal(at(staleCheckTime(NOW)), '2026-11-10T08:00:00.000Z');
        assert.equal(at(staleCheckTime(new Date('2026-11-06T10:00:00Z'))), '2026-11-09T08:00:00.000Z');
    });
    it('changedPaths: dodane i usunięte', () => {
        assert.deepEqual(changedPaths(['a', 'b'], ['b', 'c']), ['c', 'a']);
        assert.deepEqual(changedPaths(['a'], ['a']), []);
    });
});
