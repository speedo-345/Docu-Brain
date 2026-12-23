const assert = require('node:assert/strict');
const { test } = require('node:test');
const { publicDemoBudget } = require('../dist/middleware/publicDemoBudget');
const previous = process.env.PUBLIC_DEMO_MODE;
function response() {
    return {
        statusCode: 200, headers: {},
        status(code) { this.statusCode = code; return this; },
        set(key, value) { this.headers[key] = value; return this; },
        json(value) { this.body = value; return this; }
    };
}
test('public demo budgets bound usage across accounts, preserve counters and fail closed', async () => {
    process.env.PUBLIC_DEMO_MODE = 'true';
    process.env.PUBLIC_DEMO_CHAT_DAILY = '2';
    process.env.PUBLIC_DEMO_CHAT_PER_USER_DAILY = '1';
    const counts = new Map();
    const consume = async (key, limit) => {
        const n = counts.get(key) || 0;
        if (n >= limit) return false;
        counts.set(key, n + 1);
        return true;
    };
    let nextCalls = 0;
    const invoke = async (middleware, owner) => {
        const res = response();
        await middleware({ user: { _id: owner } }, res, () => nextCalls++);
        return res;
    };
    try {
        const budget = publicDemoBudget('chat', consume);
        assert.equal((await invoke(budget, 'a')).statusCode, 200);
        assert.equal((await invoke(budget, 'a')).statusCode, 429);
        assert.equal((await invoke(publicDemoBudget('chat', consume), 'b')).statusCode, 200);
        assert.equal((await invoke(budget, 'c')).statusCode, 429);
        assert.equal(nextCalls, 2);
        const unavailable = publicDemoBudget('chat', async () => { throw new Error('database'); });
        assert.equal((await invoke(unavailable, 'd')).statusCode, 503);
        process.env.PUBLIC_DEMO_MODE = 'false';
        assert.equal((await invoke(unavailable, 'd')).statusCode, 200);
        assert.equal(nextCalls, 3);
    } finally {
        if (previous === undefined) delete process.env.PUBLIC_DEMO_MODE;
        else process.env.PUBLIC_DEMO_MODE = previous;
        delete process.env.PUBLIC_DEMO_CHAT_DAILY;
        delete process.env.PUBLIC_DEMO_CHAT_PER_USER_DAILY;
    }
});
