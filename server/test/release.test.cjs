const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const { Readable, PassThrough } = require('node:stream');
const test = require('node:test');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const app = require('../dist/index').default;
const Document = require('../dist/models/Document').default;
const User = require('../dist/models/User').default;
const { uploadDir } = require('../dist/middleware/upload');
const { readEvents } = require('../dist/services/answerEvents');

test('answer events survive split UTF-8 characters and frame delimiters', async () => {
    const payload = Buffer.from('data: {"type":"token","data":"café"}\n\ndata: {"type":"done"}\n\n');
    const bytes = Array.from(payload, byte => Buffer.from([byte]));
    const events = await Array.fromAsync(readEvents(Readable.from(bytes).setEncoding('utf8')));
    assert.deepEqual(events, [{ type: 'token', data: 'café' }, { type: 'done' }]);
});

test('truncated answer frames fail explicitly', async () => {
    await assert.rejects(Array.fromAsync(readEvents(Readable.from(['data: {"type":']))), /Incomplete/);
});

test('document file, status, retry and search require the document owner', async t => {
    const owner = new mongoose.Types.ObjectId().toString();
    const otherUser = new mongoose.Types.ObjectId().toString();
    const docId = new mongoose.Types.ObjectId().toString();
    const filename = `${randomUUID()}.pdf`;
    const file = path.join(uploadDir, filename);
    const pdf = '%PDF-1.4\n';
    await fs.writeFile(file, pdf, { flag: 'wx' });
    t.after(() => fs.unlink(file));
    const secret = 'test signing secret';
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });
    t.mock.method(User, 'findById', id => ({
        select: async () => [owner, otherUser].includes(id) ? { _id: id } : null
    }));
    t.mock.method(Document, 'findOne', ({ _id, userId }) => ({
        then: resolve => resolve(_id === docId && userId === owner ? { filename, status: 'failed' } : null),
        select: async () => _id === docId && userId === owner ? { filename, status: 'failed' } : null
    }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/docs`;
    const authorization = id => `Bearer ${jwt.sign({ id }, secret)}`;

    assert.equal((await fetch(`${base}/${docId}/file`)).status, 401);
    for (const [path, method] of [[`${docId}/file`, 'GET'], [`${docId}/status`, 'GET'], [`${docId}/retry`, 'POST'], ['search', 'POST']]) {
        const response = await fetch(`${base}/${path}`, {
            method,
            headers: { Authorization: authorization(otherUser), 'Content-Type': 'application/json' },
            body: path === 'search' ? JSON.stringify({ docId, query: 'Test question' }) : undefined
        });
        assert.equal(response.status, 404, path);
    }

    const status = await fetch(`${base}/${docId}/status`, { headers: { Authorization: authorization(owner) } });
    assert.equal(status.status, 200);
    assert.equal((await status.json()).status, 'failed');
    const ownerFile = await fetch(`${base}/${docId}/file`, { headers: { Authorization: authorization(owner) } });
    assert.equal(ownerFile.status, 200);
    assert.equal(ownerFile.headers.get('content-type'), 'application/pdf');
    assert.equal(await ownerFile.text(), pdf);

    const form = new FormData();
    form.set('pdf', new Blob(['wrong format'], { type: 'application/pdf' }), 'fake.pdf');
    const upload = await fetch(`${base}/upload`, {
        method: 'POST', headers: { Authorization: authorization(owner) }, body: form
    });
    assert.equal(upload.status, 400);
    assert.equal((await upload.json()).error, 'Upload a valid PDF file.');

});

test('chat restores the completed answer, citation, and chart and rejects a failed stream', async t => {
    const axios = require('axios');
    const Message = require('../dist/models/Message').default;
    const userId = new mongoose.Types.ObjectId().toString();
    const docId = new mongoose.Types.ObjectId().toString();
    const filename = 'sample.pdf';
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test signing secret';
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });
    t.mock.method(User, 'findById', () => ({ select: async () => ({ _id: userId }) }));
    t.mock.method(Document, 'findOne', async () => ({ filename, status: 'ready' }));
    const saved = [];
    t.mock.method(Message, 'findOne', filter => ({
        sort: () => ({ lean: async () => saved.find(message => message.turnId === filter.turnId && message.role === filter.role) ?? null })
    }));
    t.mock.method(Message, 'find', filter => ({
        sort: () => ({ limit: () => ({ lean: async () => filter._id
            ? saved.slice(0, -1).toReversed()
            : saved.toReversed().map(message => new Message(message).toObject())
        }) })
    }));
    t.mock.method(Message, 'create', async message => {
        saved.push(message);
        return { _id: new mongoose.Types.ObjectId() };
    });

    const turnId = randomUUID();
    const chart = { chart_type: 'bar', title: 'Totals', labels: ['Jan'], datasets: [{ label: 'Total', data: [4] }] };
    const chartEvent = `data: ${JSON.stringify({ type: 'chart', data: chart })}\n\n`;
    const citationVerification = { status: 'partial', issues: ['One claim lacks support.'] };
    const verificationEvent = `data: ${JSON.stringify({ type: 'citation_verification', data: citationVerification })}\n\n`;
    const chunks = ['data: {"type":"results","data":[{"filename":"sample.pdf","page":2,"score":0.9,"text":"Citation","citation_id":"S1"},{"filename":"sample.pdf","page":3,"score":0.8,"text":"Second citation","citation_id":"S2"},{"filename":"sample.pdf","page":4,"score":0.7,"text":"Unused evidence","citation_id":"S3"}]}\n\n',
        'data: {"type":"chart","data":{"title":"Malformed chart"}}\n\n', chartEvent,
        'data: {"type":"to', 'ken","data":"Answer [S1, S2]"}\n\n', verificationEvent, 'data: {"type":"done"}\n\n'];
    const upstream = t.mock.method(axios, 'post', async () => ({ data: Readable.from(chunks.map(chunk => Buffer.from(chunk))) }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/api/docs/search`;
    const send = (id = turnId, query = 'Test question') => fetch(url, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${jwt.sign({ id: userId }, process.env.JWT_SECRET)}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ docId, query, turnId: id })
    });
    const response = await send();
    assert.equal(response.status, 200);
    const streamed = await response.text();
    assert.match(streamed, /"type":"done"/);
    assert.ok(streamed.includes(chartEvent));
    assert.ok(streamed.includes(verificationEvent));
    assert.doesNotMatch(streamed, /Malformed chart/);
    assert.deepEqual(saved[1], {
        documentId: docId, role: 'assistant', content: 'Answer [S1, S2]', turnId,
        sources: [
            { textSnippet: 'Citation', score: 0.9, pageNumber: 2, filename, citationId: 'S1', cited: true },
            { textSnippet: 'Second citation', score: 0.8, pageNumber: 3, filename, citationId: 'S2', cited: true },
            { textSnippet: 'Unused evidence', score: 0.7, pageNumber: 4, filename, citationId: 'S3', cited: false }
        ],
        chart,
        citationVerification
    });

    const history = await fetch(`http://127.0.0.1:${server.address().port}/api/docs/${docId}/chat`, {
        headers: { Authorization: `Bearer ${jwt.sign({ id: userId }, process.env.JWT_SECRET)}` }
    });
    assert.equal(history.status, 200);
    const [question, answer] = await history.json();
    assert.equal(question.chart, undefined);
    assert.equal(question.turnId, turnId);
    assert.equal(answer.turnId, turnId);
    assert.deepEqual(answer.chart, chart);
    assert.deepEqual(answer.citationVerification, citationVerification);
    assert.deepEqual(answer.sources.map(source => [source.citationId, source.cited]), [['S1', true], ['S2', true], ['S3', false]]);

    const replay = await (await send()).text();
    assert.ok(replay.includes(chartEvent));
    assert.ok(replay.includes(verificationEvent));
    assert.match(replay, /"data":"Answer \[S1, S2\]"/);
    assert.match(replay, /"type":"done"/);
    assert.equal(upstream.mock.callCount(), 1);
    assert.equal(saved.length, 2);
    assert.equal((await send(turnId, 'Different question')).status, 409);

    chunks.splice(0, chunks.length, chartEvent, 'data: {"type":"error","data":"internal details"}\n\n');
    const failed = await (await send(randomUUID())).text();
    assert.deepEqual(upstream.mock.calls[1].arguments[1].history, [
        { role: 'user', content: 'Test question' },
        { role: 'assistant', content: 'Answer [S1, S2]' }
    ]);
    assert.match(failed, /"type":"error"/);
    assert.doesNotMatch(failed, /internal details|"type":"done"/);
    assert.equal(saved.filter(message => message.role === 'assistant').length, 1);
    upstream.mock.mockImplementationOnce(async () => {
        throw Object.assign(new Error('private provider detail'), {
            isAxiosError: true, response: { status: 429, data: Readable.from([]) }
        });
    });
    const quota = await send(randomUUID());
    assert.equal(quota.status, 429);
    assert.equal(quota.headers.get('retry-after'), '60');
    assert.match((await quota.json()).error, /rate limit/);
});

test('duplicate submissions and disconnects preserve one retryable chat turn', async t => {
    const axios = require('axios');
    const Message = require('../dist/models/Message').default;
    const userId = new mongoose.Types.ObjectId().toString();
    const docId = new mongoose.Types.ObjectId().toString();
    const turnId = randomUUID();
    const secret = 'test signing secret';
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });
    t.mock.method(User, 'findById', () => ({ select: async () => ({ _id: userId }) }));
    t.mock.method(Document, 'findOne', async () => ({ filename: 'sample.pdf', status: 'ready' }));
    const saved = [];
    t.mock.method(Message, 'findOne', filter => ({
        sort: () => ({ lean: async () => saved.find(message => message.documentId === filter.documentId &&
            message.turnId === filter.turnId && message.role === filter.role) ?? null })
    }));
    t.mock.method(Message, 'find', filter => ({
        sort: () => ({ limit: () => ({ lean: async () => saved.filter(message => String(message._id) !== String(filter._id.$ne)) }) })
    }));
    t.mock.method(Message, 'create', async data => {
        const message = { ...data, _id: new mongoose.Types.ObjectId() };
        saved.push(message);
        return message;
    });

    let mode = 'before-headers';
    let upstreamSignal;
    let stream;
    let started;
    let cancelled;
    const upstreamStarted = new Promise(resolve => { started = resolve; });
    const upstreamCancelled = new Promise(resolve => { cancelled = resolve; });
    const upstream = t.mock.method(axios, 'post', async (_url, body, options) => {
        assert.deepEqual(body.history, []);
        upstreamSignal = options.signal;
        if (mode === 'before-headers') {
            return new Promise((resolve, reject) => {
                options.signal.addEventListener('abort', () => {
                    cancelled();
                    reject(new Error('Cancelled before headers'));
                }, { once: true });
                started();
            });
        }
        if (mode === 'streaming') {
            stream = new PassThrough();
            stream.write('data: {"type":"token","data":"Partial"}\n\n');
            return { data: stream };
        }
        return { data: Readable.from(['data: {"type":"token","data":"Complete"}\n\ndata: {"type":"done"}\n\n']) };
    });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/api/docs/search`;
    const send = signal => fetch(url, {
        method: 'POST', headers: { Authorization: `Bearer ${jwt.sign({ id: userId }, secret)}`,
            'Content-Type': 'application/json' },
        body: JSON.stringify({ docId, query: 'One question', turnId }),
        signal
    });

    const firstController = new AbortController();
    const first = send(firstController.signal);
    const firstRejected = assert.rejects(first, { name: 'AbortError' });
    await upstreamStarted;
    assert.equal((await send()).status, 409);
    assert.equal(upstream.mock.callCount(), 1);
    firstController.abort();
    await firstRejected;
    await upstreamCancelled;
    await new Promise(setImmediate);
    assert.equal(upstreamSignal.aborted, true);
    assert.equal(saved.length, 1);

    mode = 'streaming';
    const secondController = new AbortController();
    const response = await send(secondController.signal);
    assert.equal(response.status, 200);
    const reader = response.body.getReader();
    assert.match(Buffer.from((await reader.read()).value).toString(), /Partial/);
    const closed = once(stream, 'close');
    secondController.abort();
    await closed;
    await new Promise(setImmediate);
    assert.equal(upstreamSignal.aborted, true);
    assert.equal(stream.destroyed, true);
    assert.equal(saved.length, 1);

    mode = 'complete';
    const final = await send();
    assert.equal(final.status, 200);
    assert.match(await final.text(), /"type":"done"/);
    assert.deepEqual(saved.map(message => [message.role, message.content]), [
        ['user', 'One question'], ['assistant', 'Complete']
    ]);
    assert.equal(upstream.mock.callCount(), 3);
});

test('authentication rejects non-string credentials', async t => {
    const findUser = t.mock.method(User, 'findOne', () => {
        throw new Error('Invalid credentials must be rejected before querying MongoDB');
    });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api`;
    for (const route of ['login', 'register']) {
        const response = await fetch(`${base}/${route}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'Demo', email: ['demo@example.com'], password: 'sample' })
        });
        assert.equal(response.status, 400);
        const empty = await fetch(`${base}/${route}`, { method: 'POST' });
        assert.equal(empty.status, 400);
    }
    assert.equal(findUser.mock.callCount(), 0);
});

test('request tracing uses generated IDs and excludes private request values', async t => {
    const logs = t.mock.method(console, 'info', () => {});
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    const first = await fetch(`${base}/health?private=do-not-log-query`, {
        headers: { 'X-Request-ID': 'do-not-trust-client-id', Authorization: 'Bearer do-not-log-token' }
    });
    await first.json();
    const second = await fetch(`${base}/api/docs/list`);
    await second.json();
    const ids = [first, second].map(response => response.headers.get('x-request-id'));
    for (const id of ids) assert.match(id, /^[a-f0-9-]{36}$/);
    assert.notEqual(ids[0], ids[1]);
    const records = logs.mock.calls.map(call => JSON.parse(call.arguments[0]));
    assert.deepEqual(records.map(record => record.requestId), ids);
    assert.deepEqual(records.map(record => record.status), [200, 401]);
    assert.ok(records.every(record => record.event === 'http_request' && record.outcome === 'completed' && record.durationMs >= 0));
    assert.doesNotMatch(JSON.stringify(records), /do-not-log|do-not-trust/);
});

test('login normalizes email consistently with registration', async t => {
    const findUser = t.mock.method(User, 'findOne', async () => null);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: ' Demo@Example.COM ', password: 'sample' })
    });
    assert.equal(response.status, 400);
    assert.deepEqual(findUser.mock.calls[0].arguments[0], { email: 'demo@example.com' });
});

test('authentication preserves valid sessions during database failure and rejects invalid credentials', async t => {
    const userId = new mongoose.Types.ObjectId().toString();
    const secret = 'test authentication secret';
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });
    let lookupState = 'unavailable';
    const lookup = t.mock.method(User, 'findById', id => ({
        select: async () => {
            assert.equal(id, userId);
            if (lookupState === 'unavailable') throw new Error('Database connection lost');
            return lookupState === 'missing' ? null : { _id: userId };
        }
    }));
    const list = t.mock.method(Document, 'find', () => ({
        select: () => ({ sort: async () => [] })
    }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/api/docs/list`;
    const request = token => fetch(url, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    const valid = jwt.sign({ id: userId }, secret);
    const expired = jwt.sign({ id: userId }, secret, { expiresIn: -1 });
    const badSignature = jwt.sign({ id: userId }, 'different test secret');
    const badId = jwt.sign({ id: 'invalid-id' }, secret);
    for (const token of [undefined, expired, badSignature, badId, 'invalid-token']) {
        assert.equal((await request(token)).status, 401);
    }
    assert.equal(lookup.mock.callCount(), 0);
    const unavailable = await request(valid);
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), { error: 'Unable to verify your session right now. Please try again.' });
    assert.equal(list.mock.callCount(), 0);

    lookupState = 'available';
    const recovered = await request(valid);
    assert.equal(recovered.status, 200);
    assert.deepEqual(await recovered.json(), []);
    assert.equal(list.mock.callCount(), 1);

    lookupState = 'missing';
    assert.equal((await request(valid)).status, 401);
    assert.equal(list.mock.callCount(), 1);
});

test('readiness distinguishes dependency failures from process health and recovers', async t => {
    const axios = require('axios');
    let connected = true;
    let mongoAvailable = true;
    let aiAvailable = true;
    // Mongoose defines readyState as a non-configurable inherited accessor.
    // Node's mock.getter shadows it with a non-configurable own property,
    // then throws when restoring it; explicitly create a reversible shadow.
    const connection = mongoose.connection;
    const previousReadyState = Object.getOwnPropertyDescriptor(connection, 'readyState');
    Object.defineProperty(connection, 'readyState', { configurable: true, get: () => connected ? 1 : 0 });
    t.after(() => {
        if (previousReadyState) Object.defineProperty(connection, 'readyState', previousReadyState);
        else delete connection.readyState;
    });
    const previousDb = mongoose.connection.db;
    t.after(() => { mongoose.connection.db = previousDb; });
    let pingCalls = 0;
    mongoose.connection.db = {
        admin: () => ({
            command: async (command, options) => {
                assert.deepEqual(command, { ping: 1 });
                assert.equal(options.timeoutMS, 2000);
                pingCalls++;
                if (!mongoAvailable) throw new Error('private database details');
                return { ok: 1 };
            }
        })
    };
    t.mock.method(axios, 'get', async (_url, options) => {
        assert.equal(options.timeout, 4000);
        if (!aiAvailable) throw new Error('private provider details');
        return { data: { status: 'ready' } };
    });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    async function check(status, mongo, ai) {
        const response = await fetch(`${base}/ready`);
        assert.equal(response.status, status);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.deepEqual(await response.json(), {
            status: status === 200 ? 'ready' : 'unavailable',
            checks: { mongo, ai }
        });
    }
    await check(200, 'ok', 'ok');
    mongoAvailable = false;
    await check(503, 'unavailable', 'ok');
    aiAvailable = false;
    await check(503, 'unavailable', 'unavailable');
    assert.equal((await fetch(`${base}/health`)).status, 200);
    connected = false;
    const calls = pingCalls;
    await check(503, 'unavailable', 'unavailable');
    assert.equal(pingCalls, calls);
    connected = mongoAvailable = aiAvailable = true;
    await check(200, 'ok', 'ok');
});

test('shutdown drains briefly then closes stuck HTTP connections before disconnecting MongoDB', async t => {
    const { createServer } = require('node:http');
    const { stop } = require('../dist/index');
    const server = createServer((_req, res) => {
        res.setHeader('Content-Type', 'text/event-stream');
        res.write('data: partial\n\n');
    });
    t.after(() => { server.closeAllConnections(); server.close(); });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const response = await fetch(`http://127.0.0.1:${server.address().port}`);
    const rejected = assert.rejects(response.text());
    const disconnect = t.mock.method(mongoose, 'disconnect', async () => {
        assert.equal(server.listening, false);
    });
    await stop(server, 20);
    await rejected;
    assert.equal(disconnect.mock.callCount(), 1);
});

test('startup marks only interrupted indexing jobs failed before listening', async t => {
    const { start } = require('../dist/index');
    const saved = { ...process.env };
    Object.assign(process.env, { MONGO_URI: 'mongodb://example.invalid/test', JWT_SECRET: 'test only',
        PYTHON_URI: 'http://127.0.0.1:1', PORT: '0' });
    t.after(() => {
        for (const key of ['MONGO_URI', 'JWT_SECRET', 'PYTHON_URI', 'PORT']) {
            if (saved[key] === undefined) delete process.env[key];
            else process.env[key] = saved[key];
        }
    });
    const documents = [{ status: 'processing' }, { status: 'ready' }, { status: 'deleting' }];
    let connected = false;
    t.mock.method(mongoose, 'connect', async () => { connected = true; });
    t.mock.method(Document, 'updateMany', async (filter, update) => {
        assert.ok(connected);
        for (const document of documents) {
            if (document.status === filter.status) Object.assign(document, update.$set);
        }
    });
    const server = await start();
    t.after(() => server.close());
    await once(server, 'listening');
    assert.deepEqual(documents.map(document => document.status), ['failed', 'ready', 'deleting']);
});

test('deletion keeps a retryable record on vector and partial local failures', async t => {
    const axios = require('axios');
    const Message = require('../dist/models/Message').default;
    const owner = new mongoose.Types.ObjectId().toString();
    const id = new mongoose.Types.ObjectId().toString();
    const filename = `${randomUUID()}.pdf`;
    const file = path.join(uploadDir, filename);
    await fs.writeFile(file, '%PDF-1.4\n', { flag: 'wx' });
    t.after(() => fs.rm(file, { force: true }));
    const secret = 'test signing secret';
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });

    let record = { _id: id, filename, status: 'processing' };
    t.mock.method(User, 'findById', () => ({ select: async () => ({ _id: owner }) }));
    t.mock.method(Document, 'findOne', async ({ _id, userId }) => _id === id && userId === owner ? record : null);
    t.mock.method(Document, 'findOneAndUpdate', async (filter, { $set }) => {
        if (!record || record.status === filter.status.$ne) return null;
        Object.assign(record, $set);
        return record;
    });
    t.mock.method(Document, 'deleteOne', async () => { record = null; });
    let history = true;
    let failHistory = true;
    t.mock.method(Message, 'deleteMany', async () => {
        if (failHistory) throw new Error('Temporary failure');
        history = false;
    });
    let failVectors = true;
    let vectorCalls = 0;
    t.mock.method(axios, 'post', async () => {
        vectorCalls++;
        return { data: failVectors ? { error: 'Legacy failure' } : { status: 'deleted' } };
    });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const remove = () => fetch(`http://127.0.0.1:${server.address().port}/api/docs/${id}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${jwt.sign({ id: owner }, secret)}` }
    });

    assert.equal((await remove()).status, 409);
    assert.equal(vectorCalls, 0);
    record.status = 'ready';
    assert.equal((await remove()).status, 502);
    assert.equal(record.status, 'deleting');
    assert.ok(await fs.stat(file));
    assert.ok(history);

    failVectors = false;
    assert.equal((await remove()).status, 500);
    await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    assert.equal(record.status, 'deleting');
    failHistory = false;
    assert.equal((await remove()).status, 200);
    assert.equal(record, null);
    assert.equal(history, false);
    assert.equal(vectorCalls, 3);
});

test('indexing recovers from transient status write failures and makes exhausted jobs actionable', async t => {
    const { saveIndexingStatus } = require('../dist/controllers/docController');
    const docId = new mongoose.Types.ObjectId().toString();
    const owner = new mongoose.Types.ObjectId().toString();
    let docStatus = 'processing';
    let attempts = 0;

    t.mock.method(Document, 'updateOne', async (_filter, { $set }) => {
        attempts++;
        if (attempts < 3) throw new Error('Transient MongoDB write failure');
        docStatus = $set.status;
        return { modifiedCount: 1 };
    });

    const saved = await saveIndexingStatus(docId, 'ready', [1, 1, 1]);
    assert.equal(saved, true);
    assert.equal(docStatus, 'ready');
    assert.equal(attempts, 3);

    // Exhausted writes leave a pending recovery that getDocumentStatus persists when DB recovers
    docStatus = 'processing';
    let failAll = true;
    t.mock.method(Document, 'updateOne', async (_filter, { $set }) => {
        if (failAll) throw new Error('MongoDB unavailable');
        docStatus = $set.status;
        return { modifiedCount: 1 };
    });
    const exhausted = await saveIndexingStatus(docId, 'ready', [1]);
    assert.equal(exhausted, false);
    assert.equal(docStatus, 'processing');

    failAll = false;
    const secret = 'test signing secret';
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });
    t.mock.method(User, 'findById', () => ({ select: async () => ({ _id: owner }) }));
    t.mock.method(Document, 'findOne', () => ({
        select: async () => ({ _id: docId, filename: 'slow.pdf', status: docStatus })
    }));

    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const statusRes = await fetch(`http://127.0.0.1:${server.address().port}/api/docs/${docId}/status`, {
        headers: { Authorization: `Bearer ${jwt.sign({ id: owner }, secret)}` }
    });
    assert.equal(statusRes.status, 200);
    assert.equal((await statusRes.json()).status, 'ready');
    assert.equal(docStatus, 'ready');
});

test('indexing timeout and API restart reconcile the vector outcome without restarting active work', async t => {
    const axios = require('axios');
    const { indexDocument } = require('../dist/controllers/docController');
    const owner = new mongoose.Types.ObjectId().toString();
    const id = new mongoose.Types.ObjectId().toString();
    const filename = `${randomUUID()}.pdf`;
    const file = path.join(uploadDir, filename);
    await fs.writeFile(file, '%PDF-1.4\n', { flag: 'wx' });
    t.after(() => fs.rm(file, { force: true }));
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test signing secret';
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });
    const record = { _id: id, userId: owner, filename, status: 'processing', updatedAt: new Date() };
    const write = t.mock.method(Document, 'updateOne', async (filter, update) => {
        if (filter.status !== record.status ||
            (filter.updatedAt && +filter.updatedAt !== +record.updatedAt)) return { modifiedCount: 0 };
        Object.assign(record, update.$set ?? update);
        record.updatedAt = new Date(+record.updatedAt + 1);
        return { modifiedCount: 1 };
    });
    t.mock.method(User, 'findById', () => ({ select: async () => ({ _id: owner }) }));
    t.mock.method(Document, 'findOne', () => ({
        select: async () => ({ ...record }),
        then: resolve => resolve({ ...record })
    }));
    let engineStage = { stage: 'queued', active: true };
    t.mock.method(axios, 'get', async (url, options) => {
        assert.ok(url.endsWith(`/status/${filename}`));
        assert.equal(options.params.user_id, owner);
        return { data: engineStage };
    });
    const upload = t.mock.method(axios, 'post', async () => { throw new Error('HTTP response lost'); });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/docs/${id}`;
    const headers = { Authorization: `Bearer ${jwt.sign({ id: owner }, process.env.JWT_SECRET)}` };
    const poll = async () => {
        const response = await fetch(`${base}/status`, { headers });
        assert.equal(response.status, 200);
        return (await response.json()).status;
    };

    await indexDocument(id, file, filename, owner, false, []);
    assert.equal(record.status, 'processing');
    assert.equal(write.mock.callCount(), 0);
    assert.equal(await poll(), 'processing');
    engineStage = { stage: 'uploading', active: true };

    // Express restarted and marked the abandoned Mongo record failed; FastAPI survived.
    record.status = 'failed';
    assert.equal(await poll(), 'processing');
    engineStage = { stage: 'complete', active: false };
    assert.equal(await poll(), 'ready');
    assert.equal(record.status, 'ready');
    assert.equal(upload.mock.callCount(), 1);

    // A lost completed response should also recover directly on retry.
    record.status = 'failed';
    const retry = await fetch(`${base}/retry`, { method: 'POST', headers });
    assert.equal(retry.status, 200);
    assert.equal(record.status, 'ready');
    assert.equal(upload.mock.callCount(), 1);

    // Losing the engine during a running write leaves an actionable failed record.
    record.status = 'processing';
    engineStage = { stage: 'unknown', active: false };
    assert.equal(await poll(), 'failed');
    assert.equal(record.status, 'failed');

    // A status response that was in flight when deletion started cannot revive the record.
    let releaseStatus;
    let statusRequested;
    const requested = new Promise(resolve => { statusRequested = resolve; });
    t.mock.method(axios, 'get', () => {
        statusRequested();
        return new Promise(resolve => { releaseStatus = resolve; });
    });
    const delayedPoll = poll();
    await requested;
    record.status = 'deleting';
    record.updatedAt = new Date(+record.updatedAt + 1);
    releaseStatus({ data: { stage: 'complete', active: false } });
    assert.equal(await delayedPoll, 'deleting');
    assert.equal(record.status, 'deleting');
});

test('isMessageChart rejects incomplete series and preserves real zeroes', () => {
    const { isMessageChart } = require('../dist/controllers/docController');

    assert.equal(isMessageChart({
        chart_type: 'bar',
        title: 'Incomplete',
        labels: ['Q1', 'Q2', 'Q3'],
        datasets: [{ label: 'Sales', data: [10, 20] }]
    }), false);

    assert.equal(isMessageChart({
        chart_type: 'line',
        title: 'Valid with zero',
        labels: ['Q1', 'Q2'],
        datasets: [{ label: 'Sales', data: [0, 25] }]
    }), true);
});

test('chat history enforces maximum page size and validates before cursor', async t => {
    const Message = require('../dist/models/Message').default;
    const owner = new mongoose.Types.ObjectId().toString();
    const docId = new mongoose.Types.ObjectId().toString();
    const secret = 'test signing secret';
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });

    let capturedLimit;
    let capturedFilter;
    t.mock.method(User, 'findById', () => ({ select: async () => ({ _id: owner }) }));
    t.mock.method(Document, 'findOne', async ({ _id, userId }) =>
        _id === docId && userId === owner ? { _id: docId, userId: owner } : null
    );
    t.mock.method(Message, 'find', filter => ({
        sort: () => ({
            limit: (n) => {
                capturedLimit = n;
                capturedFilter = filter;
                return { lean: async () => [] };
            }
        })
    }));

    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api/docs/${docId}/chat`;
    const headers = { Authorization: `Bearer ${jwt.sign({ id: owner }, secret)}` };

    const res = await fetch(`${base}?limit=500`, { headers });
    assert.equal(res.status, 200);
    assert.equal(capturedLimit, 100);

    const badCursor = await fetch(`${base}?before=not-a-date`, { headers });
    assert.equal(badCursor.status, 400);

    const timestamp = new Date('2026-01-01T00:00:00.000Z');
    const beforeId = new mongoose.Types.ObjectId().toString();
    const cursor = new URLSearchParams({ before: timestamp.toISOString(), beforeId });
    const nextPage = await fetch(`${base}?${cursor}`, { headers });
    assert.equal(nextPage.status, 200);
    assert.deepEqual(capturedFilter, {
        documentId: docId,
        $or: [
            { createdAt: { $lt: timestamp } },
            { createdAt: timestamp, _id: { $lt: beforeId } }
        ]
    });

    cursor.set('beforeId', 'bad-id');
    assert.equal((await fetch(`${base}?${cursor}`, { headers })).status, 400);
});

test('authentication rate limits repeated login attempts while allowing normal sign-in', async t => {
    t.mock.method(User, 'findOne', async () => null);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/api/login`;

    const statuses = [];
    for (let i = 0; i < 11; i++) {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.77' },
            body: JSON.stringify({ email: 'reviewer@example.com', password: 'wrong' })
        });
        statuses.push(res.status);
    }

    assert.equal(statuses.slice(0, 10).every(code => code === 400), true);
    assert.equal(statuses[10], 429);
});

test('debate saves advocate, critic and verdict with the assistant message and restores them on reload', async t => {
    const axios = require('axios');
    const Message = require('../dist/models/Message').default;
    const userId = new mongoose.Types.ObjectId().toString();
    const docId = new mongoose.Types.ObjectId().toString();
    const filename = 'debate.pdf';
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test signing secret';
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });
    t.mock.method(User, 'findById', () => ({ select: async () => ({ _id: userId }) }));
    t.mock.method(Document, 'findOne', async () => ({ filename, status: 'ready' }));
    const saved = [];
    t.mock.method(Message, 'findOne', filter => ({
        sort: () => ({ lean: async () => saved.find(message => message.turnId === filter.turnId && message.role === filter.role) ?? null })
    }));
    t.mock.method(Message, 'find', filter => ({
        sort: () => ({ limit: () => ({ lean: async () => filter._id
            ? []
            : saved.toReversed().map(message => new Message(message).toObject())
        }) })
    }));
    t.mock.method(Message, 'create', async message => {
        saved.push(message);
        return { _id: new mongoose.Types.ObjectId() };
    });

    const debateEvents = [
        'data: {"type":"results","data":[{"filename":"debate.pdf","page":1,"score":0.9,"text":"Evidence"}]}\n\n',
        'data: {"type":"debate_status","data":"Analyzing..."}\n\n',
        'data: {"type":"debate_advocate_delta","data":"Pro "}\n\n',
        'data: {"type":"debate_critic_delta","data":"Con "}\n\n',
        'data: {"type":"debate_advocate_delta","data":"argument."}\n\n',
        'data: {"type":"debate_critic_delta","data":"argument."}\n\n',
        'data: {"type":"debate_advocate","data":"Pro argument."}\n\n',
        'data: {"type":"debate_critic","data":"Con argument."}\n\n',
        'data: {"type":"debate_status","data":"Judge reviewing..."}\n\n',
        'data: {"type":"debate_verdict","data":"The verdict "}\n\n',
        'data: {"type":"debate_verdict","data":"is balanced."}\n\n',
        'data: {"type":"debate_status","data":""}\n\n',
        'data: {"type":"done"}\n\n',
    ];
    const upstream = t.mock.method(axios, 'post', async () => ({ data: Readable.from(debateEvents.map(e => Buffer.from(e))) }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/api/docs/search`;
    const turnId = randomUUID();
    const send = () => fetch(url, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${jwt.sign({ id: userId }, process.env.JWT_SECRET)}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ docId, query: 'Is this good?', turnId })
    });
    const response = await send();
    assert.equal(response.status, 200);
    const streamed = await response.text();
    assert.match(streamed, /"type":"done"/);
    assert.match(streamed, /"type":"debate_advocate"/);
    assert.match(streamed, /"type":"debate_advocate_delta","data":"Pro "/);
    assert.match(streamed, /"type":"debate_critic_delta","data":"Con "/);
    assert.match(streamed, /"type":"debate_critic"/);
    assert.match(streamed, /"type":"debate_verdict"/);

    // Verify the saved message includes the debate object
    const assistantMessage = saved.find(m => m.role === 'assistant');
    assert.ok(assistantMessage);
    assert.deepEqual(assistantMessage.debate, {
        advocate: 'Pro argument.',
        critic: 'Con argument.',
        verdict: 'The verdict is balanced.'
    });
    assert.equal(assistantMessage.content, 'The verdict is balanced.');
    const replay = await (await send()).text();
    assert.match(replay, /"type":"debate_advocate","data":"Pro argument\."/);
    assert.match(replay, /"type":"debate_critic","data":"Con argument\."/);
    assert.match(replay, /"type":"debate_verdict","data":"The verdict is balanced\."/);
    assert.match(replay, /"type":"done"/);
    assert.equal(upstream.mock.callCount(), 1);
    assert.equal(saved.length, 2);
});

test('failed debate does not save an assistant message', async t => {
    const axios = require('axios');
    const Message = require('../dist/models/Message').default;
    const userId = new mongoose.Types.ObjectId().toString();
    const docId = new mongoose.Types.ObjectId().toString();
    const filename = 'debate-fail.pdf';
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test signing secret';
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });
    t.mock.method(User, 'findById', () => ({ select: async () => ({ _id: userId }) }));
    t.mock.method(Document, 'findOne', async () => ({ filename, status: 'ready' }));
    const saved = [];
    t.mock.method(Message, 'find', filter => ({
        sort: () => ({ limit: () => ({ lean: async () => filter._id
            ? []
            : saved.toReversed().map(message => new Message(message).toObject())
        }) })
    }));
    t.mock.method(Message, 'create', async message => {
        saved.push(message);
        return { _id: new mongoose.Types.ObjectId() };
    });

    const failedDebateEvents = [
        'data: {"type":"results","data":[{"filename":"debate-fail.pdf","page":1,"score":0.9,"text":"Evidence"}]}\n\n',
        'data: {"type":"debate_status","data":"Analyzing..."}\n\n',
        'data: {"type":"debate_status","data":""}\n\n',
        'data: {"type":"error","code":"debate_critic_failed","data":"private provider details"}\n\n',
    ];
    t.mock.method(axios, 'post', async () => ({ data: Readable.from(failedDebateEvents.map(e => Buffer.from(e))) }));
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/api/docs/search`;
    const response = await fetch(url, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${jwt.sign({ id: userId }, process.env.JWT_SECRET)}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ docId, query: 'Is this good?' })
    });
    assert.equal(response.status, 200);
    const streamed = await response.text();
    assert.match(streamed, /The Critic could not deliver an argument\. Please try again\./);
    assert.doesNotMatch(streamed, /private provider details/);
    assert.doesNotMatch(streamed, /"type":"done"/);

    // Only the user message should be saved, not an incomplete assistant message
    assert.equal(saved.filter(m => m.role === 'assistant').length, 0);
});

test('document shares are owner-managed, read-only, revocable and expire', async t => {
    const { createHash } = require('node:crypto');
    const Message = require('../dist/models/Message').default;
    const owner = new mongoose.Types.ObjectId().toString();
    const otherUser = new mongoose.Types.ObjectId().toString();
    const docId = new mongoose.Types.ObjectId().toString();
    const filename = `${randomUUID()}.pdf`;
    const uploadPath = path.join(uploadDir, filename);
    const pdf = '%PDF-1.4\n';
    await fs.writeFile(uploadPath, pdf, { flag: 'wx' });
    t.after(() => fs.rm(uploadPath, { force: true }));
    const secret = 'share regression fixture';
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = secret;
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });

    const doc = { _id: docId, filename, originalName: 'Report.pdf', status: 'ready' };
    t.mock.method(User, 'findById', id => ({ select: async () => ({ _id: id }) }));
    t.mock.method(Document, 'updateOne', async (filter, update) => {
        if (filter._id !== docId || filter.userId !== owner || doc.status === filter.status.$ne) {
            return { matchedCount: 0 };
        }
        if (update.$set) doc.share = update.$set.share;
        if (update.$unset) delete doc.share;
        return { matchedCount: 1 };
    });
    t.mock.method(Document, 'findOne', filter => ({
        select: async () => doc.share && doc.share.tokenHash === filter['share.tokenHash']
            && doc.share.expiresAt > filter['share.expiresAt'].$gt && doc.status !== filter.status.$ne
            ? doc : null
    }));
    const createdAt = new Date('2026-01-03T10:20:30.000Z');
    const message = { _id: new mongoose.Types.ObjectId(), role: 'assistant', content: 'Page two explains this.', createdAt };
    let query;
    t.mock.method(Message, 'find', filter => {
        query = filter;
        return { sort: () => ({ limit: () => ({
            select: projection => assert.equal(projection, 'role content chart debate sources citationVerification createdAt'),
            lean: async () => [message]
        }) }) };
    });

    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const auth = id => ({ Authorization: `Bearer ${jwt.sign({ id }, secret)}` });
    const manage = (method, user) => fetch(`${base}/docs/${docId}/share`, { method, headers: auth(user) });
    const read = (resource, token) => fetch(`${base}/shares/${resource}`, { headers: { Authorization: `Share ${token}` } });

    assert.equal((await manage('POST', otherUser)).status, 404);
    const created = await manage('POST', owner);
    assert.equal(created.status, 201);
    assert.match(created.headers.get('cache-control'), /no-store/);
    const { token, expiresAt } = await created.json();
    assert.equal(doc.share.tokenHash, createHash('sha256').update(token).digest('hex'));
    assert.ok(new Date(expiresAt).getTime() > Date.now());
    assert.equal((await fetch(`${base}/shares/chat`)).status, 404);
    assert.equal((await read('chat', 'invalid')).status, 404);
    const history = await read('chat', token);
    assert.equal(history.status, 200);
    assert.match(history.headers.get('cache-control'), /no-store/);
    assert.deepEqual(query, { documentId: docId });
    assert.deepEqual(await history.json(), {
        name: 'Report.pdf', filename,
        messages: [{ ...message, _id: String(message._id), createdAt: createdAt.toISOString() }]
    });
    const file = await read('file', token);
    assert.equal(file.status, 200);
    assert.equal(await file.text(), pdf);
    assert.equal((await read(`chat?before=${encodeURIComponent(createdAt.toISOString())}&beforeId=${message._id}`, token)).status, 200);
    assert.equal(String(query.$or[1]._id.$lt), String(message._id));
    const search = await fetch(`${base}/docs/search`, { method: 'POST', headers: { Authorization: `Share ${token}` } });
    assert.equal(search.status, 401);
    assert.equal((await manage('DELETE', otherUser)).status, 404);

    doc.share.expiresAt = new Date(0);
    assert.equal((await read('file', token)).status, 404);
    const next = await (await manage('POST', owner)).json();
    const replacement = await (await manage('POST', owner)).json();
    assert.equal((await read('file', next.token)).status, 404);
    assert.equal((await read('file', replacement.token)).status, 200);
    assert.equal((await manage('DELETE', owner)).status, 204);
    assert.equal((await read('chat', replacement.token)).status, 404);
});

test('rooms are owner scoped and room chat forwards only related PDFs and saved replies', async t => {
    const axios = require('axios');
    const Room = require('../dist/models/Room').default;
    const Message = require('../dist/models/Message').default;
    const id = () => new mongoose.Types.ObjectId().toString();
    const owner = id(), outsider = id(), roomId = id(), activeId = id(), relatedId = id();
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'room regression fixture';
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });
    t.mock.method(User, 'findById', userId => ({ select: async () => ({ _id: userId }) }));
    t.mock.method(Room, 'create', async record => {
        assert.deepEqual(record, { userId: owner, name: 'Project evidence' });
        return { _id: roomId, ...record };
    });
    t.mock.method(Room, 'findOne', filter => ({
        select: async () => filter.userId === owner && filter._id === roomId ? { _id: roomId } : null
    }));
    t.mock.method(Document, 'findOne', async filter =>
        filter.userId === owner && filter._id === activeId ? {
            _id: activeId, roomId, status: 'ready', filename: 'active.pdf', originalName: 'Active plan.pdf'
        } : null);
    const related = { _id: relatedId, filename: 'related.pdf', originalName: 'Supporting evidence.pdf' };
    t.mock.method(Document, 'find', filter => ({
        select: () => {
            assert.equal(filter.userId, owner);
            assert.equal(filter.roomId, roomId);
            if (filter.status) {
                assert.equal(filter.status, 'ready');
                assert.deepEqual(filter._id, { $ne: activeId });
            }
            return { lean: async () => [related], sort: async () => [related] };
        }
    }));
    t.mock.method(Message, 'create', async message => ({ _id: id(), ...message }));
    t.mock.method(Message, 'find', filter => {
        const stages = { sort: () => stages, limit: () => stages,
            lean: async () => filter.role === 'assistant' ? [{ documentId: relatedId, content: 'Earlier discussion.' }] : [] };
        if (filter.role === 'assistant') assert.deepEqual(filter.documentId, { $in: [relatedId] });
        return { ...stages, select: () => stages };
    });
    t.mock.method(axios, 'post', async (_url, data) => {
        assert.deepEqual(data.room_documents, {
            'active.pdf': 'Active plan.pdf', 'related.pdf': 'Supporting evidence.pdf'
        });
        assert.deepEqual(data.related_chats, [{ filename: 'related.pdf', content: 'Earlier discussion.' }]);
        const events = [
            { type: 'results', data: [
                { filename: 'related.pdf', text: 'Authorized quote', score: 0.8, page: 2 },
                { filename: 'outside.pdf', text: 'Unrelated quote', score: 1, page: 1 }
            ] },
            { type: 'token', data: 'The documents agree.' },
            { type: 'done' }
        ];
        return { data: Readable.from(events.map(event => Buffer.from(`data: ${JSON.stringify(event)}\n\n`))) };
    });

    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/api`;
    const auth = userid => ({ Authorization: `Bearer ${jwt.sign({ id: userid }, process.env.JWT_SECRET)}`, 'Content-Type': 'application/json' });
    const create = await fetch(`${base}/rooms`, {
        method: 'POST', headers: auth(owner), body: JSON.stringify({ name: '  Project evidence ' })
    });
    assert.equal(create.status, 201);
    assert.deepEqual(await create.json(), { _id: roomId, name: 'Project evidence' });
    assert.equal((await fetch(`${base}/rooms/${roomId}/documents`, { headers: auth(outsider) })).status, 404);
    assert.equal((await fetch(`${base}/rooms/${roomId}/documents`, { method: 'POST', headers: auth(outsider) })).status, 404);
    assert.deepEqual(await (await fetch(`${base}/rooms/${roomId}/documents`, { headers: auth(owner) })).json(), [related]);

    const answer = await fetch(`${base}/docs/search`, {
        method: 'POST', headers: auth(owner),
        body: JSON.stringify({ docId: activeId, query: 'Compare evidence', room_documents: { 'outside.pdf': 'Spoofed' } })
    });
    assert.equal(answer.status, 200);
    const text = await answer.text();
    assert.match(text, /Supporting evidence\.pdf/);
    assert.match(text, new RegExp(relatedId));
    assert.doesNotMatch(text, /Unrelated quote/);
});

test('malformed and oversized JSON bodies return 400 and 413 instead of 500', async t => {
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/api/login`;

    const malformed = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.90' },
        body: '{invalid json'
    });
    assert.equal(malformed.status, 400);
    assert.match((await malformed.json()).error, /Invalid JSON/i);

    const oversized = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.91' },
        body: JSON.stringify({ email: 'a@example.com', password: 'x'.repeat(120 * 1024) })
    });
    assert.equal(oversized.status, 413);
    assert.match((await oversized.json()).error, /too large/i);
});

test('registration returns 409 for duplicate email or username including unique index races', async t => {
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test signing secret';
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    });

    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/api/register`;
    const register = (body, ip) => fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
        body: JSON.stringify(body)
    });

    // Existing email (case-insensitive)
    t.mock.method(User, 'findOne', async () => ({ email: 'taken@example.com', username: 'other' }));
    const dupEmail = await register(
        { username: 'newuser', email: '  Taken@Example.com ', password: 'secret' },
        '203.0.113.92'
    );
    assert.equal(dupEmail.status, 409);
    assert.match((await dupEmail.json()).error, /email/i);

    // Existing username (trimmed)
    t.mock.method(User, 'findOne', async () => ({ email: 'other@example.com', username: 'takenuser' }));
    const dupUser = await register(
        { username: ' takenuser ', email: 'new@example.com', password: 'secret' },
        '203.0.113.93'
    );
    assert.equal(dupUser.status, 409);
    assert.match((await dupUser.json()).error, /username/i);

    // Concurrent race throwing MongoDB E11000 on username
    t.mock.method(User, 'findOne', async () => null);
    t.mock.method(User, 'create', async () => {
        const err = new Error('E11000 duplicate key error');
        err.code = 11000;
        err.keyPattern = { username: 1 };
        throw err;
    });
    const raceUser = await register(
        { username: 'raceuser', email: 'race@example.com', password: 'secret' },
        '203.0.113.94'
    );
    assert.equal(raceUser.status, 409);
    assert.match((await raceUser.json()).error, /username/i);

    // Concurrent race throwing MongoDB E11000 on email
    t.mock.method(User, 'create', async () => {
        const err = new Error('E11000 duplicate key error');
        err.code = 11000;
        err.keyValue = { email: 'race2@example.com' };
        throw err;
    });
    const raceEmail = await register(
        { username: 'raceuser2', email: 'race2@example.com', password: 'secret' },
        '203.0.113.95'
    );
    assert.equal(raceEmail.status, 409);
    assert.match((await raceEmail.json()).error, /email/i);
});

test('upload converts .docx/.txt/.pptx via AI engine and rejects invalid or unconvertible files', async t => {
    const axios = require('axios');
    const userId = new mongoose.Types.ObjectId().toString();
    const secondUserId = new mongoose.Types.ObjectId().toString();
    const docId = new mongoose.Types.ObjectId();
    const previousSecret = process.env.JWT_SECRET;
    const previousPython = process.env.PYTHON_URI;
    process.env.JWT_SECRET = 'test signing secret';
    process.env.PYTHON_URI = 'http://ai-engine.test';
    t.after(() => {
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
        if (previousPython === undefined) delete process.env.PYTHON_URI;
        else process.env.PYTHON_URI = previousPython;
    });

    t.mock.method(User, 'findById', id => ({ select: async () => ({ _id: id }) }));
    const createdDocs = [];
    t.mock.method(Document, 'create', async doc => {
        createdDocs.push(doc);
        return { _id: docId, ...doc };
    });

    let resolveIndexed;
    const indexedDone = new Promise(resolve => { resolveIndexed = resolve; });
    const statusUpdates = [];
    t.mock.method(Document, 'updateOne', async (filter, update) => {
        statusUpdates.push({ filter, update });
        resolveIndexed();
        return { modifiedCount: 1 };
    });

    const convertedPdf = Buffer.from('%PDF-1.4\nconverted content\n%%EOF\n');
    const calls = [];
    t.mock.method(axios, 'post', async url => {
        calls.push(url);
        if (url.endsWith('/convert-to-pdf')) {
            return { data: convertedPdf.buffer.slice(convertedPdf.byteOffset, convertedPdf.byteOffset + convertedPdf.byteLength) };
        }
        return { data: { status: 'complete' } };
    });

    const createdFiles = [];
    t.after(async () => {
        for (const file of createdFiles) {
            await fs.unlink(file).catch(() => {});
        }
    });

    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const uploadUrl = `http://127.0.0.1:${server.address().port}/api/docs/upload`;
    const authHeader = { Authorization: `Bearer ${jwt.sign({ id: userId }, process.env.JWT_SECRET)}` };

    // 1. Valid .docx (ZIP magic bytes PK\x03\x04) converts and persists as <uuid>.pdf
    const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const docxForm = new FormData();
    docxForm.set('pdf', new Blob([zipBytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'brief.docx');
    const docxRes = await fetch(uploadUrl, { method: 'POST', headers: authHeader, body: docxForm });
    assert.equal(docxRes.status, 200);
    const docxBody = await docxRes.json();
    assert.equal(docxBody.originalName, 'brief.docx');
    assert.match(docxBody.filename, /\.pdf$/);
    const storedPath = path.join(uploadDir, docxBody.filename);
    createdFiles.push(storedPath);
    assert.deepEqual(await fs.readFile(storedPath), convertedPdf);
    assert.equal(createdDocs[0].status, 'processing');
    assert.equal(createdDocs[0].originalName, 'brief.docx');
    await indexedDone;
    assert.ok(calls.some(url => url.endsWith('/convert-to-pdf')));
    assert.ok(calls.some(url => url.endsWith('/file-parser')));
    assert.equal(statusUpdates[0].update.$set.status, 'ready');

    // 2. Fake .docx (missing ZIP magic bytes) fails with 400 and does not call AI engine
    const callsBeforeFake = calls.length;
    const beforeFiles = new Set(await fs.readdir(uploadDir));
    const fakeDocxForm = new FormData();
    fakeDocxForm.set('pdf', new Blob(['not a zip archive'], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), 'fake.docx');
    const fakeDocxRes = await fetch(uploadUrl, { method: 'POST', headers: authHeader, body: fakeDocxForm });
    assert.equal(fakeDocxRes.status, 400);
    assert.equal((await fakeDocxRes.json()).error, 'Upload a valid DOCX file.');
    assert.equal(calls.length, callsBeforeFake);
    assert.deepEqual(await fs.readdir(uploadDir), [...beforeFiles]);

    // 3. Unconvertible .txt (AI engine returns 422) maps to 400 with exact message and cleans up file
    axios.post.mock.mockImplementationOnce(async () => {
        const err = new Error('Request failed with status code 422');
        err.isAxiosError = true;
        err.response = { status: 422, data: Buffer.from(JSON.stringify({ error: 'This text file has no extractable text.' })) };
        throw err;
    });
    const txtForm = new FormData();
    txtForm.set('pdf', new Blob(['   \n  '], { type: 'text/plain' }), 'empty.txt');
    const txtRes = await fetch(uploadUrl, { method: 'POST', headers: authHeader, body: txtForm });
    assert.equal(txtRes.status, 400);
    assert.equal((await txtRes.json()).error, 'This text file has no extractable text.');
    assert.deepEqual(await fs.readdir(uploadDir), [...beforeFiles]);

    // 4. Unsupported extension fails with 400 and cleans up file (use second user to stay within 3/min upload limit)
    const secondAuthHeader = { Authorization: `Bearer ${jwt.sign({ id: secondUserId }, process.env.JWT_SECRET)}` };
    const csvForm = new FormData();
    csvForm.set('pdf', new Blob(['a,b\n1,2\n'], { type: 'text/csv' }), 'notes.csv');
    const csvRes = await fetch(uploadUrl, { method: 'POST', headers: secondAuthHeader, body: csvForm });
    assert.equal(csvRes.status, 400);
    assert.equal((await csvRes.json()).error, 'Upload a valid PDF, DOCX, TXT, or PPTX file.');
    assert.deepEqual(await fs.readdir(uploadDir), [...beforeFiles]);
});

