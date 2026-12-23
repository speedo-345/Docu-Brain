const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const test = require('node:test');

function loadDocsService(t) {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@/lib/sessionAuth') {
        return nextResolve(pathToFileURL(path.join(__dirname, '../lib/sessionAuth.ts')).href, context);
      }
      if (specifier === './apiClient') {
        return nextResolve(pathToFileURL(path.join(__dirname, '../services/apiClient.ts')).href, context);
      }
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  return require('../services/docsService.ts').docsService;
}

test('search sends only the current question and turn identity', async t => {
  const docsService = loadDocsService(t);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => 'test-token' },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });

  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/docs/search');
    assert.deepEqual(JSON.parse(options.body), {
      query: 'Follow-up question',
      docId: 'document-id',
      turnId: 'turn-id',
    });
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    return new Response('data: {"type":"token","data":"Answer"}\n\ndata: {"type":"done"}\n\n');
  });

  const chunks = [];
  const result = await docsService.searchDocument(
    'Follow-up question', 'document-id', chunk => chunks.push(chunk),
    undefined, undefined, undefined, 'turn-id'
  );
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.deepEqual(chunks, ['Answer']);
  assert.equal(result.answer, 'Answer');
});

test('temporary authentication service errors preserve the browser session', async t => {
  const docsService = loadDocsService(t);
  const apiClient = require('../services/apiClient.ts').default;
  const { resolveInitialSessionRoute } = require('../lib/sessionAuth.ts');
  const session = new Map([['token', 'test-token'], ['user', 'test-account']]);
  const storage = { getItem: key => session.get(key), removeItem: key => session.delete(key) };
  const redirects = [];
  const browser = {
    localStorage: storage,
    location: { pathname: '/viewer', replace: url => redirects.push(url) }
  };
  for (const [key, value] of Object.entries({ window: browser, localStorage: storage })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }

  let status = 503;
  const originalAdapter = apiClient.defaults.adapter;
  t.after(() => { apiClient.defaults.adapter = originalAdapter; });
  apiClient.defaults.adapter = async config => {
    throw { config, response: { status } };
  };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ error: 'Session check failed' }, { status }));

  const route = await resolveInitialSessionRoute({
    token: 'test-token',
    getDocuments: docsService.getMyDocuments,
    clearSession: () => assert.fail('Temporary failures must preserve the session'),
  });
  assert.deepEqual(route, { status: 'network-error' });
  await assert.rejects(docsService.searchDocument('Question', 'document-id'), /Session check failed/);
  assert.equal(session.get('token'), 'test-token');
  assert.equal(session.get('user'), 'test-account');
  assert.deepEqual(redirects, []);

  status = 401;
  await assert.rejects(docsService.getMyDocuments(), error => error.response.status === 401);
  assert.equal(session.size, 0);
  assert.deepEqual(redirects, ['/']);
});

test('aborting a search cancels the fetch and stops delivering stream callbacks', async t => {
  const docsService = loadDocsService(t);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => 'test-token' },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream({
    start(stream) {
      stream.enqueue(new TextEncoder().encode('data: {"type":"token","data":"Partial"}\n\n'));
    },
    cancel() { cancelled = true; },
  });
  const fetchMock = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.signal, controller.signal);
    return new Response(body);
  });
  const chunks = [];
  const search = docsService.searchDocument('Question', 'document-id', chunk => {
    chunks.push(chunk);
    controller.abort();
  }, undefined, undefined, undefined, 'turn-id', controller.signal);
  await assert.rejects(search, { name: 'AbortError' });
  assert.deepEqual(chunks, ['Partial']);
  assert.equal(cancelled, true);
  await assert.rejects(docsService.searchDocument('Question', 'document-id', undefined,
    undefined, undefined, undefined, 'turn-id', controller.signal), { name: 'AbortError' });
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('debate argument deltas reach the browser before their final snapshots', async t => {
  const docsService = loadDocsService(t);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => 'test-token' },
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  const events = [
    ['debate_advocate_delta', 'Pro '],
    ['debate_critic_delta', 'Con '],
    ['debate_advocate_delta', 'argument.'],
    ['debate_advocate', 'Pro argument.'],
    ['debate_critic_delta', 'argument.'],
    ['debate_critic', 'Con argument.'],
    ['debate_verdict', 'Verdict'],
  ];
  t.mock.method(globalThis, 'fetch', async () => new Response(
    events.map(([type, data]) => `data: ${JSON.stringify({ type, data })}\n\n`).join('') +
      'data: {"type":"done"}\n\n'
  ));
  const received = [];
  await docsService.searchDocument('Question', 'document-id', undefined, undefined, undefined,
    (type, data) => received.push([type, data]));
  assert.deepEqual(received, events);
});
