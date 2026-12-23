const assert = require('node:assert/strict');
const test = require('node:test');
const {
  sanitizeHref,
  parseCitationHref,
  normalizeMathDelimiters,
  partitionSources,
  transformCitationNodes,
  getCrossDocHref,
  extractReferencedCitationIds,
} = require('../lib/assistantMarkdown.ts');
const { getCitationWarning } = require('../lib/chatHistory.ts');

test('sanitizeHref allows safe URLs and rejects unsafe schemes and protocol-relative links', () => {
  assert.equal(sanitizeHref('https://example.com/report'), 'https://example.com/report');
  assert.equal(sanitizeHref('http://example.com'), 'http://example.com');
  assert.equal(sanitizeHref('mailto:test@example.com'), 'mailto:test@example.com');
  assert.equal(sanitizeHref('#section-1'), '#section-1');

  assert.equal(sanitizeHref('javascript:alert(1)'), undefined);
  assert.equal(sanitizeHref('java\nscript:alert(1)'), undefined);
  assert.equal(sanitizeHref('data:text/html,<script>alert(1)</script>'), undefined);
  assert.equal(sanitizeHref('vbscript:msgbox(1)'), undefined);
  assert.equal(sanitizeHref('//evil.example/phish'), undefined);
});

test('normalizeMathDelimiters converts LaTeX delimiters outside code blocks only', () => {
  const input = 'Inline \\(a + b\\) and block \\[x^2 = y\\]. Code: `\\(keep\\)` and ```tex\n\\[stay\\]\n```';
  const output = normalizeMathDelimiters(input);

  assert.match(output, /\$a \+ b\$/);
  assert.match(output, /\$\$\nx\^2 = y\n\$\$/);
  assert.match(output, /`\\\(keep\\\)`/);
  assert.match(output, /```tex\n\\\[stay\\\]\n```/);
});

test('transformCitationNodes turns known [S#] markers into citation links and skips code/math/unknown markers', () => {
  const tree = {
    type: 'root',
    children: [
      {
        type: 'paragraph',
        children: [
          { type: 'text', value: 'Claim [S1] and unknown [S99] and second [S2].' },
          { type: 'inlineCode', value: '[S1]' },
        ],
      },
      { type: 'code', value: 'arr[S1]' },
      { type: 'inlineMath', value: 'x_{[S1]}' },
      {
        type: 'link',
        url: 'https://example.com',
        children: [{ type: 'text', value: 'ref [S1]' }],
      },
    ],
  };

  transformCitationNodes(tree, new Set(['S1', 'S2']));

  const paragraphChildren = tree.children[0].children;
  assert.equal(paragraphChildren[0].type, 'text');
  assert.equal(paragraphChildren[0].value, 'Claim ');
  assert.equal(paragraphChildren[1].type, 'link');
  assert.equal(parseCitationHref(paragraphChildren[1].url), 'S1');
  assert.equal(paragraphChildren[2].value, ' and unknown [S99] and second ');
  assert.equal(parseCitationHref(paragraphChildren[3].url), 'S2');
  assert.equal(paragraphChildren[4].value, '.');
  // Skipped nodes remain unchanged
  assert.equal(paragraphChildren[5].type, 'inlineCode');
  assert.equal(paragraphChildren[5].value, '[S1]');
  assert.equal(tree.children[1].value, 'arr[S1]');
  assert.equal(tree.children[2].value, 'x_{[S1]}');
  assert.equal(tree.children[3].children[0].value, 'ref [S1]');
});

test('partitionSources separates cited sources from uncited retrieved passages and handles legacy messages', () => {
  const modern = [
    { citationId: 'S1', pageNumber: 2, cited: true, filename: 'a.pdf' },
    { citationId: 'S2', pageNumber: 5, cited: false, filename: 'a.pdf' },
  ];
  const split = partitionSources(modern, 'Supported claim [S1].');
  assert.deepEqual(split.citedSources.map(s => s.citationId), ['S1']);
  assert.deepEqual(split.otherSources.map(s => s.citationId), ['S2']);

  // Streaming before server sets cited: true — referenced [S2] is promoted to citedSources
  const streaming = partitionSources(modern, 'Now citing [S1] and [S2].');
  assert.deepEqual(streaming.citedSources.map(s => s.citationId), ['S1', 'S2']);
  assert.equal(streaming.otherSources.length, 0);

  // Legacy message without cited flags or citationId stays visible by default
  const legacy = [{ pageNumber: 3, filename: 'a.pdf' }];
  const legacySplit = partitionSources(legacy, 'Old answer');
  assert.equal(legacySplit.citedSources.length, 1);
  assert.equal(legacySplit.otherSources.length, 0);
});

test('grouped citations are linked, counted as cited, and checked for unknown markers', () => {
  const content = 'Claim [S2, S6] and another [S7; S99].';
  const sources = [2, 6, 7, 8].map(id => ({ citationId: `S${id}`, pageNumber: id, cited: false }));
  const ids = extractReferencedCitationIds([content]);
  assert.deepEqual([...ids], ['S2', 'S6', 'S7', 'S99']);
  const result = partitionSources(sources, content);
  assert.deepEqual(result.citedSources.map(source => source.citationId), ['S2', 'S6', 'S7']);
  assert.deepEqual(result.otherSources.map(source => source.citationId), ['S8']);
  const tree = { type: 'paragraph', children: [{ type: 'text', value: content }] };
  transformCitationNodes(tree, new Set(sources.map(source => source.citationId)));
  assert.deepEqual(tree.children.filter(node => node.type === 'link').map(node => parseCitationHref(node.url)), ['S2', 'S6', 'S7']);
  assert.ok(tree.children.some(node => node.type === 'text' && node.value.includes('[S99]')));
  assert.equal(getCitationWarning({ content: 'Claim [S2, S6]', sources }), null);
  assert.match(getCitationWarning({ content, sources }), /do not match/);
});

test('getCrossDocHref respects read-only shared document access restrictions', () => {
  const otherDocSource = {
    citationId: 'S2',
    pageNumber: 4,
    filename: 'other.pdf',
    documentId: 'doc-2',
    documentTitle: 'Other.pdf',
  };

  assert.match(getCrossDocHref(otherDocSource, 'current.pdf', 'room-1', false), /^\/viewer\?docId=doc-2/);
  assert.equal(getCrossDocHref(otherDocSource, 'current.pdf', 'room-1', true), null);
});
