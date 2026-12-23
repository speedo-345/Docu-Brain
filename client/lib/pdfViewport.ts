export const PDF_PAGE_OVERSCAN = 2;
export const PDF_MAX_CANVAS_PIXELS = 2_000_000;
const MAX_PAGE_EDGE = 1600;
const DEFAULT_SCALE = 1.2;

export interface PdfPageLayout {
  width: number;
  height: number;
  scale: number;
  devicePixelRatio: number;
}

export function getPdfPageWindow(numPages: number, currentPage: number) {
  const page = Math.max(1, Math.min(currentPage, numPages));
  return {
    first: Math.max(1, page - PDF_PAGE_OVERSCAN),
    last: Math.min(numPages, page + PDF_PAGE_OVERSCAN),
  };
}

export function getPdfPageLayout(width: number, height: number, pixelRatio: number): PdfPageLayout {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('Invalid PDF page dimensions');
  }
  const devicePixelRatio = Math.max(1, Math.min(1.5, pixelRatio || 1));
  const scale = Math.min(
    DEFAULT_SCALE,
    MAX_PAGE_EDGE / width,
    MAX_PAGE_EDGE / height,
    Math.sqrt(PDF_MAX_CANVAS_PIXELS / (width * height)) / devicePixelRatio,
  );
  return {
    width: Math.ceil(width * scale),
    height: Math.max(200, Math.ceil(height * scale)),
    scale,
    devicePixelRatio,
  };
}

export const DEFAULT_PDF_PAGE_LAYOUT = getPdfPageLayout(612, 792, 1);

// The page placeholders remain in document order, including unrendered pages.
export function findPdfPageAtOffset(numPages: number, offset: number, bottomOf: (page: number) => number): number {
  let first = 1;
  let last = numPages;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (bottomOf(middle) < offset) first = middle + 1;
    else last = middle;
  }
  return first;
}
