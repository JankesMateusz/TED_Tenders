import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { toUploadedFiles } = await import('../functions/lib/analysis/uploads.js');

const objects = (...names) => names.map(([name, size]) => ({ name, size }));

describe('toUploadedFiles', () => {
    const base = 'analysis-uploads/DOC/up123456/';

    it('zachowuje ścieżki względne, buduje gcs_uri i sortuje', () => {
        const result = toUploadedFiles('up123456', 'b', 'DOC', objects([`${base}SWZ/b.pdf`, 10], [`${base}a.docx`, 5], [`${base}SWZ/`, 0]));
        assert.deepEqual(result.files.map((f) => f.path), ['a.docx', 'SWZ/b.pdf']);
        assert.equal(result.files[0].gcsUri, 'gs://b/analysis-uploads/DOC/up123456/a.docx');
    });

    it('ignoruje obiekty spoza prefiksu i puste', () => {
        const result = toUploadedFiles('up123456', 'b', 'DOC', objects([`${base}a.pdf`, 3], ['analysis-uploads/INNY/up123456/x.pdf', 3], [`${base}pusty.pdf`, 0]));
        assert.deepEqual(result.files.map((f) => f.path), ['a.pdf']);
    });

    it('brak plików, za dużo plików i plik ponad 50 MB to błędy', () => {
        assert.throws(() => toUploadedFiles('up123456', 'b', 'DOC', []), { code: 'failed-precondition' });
        const many = Array.from({ length: 201 }, (_, i) => [`${base}f${i}.pdf`, 1]);
        assert.throws(() => toUploadedFiles('up123456', 'b', 'DOC', objects(...many)), { code: 'invalid-argument' });
        assert.throws(() => toUploadedFiles('up123456', 'b', 'DOC', objects([`${base}duzy.pdf`, 51 * 1024 * 1024])), { code: 'invalid-argument' });
    });
});
