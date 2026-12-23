const assert = require('node:assert/strict');
const test = require('node:test');
const { pollDocumentStatus } = require('../lib/documentStatusPolling.ts');

test('retry can start polling after the previous attempt reached a terminal state', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const seen = [];
    const observe = state => seen.push(state.status);
    const unexpected = error => assert.fail(error);

    const first = pollDocumentStatus(async () => ({ status: 'failed' }), observe, unexpected);
    await Promise.resolve();
    t.mock.timers.tick(9000);
    assert.deepEqual(seen, ['failed']);
    first();

    const results = ['processing', 'ready'];
    const stop = pollDocumentStatus(async () => ({ status: results.shift() }), observe, unexpected);
    await Promise.resolve();
    t.mock.timers.tick(3000);
    await Promise.resolve();
    t.mock.timers.tick(9000);
    assert.deepEqual(seen, ['failed', 'processing', 'ready']);
    stop();
});

test('switching documents aborts the old request and suppresses its late result', async () => {
    let resolveOld;
    let previousSignal;
    const seen = [];
    const observe = state => seen.push(state.status);
    const unexpected = error => assert.fail(error);
    const stopOld = pollDocumentStatus(signal => {
        previousSignal = signal;
        return new Promise(resolve => { resolveOld = resolve; });
    }, observe, unexpected);

    stopOld();
    const stopNew = pollDocumentStatus(async () => ({ status: 'ready' }), observe, unexpected);
    resolveOld({ status: 'failed' });
    await Promise.resolve();
    assert.equal(previousSignal.aborted, true);
    assert.deepEqual(seen, ['ready']);
    stopNew();
});

test('polling stops immediately after HTTP 404 without scheduling retries', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0;
    const errors = [];

    const stop = pollDocumentStatus(
        async () => {
            calls++;
            const err = new Error('Not Found');
            err.response = { status: 404 };
            throw err;
        },
        () => assert.fail('onStatus should not be called on 404'),
        error => errors.push(error),
    );

    await Promise.resolve();
    t.mock.timers.tick(30000);
    await Promise.resolve();
    assert.equal(calls, 1);
    assert.equal(errors.length, 1);
    stop();
});

test('polling continues retrying after transient non-404 errors', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let calls = 0;
    const seen = [];
    const errors = [];

    const stop = pollDocumentStatus(
        async () => {
            calls++;
            if (calls === 1) {
                const err = new Error('Temporary server error');
                err.response = { status: 503 };
                throw err;
            }
            return { status: 'ready' };
        },
        state => seen.push(state.status),
        error => errors.push(error),
    );

    await Promise.resolve();
    assert.equal(calls, 1);
    assert.equal(errors.length, 1);
    t.mock.timers.tick(3000);
    await Promise.resolve();
    assert.equal(calls, 2);
    assert.deepEqual(seen, ['ready']);
    stop();
});
