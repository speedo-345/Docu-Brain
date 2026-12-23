const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveInitialSessionRoute } = require('../lib/sessionAuth.ts');

test('clears rejected 401 session and stays on login page', async () => {
  let cleared = false;
  const result = await resolveInitialSessionRoute({
    token: 'expired-token',
    getDocuments: async () => {
      const err = new Error('Unauthorized');
      err.response = { status: 401 };
      throw err;
    },
    clearSession: () => {
      cleared = true;
    },
  });

  assert.equal(cleared, true);
  assert.deepEqual(result, { status: 'rejected' });
});

test('preserves valid session on temporary network failure', async () => {
  let cleared = false;
  const result = await resolveInitialSessionRoute({
    token: 'valid-token',
    getDocuments: async () => {
      throw new Error('Network Error');
    },
    clearSession: () => {
      cleared = true;
    },
  });

  assert.equal(cleared, false);
  assert.deepEqual(result, { status: 'network-error' });
});

test('redirects authenticated user with documents to viewer', async () => {
  let cleared = false;
  const result = await resolveInitialSessionRoute({
    token: 'valid-token',
    getDocuments: async () => [{ _id: 'doc-1', filename: 'report final.pdf' }],
    clearSession: () => {
      cleared = true;
    },
  });

  assert.equal(cleared, false);
  assert.deepEqual(result, {
    status: 'redirect',
    path: '/viewer?docId=doc-1&file=report%20final.pdf',
  });
});


test('a streaming 401 clears the rejected browser session and preserves a newer token', t => {
  const { clearRejectedBrowserSession } = require('../lib/sessionAuth.ts');
  const store = new Map([['token', 'new-token'], ['user', 'account']]);
  const redirects = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: { getItem: key => store.get(key), removeItem: key => store.delete(key) },
      location: { pathname: '/viewer', replace: path => redirects.push(path) }
    }
  });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else delete globalThis.window;
  });

  clearRejectedBrowserSession('older-token');
  assert.equal(store.get('token'), 'new-token');
  assert.deepEqual(redirects, []);

  clearRejectedBrowserSession('new-token');
  assert.equal(store.size, 0);
  assert.deepEqual(redirects, ['/']);
});
