'use client';

import Link from 'next/link';
import { isAxiosError } from 'axios';
import { pollDocumentStatus } from '@/lib/documentStatusPolling';
import { useEffect, useState, useRef, useMemo, Suspense } from 'react';
import ShareDocumentDialog from '@/components/ShareDocumentDialog';
import ChatSidebar from '@/components/ChatSidebar';
import dynamic from 'next/dynamic';
const DocumentViewer = dynamic(() => import('@/components/DocumentViewer'), { ssr: false });
import InfoPanel from '@/components/InfoPanel';
import { Menu, Loader, CheckCircle, X, AlertTriangle } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { docsService } from '@/services/docsService';
import { getUploadErrorMessage } from '@/lib/uploadError';

import { PanelGroup, Panel, PanelResizeHandle } from 'react-resizable-panels';

// Maps processing stages to user-friendly icons and labels
function getStageDisplay(stage?: string | null): { icon: string; label: string } {
  switch (stage) {
    case 'parsing': return { icon: '📄', label: 'Extracting text from your document...' };
    case 'chunking': return { icon: '🧩', label: 'Splitting into chunks and creating embeddings...' };
    case 'uploading': return { icon: '💾', label: 'Saving vectors to database...' };
    case 'searchable': return { icon: '🔍', label: 'Document is searchable! Building search tree...' };
    case 'tree_building': return { icon: '🌳', label: 'Building search tree (AI summarization)...' };
    case 'clustering': return { icon: '🌳', label: 'Grouping related text into clusters...' };
    case 'summarizing': return { icon: '🤖', label: 'AI is summarizing clusters...' };
    case 'indexing': return { icon: '💾', label: 'Saving tree summaries to database...' };
    case 'complete': return { icon: '✅', label: 'Document is fully indexed and ready!' };
    case 'complete_partial': return { icon: '⚠️', label: 'Basic search ready. Enhanced search partially built.' };
    case 'failed': return { icon: '❌', label: 'Processing failed. Basic search may still work.' };
    default: return { icon: '⏳', label: 'Processing your document...' };
  }
}

function ViewerContent() {

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [rightPanelCollapsed] = useState(false);
  const [viewerClosedDocId, setViewerClosedDocId] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadState, setUploadState] = useState<{
    status: 'idle' | 'uploading' | 'processing' | 'success' | 'error';
    progress: number;
    filename: string;
    displayName?: string;
    docId?: string;
    error?: string;
  }>({ status: 'idle', progress: 0, filename: '' });

  // ── Processing status polling ──
  const [docStatusState, setDocStatusState] = useState<{ docId: string | null; status: string; roomId?: string; stage?: { stage: string; message: string } | null }>({ docId: null, status: 'unknown' });
  const [pollRevision, setPollRevision] = useState(0);
  const [retryingDocId, setRetryingDocId] = useState<string | null>(null);
  const retryRequest = useRef<AbortController | null>(null);
  const [dismissedDocId, setDismissedDocId] = useState<string | null>(null);


  const [citationOverride, setCitationOverride] = useState<{ docId: string | null; requestedPage: number; page: number } | null>(null);

  const searchParams = useSearchParams();

  const filename = searchParams.get('file');
  const docId = searchParams.get('docId');
  const displayName = searchParams.get('name') || filename;
  const requestedPage = Number(searchParams.get('page'));
  const viewerClosed = !!docId && viewerClosedDocId === docId;
  const statusBannerDismissed = !!docId && dismissedDocId === docId;
  const isRetrying = !!docId && retryingDocId === docId;
  const docStatus = docStatusState.docId === docId ? docStatusState : { docId, status: 'unknown', roomId: undefined, stage: undefined };
  const roomId = docStatus.roomId;
  const roomsHref = roomId ? `/rooms?roomId=${encodeURIComponent(roomId)}` : '/rooms';
  const targetPage = useMemo(() => {
    if (citationOverride && citationOverride.docId === docId && citationOverride.requestedPage === requestedPage) {
      return { page: citationOverride.page };
    }
    return Number.isSafeInteger(requestedPage) && requestedPage > 0 ? { page: requestedPage } : null;
  }, [citationOverride, docId, requestedPage]);

  useEffect(() => {
    return () => retryRequest.current?.abort();
  }, [docId]);

  // Listen for reopen-viewer events (e.g. clicking the same doc again after closing)
  useEffect(() => {
    const handler = () => setViewerClosedDocId(null);
    window.addEventListener('reopen-viewer', handler);
    return () => window.removeEventListener('reopen-viewer', handler);
  }, []);

  // ── Poll document processing status ──
  useEffect(() => {
    if (!docId) return;

    let dismissTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = pollDocumentStatus(
      signal => docsService.getDocumentStatus(docId, signal),
      status => {
        setDocStatusState({ ...status, docId });
        if (status.status === 'ready') {
          dismissTimer = setTimeout(() => setDismissedDocId(docId), 5000);
        }
      },
      error => {
        if (isAxiosError(error) && error.response?.status === 404) {
          setDocStatusState({ docId, status: 'unavailable' });
          return;
        }
        console.error('Could not refresh document status');
      },
    );
    return () => {
      stop();
      clearTimeout(dismissTimer);
    };
  }, [docId, pollRevision]);


  const handleUploadClick = () => {
    if (fileInputRef.current) {
      fileInputRef.current.click();
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadState({ status: 'uploading', progress: 0, filename: file.name });

    try {
      const data = await docsService.uploadDocument(file, (percent) => {
        setUploadState(prev => ({ ...prev, progress: percent }));
        if (percent >= 100) {
          setUploadState(prev => ({ ...prev, status: 'processing' }));
        }
      });

      const finalDocName = data.filename ?? file.name;
      const finalDisplayName = data.originalName ?? file.name;

      setUploadState(prev => ({ ...prev, status: 'success', docId: data.docId, filename: finalDocName, displayName: finalDisplayName }));

      // Tell InfoPanel to refresh the library list
      window.dispatchEvent(new Event('refresh-library'));

      // Keep success banner for 5 seconds so user can click 'Open Document' if they want
      setTimeout(() => {
        setUploadState({ status: 'idle', progress: 0, filename: '' });
      }, 5000);

    } catch (error) {
      const message = getUploadErrorMessage(error);
      console.error("Background upload failed");
      setUploadState(prev => ({ ...prev, status: 'error', error: message }));
      setTimeout(() => {
        setUploadState({ status: 'idle', progress: 0, filename: '' });
      }, 6000);
    }

    e.target.value = '';
  };

  const handleCitationClick=(pageNumber: number)=>{
    setViewerClosedDocId(null);
    setCitationOverride({ docId, requestedPage, page: pageNumber });
  };

  // Determine what the processing banner should show
  const isProcessing = docStatus.status === 'processing';
  const isFailed = docStatus.status === 'failed';
  const isReady = docStatus.status === 'ready';
  const processingStage = isReady ? 'complete' : isFailed ? 'failed' : (docStatus.stage?.stage || null);
  const stageDisplay = getStageDisplay(processingStage);
  const stageMessage = isFailed
    ? (docStatus.stage?.message || "Indexing failed. Try uploading a text-based PDF.")
    : (docStatus.stage?.message || stageDisplay.label);
  const showBanner = (isProcessing || isFailed || isReady) && !statusBannerDismissed;

  const handleRetry = async () => {
    if (!docId || isRetrying) return;
    const controller = new AbortController();
    retryRequest.current = controller;
    setRetryingDocId(docId);
    try {
      await docsService.retryDocument(docId, controller.signal);
      if (controller.signal.aborted) return;
      setDocStatusState({ docId, status: 'processing', stage: { stage: 'parsing', message: 'Restarting processing...' } });
      setDismissedDocId(null);
      setPollRevision(revision => revision + 1);
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        alert((isAxiosError(error) && error.response?.data?.error) || 'Retry failed');
      }
    } finally {
      if (retryRequest.current === controller) {
        retryRequest.current = null;
        if (!controller.signal.aborted) setRetryingDocId(null);
      }
    }
  };

  return (
    <div className="flex flex-col h-screen w-full overflow-hidden bg-background">
      {docStatus.status === 'unavailable' && (
        <div role="alert" className="mx-4 mt-2 glass p-3 rounded-lg border border-red-500/30 text-sm">
          This document is unavailable. <Link href="/viewer" className="text-blue-300 underline">Return to your library</Link>.
        </div>
      )}
      {/* ── Processing Status Banner ── */}
      {showBanner && (
        <div className={`flex-shrink-0 mx-4 mt-2 mb-0 glass p-3 rounded-lg border flex items-center gap-3 animate-fadeInUp z-50 ${isFailed ? 'border-red-500/30' : 'border-blue-500/20'}`}>
          <div className="flex items-center gap-2 flex-1">
            {processingStage === 'failed' ? (
              <AlertTriangle size={16} className="text-red-400 flex-shrink-0" />
            ) : processingStage === 'complete' || processingStage === 'complete_partial' ? (
              <CheckCircle size={16} className="text-green-400 flex-shrink-0" />
            ) : (
              <Loader size={16} className="text-blue-400 animate-spin flex-shrink-0" />
            )}
            <div className="flex-1 min-w-0">
              <p className="text-sm text-white font-medium">
                <span className="mr-1.5">{stageDisplay.icon}</span>
                {stageMessage}
              </p>
              {processingStage && processingStage !== 'complete' && processingStage !== 'failed' && (
                <p className="text-xs text-gray-400 mt-0.5">Chat is available when indexing finishes.</p>
              )}
            </div>
          </div>

          {isFailed && (
            <button
              onClick={handleRetry}
              disabled={isRetrying}
              className="px-3 py-1 text-xs font-medium bg-red-500/20 text-red-200 hover:bg-red-500/40 rounded transition-colors"
            >
              {isRetrying ? 'Retrying...' : 'Retry'}
            </button>
          )}

          <button
            type="button"
            onClick={() => setDismissedDocId(docId)}
            aria-label="Dismiss status banner"
            className="p-1 hover:bg-[#3a3a3a] rounded text-[#8e8e8e] hover:text-[#ececec] transition-colors flex-shrink-0 ml-2"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <div className="flex flex-1 overflow-hidden">
        {/* Menu Button to restore sidebar */}
        {sidebarCollapsed && (
          <button
            type="button"
            onClick={() => setSidebarCollapsed(false)}
            aria-label="Open chat sidebar"
            className="fixed bottom-5 left-4 z-50 p-2.5 bg-[#2f2f2f] border border-white/15 rounded-full text-[#ececec] hover:bg-[#3a3a3a] shadow-lg transition-colors"
          >
            <Menu size={18} />
          </button>
        )}

        <PanelGroup direction="horizontal" className="flex-1 overflow-hidden">
          {/* Left Sidebar - Chat */}
          {!sidebarCollapsed && docId && (
            <>
              <Panel defaultSize={28} minSize={18} maxSize={50} id="chat" order={1} className="flex h-full flex-col z-40 md:z-0 left-0 top-0 md:relative fixed w-screen md:w-auto">
                <ChatSidebar
                  key={docId}
                  documentFilename={filename}
                  roomId={roomId}
                  docId={docId}
                  isFullScreen={viewerClosed}
                  onUploadClick={handleUploadClick}
                  isCollapsed={sidebarCollapsed}
                  onCollapsedChange={setSidebarCollapsed}
                  onCitationClick={handleCitationClick}
                />
              </Panel>
              {!viewerClosed && (
                <PanelResizeHandle className="w-[3px] bg-white/5 hover:bg-[#10a37f] transition-colors cursor-col-resize active:bg-[#10a37f] hidden md:flex" />
              )}
            </>
          )}

          {/* Empty state when no document is selected */}
          {!docId && (
            <Panel defaultSize={80} minSize={30} id="empty" order={2} className="flex flex-col h-full items-center justify-center p-6 bg-[#212121]">
              <div className="max-w-sm text-center space-y-4">
                <h1 className="text-xl font-semibold text-[#ececec]">Select a document</h1>
                <p className="text-sm text-[#b4b4b4]">Choose a PDF from your library or upload a new text-based PDF to start asking questions.</p>
                <div className="flex justify-center gap-3">
                  <button
                    type="button"
                    onClick={handleUploadClick}
                    className="px-5 py-2 rounded-full text-sm font-medium bg-[#ececec] text-[#171717] hover:bg-white transition-colors"
                  >
                    Upload PDF
                  </button>
                  <Link href="/rooms" className="px-5 py-2 rounded-full text-sm font-medium bg-[#2f2f2f] text-[#ececec] border border-white/10 hover:bg-[#3a3a3a] transition-colors">
                    Rooms
                  </Link>
                </div>
              </div>
            </Panel>
          )}

          {/* Center - Document Viewer */}
          {(!viewerClosed && docId) && (
            <Panel defaultSize={52} minSize={30} id="viewer" order={2} className="flex-col h-full overflow-hidden flex">
              {filename && docId && (
                <DocumentViewer
                  key={docId}
                  docId={docId}
                  citation={targetPage}
                  actions={<>
                    <Link href={roomsHref} className="rounded-lg px-2.5 py-1 text-xs font-medium text-[#b4b4b4] hover:text-[#ececec] hover:bg-[#2f2f2f] transition-colors">
                      {roomId ? 'Open room' : 'Rooms'}
                    </Link>
                    <ShareDocumentDialog docId={docId} roomScoped={!!roomId} />
                  </>}
                  documentName={filename}
                  displayName={displayName || undefined}
                  onClose={() => setViewerClosedDocId(docId)} />
              )}
            </Panel>
          )}

          {/* Right Panel - Info (Hidden on mobile) */}
          {!rightPanelCollapsed && (
            <>
              {(!viewerClosed && docId) && (
                <PanelResizeHandle className="w-[3px] bg-white/10 hover:bg-blue-500 transition-colors cursor-col-resize active:bg-blue-600 hidden lg:flex" />
              )}
              <Panel defaultSize={20} minSize={15} maxSize={35} id="info" order={3} className="hidden lg:flex flex-col h-full">
                <InfoPanel
                  currentDocId={docId ?? undefined}
                  onUploadDocument={handleUploadClick}
                  />
              </Panel>
            </>
          )}
        </PanelGroup>

        {/* Mobile Overlay - Click outside to close sidebar */}
        {!sidebarCollapsed && (
          <div
            className="fixed inset-0 bg-black/50 z-30 md:hidden"
            onClick={() => setSidebarCollapsed(true)}
          />
        )}

        {/* Upload Modal (Mobile Transition) / Toast */}
        {uploadState.status !== 'idle' && (
          <div className="fixed bottom-6 right-6 z-50 glass-glow p-4 rounded-xl min-w-[300px] border border-white/10 shadow-2xl animate-fadeInUp bg-black/80 backdrop-blur-md">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                {uploadState.status === 'uploading' && <Loader size={16} className="text-blue-400 animate-spin" />}
                {uploadState.status === 'processing' && <Loader size={16} className="text-yellow-400 animate-spin" />}
                {uploadState.status === 'success' && <CheckCircle size={16} className="text-green-400" />}
                {uploadState.status === 'error' && <X size={16} className="text-red-400" />}
                <span className="text-sm font-medium text-[#ececec] truncate max-w-[170px]" title={uploadState.displayName || uploadState.filename}>
                  {uploadState.displayName || uploadState.filename}
                </span>
              </div>
              <span className="text-xs text-white/70">
                {uploadState.status === 'uploading' ? `${Math.round(uploadState.progress)}%` :
                 uploadState.status === 'processing' ? 'Processing...' :
                 uploadState.status === 'success' ? 'Uploaded' : 'Failed'}
              </span>
            </div>

            {(uploadState.status === 'uploading' || uploadState.status === 'processing') && (
              <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${uploadState.status === 'processing' ? 'bg-yellow-400 w-full animate-pulse' : 'bg-blue-400'}`}
                  style={{ width: uploadState.status === 'uploading' ? `${uploadState.progress}%` : '100%' }}
                />
              </div>
            )}

            {uploadState.status === 'error' && uploadState.error && (
              <p role="alert" className="text-xs text-red-300 mt-1 break-words max-w-[268px]">
                {uploadState.error}
              </p>
            )}

            {uploadState.status === 'success' && uploadState.docId && (
              <div className="mt-2 flex justify-end">
                <a
                  href={`/viewer?docId=${encodeURIComponent(uploadState.docId)}&file=${encodeURIComponent(uploadState.filename)}&name=${encodeURIComponent(uploadState.displayName || uploadState.filename)}`}
                  className="text-xs bg-[#ececec] hover:bg-white text-[#171717] font-medium px-3 py-1 rounded-full transition-colors"
                >
                  Open Document
                </a>
              </div>
            )}
          </div>
        )}

        {/* Hidden file input */}
        <input
          type="file"
          ref={fileInputRef}
          onChange={handleFileChange}
          className="hidden"
          accept=".pdf,.docx,.txt,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,application/vnd.openxmlformats-officedocument.presentationml.presentation"
        />
      </div>
    </div>
  );
}

export default function ViewerPage() {
  return (
    <Suspense fallback={
      <div className="flex-1 flex items-center justify-center bg-background min-h-screen">
        <Loader size={40} className="animate-spin text-blue-500" />
      </div>
    }>
      <ViewerContent />
    </Suspense>
  );
}
