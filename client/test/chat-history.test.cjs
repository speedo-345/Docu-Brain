const assert = require('node:assert/strict');
const test = require('node:test');
const { beginChatTurn, mergeChatHistory } = require('../lib/chatHistory.ts');

test('retrying a saved question replaces the failed answer without duplicating the user row', () => {
  const question = { id: 'saved-user', role: 'user', turnId: 'turn-1', content: 'Question' };
  const failed = { id: 'local-error', role: 'assistant', turnId: 'turn-1', content: 'Failed', failed: true };
  const later = { id: 'later', role: 'user', turnId: 'turn-2', content: 'Later question' };
  const placeholder = { id: 'turn-1:assistant', role: 'assistant', turnId: 'turn-1', content: '' };
  const retry = beginChatTurn([question, failed, later], { ...question, id: 'local-retry' }, placeholder);
  assert.deepEqual(retry, [question, placeholder, later]);
  assert.deepEqual(beginChatTurn([question], { ...question, id: 'local-retry' }, placeholder), [question, placeholder]);
});

test('delayed initial history preserves in-progress user and streaming messages', () => {
  const current = [
    { id: '1', role: 'assistant', content: 'Welcome', timestamp: new Date(1000) },
    { id: 'local-user', role: 'user', content: 'New question', timestamp: new Date(5000) },
    { id: 'local-ai', role: 'assistant', content: 'Streaming reply...', timestamp: new Date(5001) },
  ];
  const incoming = [
    { id: 'db-1', role: 'user', content: 'Old question', timestamp: new Date(2000) },
    { id: 'db-2', role: 'assistant', content: 'Old answer', timestamp: new Date(2001) },
  ];

  const merged = mergeChatHistory(current, incoming);
  assert.deepEqual(
    merged.map((m) => m.id),
    ['db-1', 'db-2', 'local-user', 'local-ai']
  );
});

test('loading older history prepends older messages without duplicates', () => {
  const current = [
    { id: 'db-3', role: 'user', content: 'Recent Q', timestamp: new Date(3000) },
    { id: 'db-4', role: 'assistant', content: 'Recent A', timestamp: new Date(3001) },
  ];
  const older = [
    { id: 'db-1', role: 'user', content: 'Older Q', timestamp: new Date(1000) },
    { id: 'db-2', role: 'assistant', content: 'Older A', timestamp: new Date(1001) },
    { id: 'db-3', role: 'user', content: 'Recent Q', timestamp: new Date(3000) },
  ];

  const merged = mergeChatHistory(current, older);
  assert.deepEqual(
    merged.map((m) => m.id),
    ['db-1', 'db-2', 'db-3', 'db-4']
  );
});


test('late history reconciles a saved user message without losing its streaming reply', () => {
  const question = { id: 'local-user', role: 'user', turnId: 'turn-1', content: 'Question', timestamp: new Date(1000) };
  const streaming = { id: 'local-ai', role: 'assistant', turnId: 'turn-1', content: 'Partial', timestamp: new Date(1000) };
  const savedQuestion = { ...question, id: 'saved-user' };
  const firstMerge = mergeChatHistory([question, streaming], [savedQuestion]);
  assert.deepEqual(firstMerge, [savedQuestion, streaming]);

  const savedReply = { ...streaming, id: 'saved-ai', content: 'Complete' };
  const secondMerge = mergeChatHistory(firstMerge, [savedQuestion, savedReply]);
  assert.deepEqual(secondMerge, [savedQuestion, savedReply]);
});
