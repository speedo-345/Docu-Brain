'use client';

import { X, Download, FileText, Loader2 } from 'lucide-react';
import { useState, useEffect, useLayoutEffect, useRef, useSyncExternalStore, useCallback, type ReactNode } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { DEFAULT_PDF_PAGE_LAYOUT, findPdfPageAtOffset, getPdfPageLayout, getPdfPageWindow, type PdfPageLayout } from '@/lib/pdfViewport';
import { loadSharedPdf } from '@/lib/sharedDocument';
import { docsService } from '@/services/docsService';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

function subscribeNoop() {
  return () => {};
}

type DocumentViewerProps = (
  | { docId: string; shareToken?: never }
  | { docId?: never; shareToken: string }
) & {
  actions?: ReactNode;
  documentName?: string;
  displayName?: string;
  onClose?: () => void;
  citation: { page: number } | null;
};

export default function DocumentViewer(props: DocumentViewerProps) {
  const fileKey = props.shareToken ? 'share:' + props.shareToken : 'doc:' + props.docId;
  return <DocumentViewerContent key={fileKey} {...props} />;
}

function DocumentViewerContent({ docId, shareToken, actions, documentName, displayName, onClose, citation }: DocumentViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const pageListRef = useRef<HTMLDivElement>(null);
  const scrollFrame = useRef<number | null>(null);
  const currentPageRef = useRef(1);
  const jumpTarget = useRef<number | null>(null);
  const scrollAnchor = useRef<{ page: number; top: number; scrollTop: number } | null>(null);

  const [fileUrl, setFileUrl] = useState<string>();
  const [pdfDocument, setPdfDocument] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pageLayouts, setPageLayouts] = useState<Record<number, PdfPageLayout | null>>({});
  const [inputPage, setInputPage] = useState<number | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const isMounted = useSyncExternalStore(subscribeNoop, () => true, () => false);
  const loading = !pdfDocument && !error;
  const numPages = pdfDocument?.numPages ?? 0;
  const { first, last } = getPdfPageWindow(numPages, currentPage);

  useEffect(() => {
    const request = new AbortController();
    let objectUrl: string | undefined;
    const pdfRequest = shareToken
      ? loadSharedPdf(shareToken, request.signal)
      : docsService.getDocumentFile(docId!, request.signal);
    pdfRequest.then(pdf => {
      if (request.signal.aborted) return;
      objectUrl = URL.createObjectURL(pdf);
      setFileUrl(objectUrl);
    }).catch(() => {
      if (!request.signal.aborted) {
        setError(shareToken ? 'Could not open the shared PDF. The link may have expired.' : 'Could not open this PDF. Check that you are signed in.');
      }
    });
    return () => {
      request.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [docId, shareToken]);

  const getPageElement = useCallback((page: number) =>
    pageListRef.current?.children.item(page - 1) as HTMLElement | null | undefined, []);

  const jumpToPage = useCallback((page: number) => {
    const pageCount = pageListRef.current?.children.length ?? 0;
    if (!Number.isInteger(page) || page < 1 || page > pageCount) return;
    const root = containerRef.current;
    const element = getPageElement(page);
    if (!root || !element) return;
    jumpTarget.current = page;
    currentPageRef.current = page;
    setCurrentPage(page);
    // Jump directly to the placeholder, even if the actual page is not mounted yet.
    root.scrollTop += element.getBoundingClientRect().top - root.getBoundingClientRect().top;
  }, [getPageElement]);

  const handleScroll = useCallback(() => {
    if (!numPages || scrollFrame.current !== null) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = null;
      const root = containerRef.current;
      if (!root || !pageListRef.current) return;
      const rootRect = root.getBoundingClientRect();
      if (jumpTarget.current !== null) {
        const target = getPageElement(jumpTarget.current)?.getBoundingClientRect();
        if (target && target.bottom > rootRect.top && target.top < rootRect.bottom) return;
        jumpTarget.current = null;
      }
      const offset = rootRect.top + Math.min(root.clientHeight / 3, 240);
      const page = findPdfPageAtOffset(numPages, offset, index =>
        getPageElement(index)?.getBoundingClientRect().bottom ?? Infinity
      );
      currentPageRef.current = page;
      setCurrentPage(page);
    });
  }, [numPages, getPageElement]);

  useEffect(() => () => {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current);
  }, []);

  // Only retrieve dimensions for the small render window. The other pages
  // remain inexpensive placeholders, so far-away citation jumps still work.
  useEffect(() => {
    if (!pdfDocument) return;
    const missing: number[] = [];
    for (let page = first; page <= last; page++) {
      if (!(page in pageLayouts)) missing.push(page);
    }
    if (!missing.length) return;
    let cancelled = false;
    async function measurePages() {
      const layouts = await Promise.all(missing.map(async page => {
        try {
          const proxy = await pdfDocument!.getPage(page);
          const viewport = proxy.getViewport({ scale: 1 });
          return [page, getPdfPageLayout(viewport.width, viewport.height, window.devicePixelRatio)] as const;
        } catch {
          return [page, null] as const;
        }
      }));
      if (cancelled) return;
      const root = containerRef.current;
      const anchor = getPageElement(currentPageRef.current);
      if (root && anchor) {
        scrollAnchor.current = {
          page: currentPageRef.current,
          top: anchor.getBoundingClientRect().top - root.getBoundingClientRect().top,
          scrollTop: root.scrollTop,
        };
      }
      setPageLayouts(previous => ({ ...previous, ...Object.fromEntries(layouts) }));
    }
    void measurePages();
    return () => { cancelled = true; };
  }, [pdfDocument, first, last, pageLayouts, getPageElement]);

  useLayoutEffect(() => {
    const root = containerRef.current;
    const anchor = scrollAnchor.current;
    scrollAnchor.current = null;
    if (!root || !anchor || Math.abs(root.scrollTop - anchor.scrollTop) > 1) return;
    const element = getPageElement(anchor.page);
    if (element) {
      root.scrollTop += element.getBoundingClientRect().top - root.getBoundingClientRect().top - anchor.top;
    }
  }, [pageLayouts, getPageElement]);

  useEffect(() => {
    if (!citation || !numPages) return;
    let highlighted: HTMLElement | null | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      jumpToPage(citation.page);
      highlighted = getPageElement(citation.page);
      highlighted?.classList.add('ring-4', 'ring-blue-500');
      timer = setTimeout(() => highlighted?.classList.remove('ring-4', 'ring-blue-500'), 2000);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      highlighted?.classList.remove('ring-4', 'ring-blue-500');
    };
  }, [citation, numPages, jumpToPage, getPageElement]);

  if (!isMounted || !documentName) return null;

  return (
    <div className="flex-1 flex flex-col bg-[#212121] h-full min-w-0">

      {/* --- Header --- */}
      <div className="bg-[#171717] border-b px-4 py-2.5 flex items-center justify-between gap-3 z-20 border-white/10 shrink-0 flex-wrap">
        <div className="flex items-center gap-3 min-w-0">
          <div className="p-2 bg-[#2f2f2f] rounded-lg border border-white/10 shrink-0">
            <FileText size={16} className="text-[#ececec]" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-[#ececec] truncate max-w-[16rem] sm:max-w-xs">{displayName || documentName}</h2>
            <p className="text-[11px] text-[#8e8e8e] uppercase tracking-wider">PDF Document</p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">

          <div className="flex items-center gap-1.5 bg-[#2f2f2f] rounded-lg px-2 py-1 border border-white/10">
            <span className="text-xs text-[#b4b4b4]">{numPages ? currentPage : '--'}</span>
            <input
              value={inputPage ?? ''}
              type="number"
              min="1"
              max={numPages || 1}
              aria-label="Jump to PDF page"
              className="w-11 bg-transparent text-[#ececec] text-center text-sm focus:outline-none appearance-none"
              onChange={(e) => {
                const val = e.target.value;
                if (val === '') {
                  setInputPage(null);
                } else {
                  setInputPage(Number(val));
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && typeof inputPage === 'number') {
                  jumpToPage(inputPage);
                }
              }}
            />
            <span className="text-xs text-[#8e8e8e]">/ {numPages || '--'}</span>
          </div>

          {actions}
          {fileUrl && (
            <a
              href={fileUrl}
              download={displayName || documentName}
              aria-label="Download PDF"
              title="Download PDF"
              className="p-2 hover:bg-[#2f2f2f] rounded-lg text-[#b4b4b4] hover:text-[#ececec] transition-colors"
            >
              <Download size={16} />
            </a>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close document viewer"
              title="Close viewer"
              className="p-2 hover:bg-red-500/15 rounded-lg text-[#b4b4b4] hover:text-red-400 transition-colors"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </div>

      {/* --- Main Content Wrapper (Critical for Layout) --- */}
      <div
        className="flex-1 relative w-full overflow-auto min-h-0 bg-[#212121] flex flex-col items-start justify-start py-6 scrollbar-hide"
        ref={containerRef}
        onScroll={handleScroll}
        style={{ overflowAnchor: 'none' }}
      >
        {/* Loading Spinner */}
        {loading && !error && (
          <div role="status" className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#212121]">
            <Loader2 className="animate-spin text-[#10a37f] mb-2" size={32} />
            <p className="text-[#b4b4b4] text-sm">Loading document...</p>
          </div>
        )}

        {/* Error Message */}
        {error ? (
          <div role="alert" className="m-auto p-6 text-center text-red-300">
            <p className="text-sm">{error}</p>
            {fileUrl && (
              <a
                href={fileUrl}
                download={displayName || documentName}
                className="mt-4 inline-block px-4 py-2 bg-[#2f2f2f] border border-white/10 rounded-full hover:bg-[#3a3a3a] text-[#ececec] text-sm transition-colors"
              >
                Download File
              </a>
            )}
          </div>
        ) : fileUrl && (
          <Document
            file={fileUrl}
            onLoadSuccess={setPdfDocument}
            onLoadError={() => setError('Could not render this PDF.')}
            onItemClick={({ pageNumber }) => jumpToPage(pageNumber)}
            loading={null}
            className="mx-auto shrink-0"
          >
            <div ref={pageListRef} className="flex flex-col items-center gap-4">
              {Array.from({ length: numPages }, (_, index) => {
                const page = index + 1;
                const measured = pageLayouts[page];
                const layout = measured ?? DEFAULT_PDF_PAGE_LAYOUT;
                const inWindow = page >= first && page <= last;
                return (
                  <div
                    key={page}
                    id={`page_${page}`}
                    data-pdf-page={page}
                    className="shadow-lg relative shrink-0 flex justify-center items-center bg-white"
                    style={{ width: layout.width, height: layout.height }}
                  >
                    {inWindow && measured ? (
                      <Page
                        pageNumber={page}
                        scale={layout.scale}
                        devicePixelRatio={layout.devicePixelRatio}
                        renderTextLayer
                        renderAnnotationLayer
                        loading={<span className="text-sm text-gray-500">Loading page {page}…</span>}
                        className="bg-white"
                      />
                    ) : (
                      <span className="text-sm text-gray-500">
                        {measured === null ? `Could not render page ${page}` : inWindow ? `Loading page ${page}…` : `Page ${page}`}
                      </span>
                    )}
                    <div className="absolute -right-10 top-0 text-xs text-[#8e8e8e] pointer-events-none">
                      {page}
                    </div>
                  </div>
                );
              })}
            </div>
          </Document>
        )}
      </div>

      {/* --- Footer Controls --- */}
      <div className="bg-[#171717] border-t border-white/10 px-6 py-2 flex items-center justify-center shrink-0">
        <span className="text-[11px] text-[#8e8e8e] tracking-wide">
          {numPages ? `${numPages} ${numPages === 1 ? 'page' : 'pages'}` : 'DocuBrain PDF Viewer'}
        </span>
      </div>
    </div>
  );
}
