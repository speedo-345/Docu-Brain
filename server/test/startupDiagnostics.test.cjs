const test = require('node:test');
const assert = require('node:assert/strict');
const { startupDiagnostic } = require('../dist/services/startupDiagnostics');

test('startup diagnostics distinguish Mongo failures without disclosing credentials', () => {
    const cases = [
        [{ code: 18, message: 'bad auth mongodb+srv://user:secret@host' }, 'authentication'],
        [{ code: 13, message: 'not authorized' }, 'authorization'],
        [{ name: 'MongoParseError' }, 'invalid_uri'],
        [{ message: 'querySrv ENOTFOUND' }, 'dns'],
        [{ message: 'certificate expired' }, 'tls'],
        [{ name: 'MongooseServerSelectionError' }, 'connectivity'],
        [{ message: 'secret' }, 'unknown']
    ];
    for (const [error, category] of cases) {
        const result = startupDiagnostic('mongo_connect', error);
        assert.equal(result.category, category);
        assert.equal(result.stage, 'mongo_connect');
        assert.doesNotMatch(JSON.stringify(result), /secret|mongodb\+srv/);
    }
    assert.equal(startupDiagnostic('mongo_initialize', { code: 13 }).stage, 'mongo_initialize');
});
