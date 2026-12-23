const assert = require('node:assert/strict');
const test = require('node:test');
const { DEFAULT_PDF_PAGE_LAYOUT, PDF_MAX_CANVAS_PIXELS, getPdfPageWindow,
  getPdfPageLayout, findPdfPageAtOffset } = require('../lib/pdfViewport.ts');

test('large PDFs keep at most five pages in the render window, including distant jumps', () => {
  assert.deepEqual(getPdfPageWindow(500, 1), { first: 1, last: 3 });
  assert.deepEqual(getPdfPageWindow(500, 250), { first: 248, last: 252 });
  assert.deepEqual(getPdfPageWindow(500, 500), { first: 498, last: 500 });
  for (let page = 1; page <= 500; page++) {
    const { first, last } = getPdfPageWindow(500, page);
    assert.ok(last - first + 1 <= 5);
    assert.ok(first <= page && last >= page);
  }
});

test('canvas size is bounded for high-DPI and oversized PDF pages', () => {
  assert.equal(DEFAULT_PDF_PAGE_LAYOUT.scale, 1.2);
  for (const [width, height, dpr] of [[612, 792, 4], [8000, 12000, 3], [16000, 1000, 2], [1, 100, 1]]) {
    const layout = getPdfPageLayout(width, height, dpr);
    const canvasWidth = Math.floor(width * layout.scale * layout.devicePixelRatio);
    const canvasHeight = Math.floor(height * layout.scale * layout.devicePixelRatio);
    assert.ok(canvasWidth * canvasHeight <= PDF_MAX_CANVAS_PIXELS);
    assert.ok(layout.devicePixelRatio <= 1.5);
    assert.ok(layout.height >= 200);
  }
  assert.throws(() => getPdfPageLayout(0, 100, 1), /Invalid PDF/);
});

test('scroll positions resolve to the page even when placeholder heights differ', () => {
  const bottoms = [950, 1500, 3400, 3600, 4550];
  const at = offset => findPdfPageAtOffset(bottoms.length, offset, page => bottoms[page - 1]);
  assert.equal(at(0), 1);
  assert.equal(at(951), 2);
  assert.equal(at(1600), 3);
  assert.equal(at(3450), 4);
  assert.equal(at(5000), 5);
});
