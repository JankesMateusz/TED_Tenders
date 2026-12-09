// Polityka pobierania plików z platform: tylko platformy z wpisem `auto` są pobierane automatycznie.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DOWNLOAD_POLICY, downloadPolicyOf } from '../functions/lib/analysis/resolver/downloadPolicy.js';
import { ADAPTERS } from '../functions/lib/analysis/resolver/index.js';

describe('polityka pobierania plików', () => {
    it('automatycznie pobieramy tylko z eZamówień; platformazakupowa.pl (zakaz w regulaminie) jest ręczna', () => {
        assert.deepEqual(Object.entries(DOWNLOAD_POLICY).filter(([, policy]) => policy === 'auto').map(([platform]) => platform), ['ezamowienia']);
        assert.equal(downloadPolicyOf('platformazakupowa'), 'manual');
    });

    it('platforma spoza tabeli jest traktowana jak ręczna', () => {
        assert.equal(downloadPolicyOf('cos-nowego'), 'manual');
    });

    it('każdy adapter ma wpis w tabeli polityki', () => {
        assert.ok(ADAPTERS.length >= 7);
        assert.deepEqual(Object.keys(DOWNLOAD_POLICY).sort(), ['bazakonkurencyjnosci', 'epropublico', 'ezamawiajacy', 'ezamowienia', 'logintrade', 'platformazakupowa', 'sidaspzp']);
    });
});
