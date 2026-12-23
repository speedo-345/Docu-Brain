'use client';

import Link from 'next/link';
import { useState, useEffect, useCallback } from 'react';
import { isAxiosError } from 'axios';
import { useRouter } from 'next/navigation';
import { ChevronDown, ChevronUp, Plus, FileText, Trash2, Loader2 } from 'lucide-react';
import { docsService } from '@/services/docsService';

interface InfoPanelProps {
  currentDocId?: string;
  onUploadDocument?: () => void;
}

interface DocItem {
  _id: string;
  filename: string;
  originalName?: string;
  createdAt: string;
  roomId?: string;
}

export default function InfoPanel({
  currentDocId,
  onUploadDocument,
}: InfoPanelProps) {

  const router = useRouter();
  const [documents, setDocuments] = useState<DocItem[]>([]);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deletionError, setDeletionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [expandedSections, setExpandedSections] = useState({
    library: true,
    actions: true,
  });

  const loadLibrary = useCallback(async () => {
    try {
      setLoading(true);
      const list = await docsService.getMyDocuments();
      setDocuments(list);
    } catch (error) {
      console.error("Failed to load history", error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    docsService.getMyDocuments()
      .then((list) => {
        if (active) setDocuments(list);
      })
      .catch((error) => {
        console.error("Failed to load history", error);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const handler = () => {
      void loadLibrary();
    };
    window.addEventListener('refresh-library', handler);
    return () => {
      active = false;
      window.removeEventListener('refresh-library', handler);
    };
  }, [loadLibrary]);

  const handleDocClick = (doc: DocItem) => {
    const name = doc.originalName || doc.filename;
    router.push(`/viewer?docId=${doc._id}&file=${encodeURIComponent(doc.filename)}&name=${encodeURIComponent(name)}${doc.roomId ? `&roomId=${encodeURIComponent(doc.roomId)}` : ''}`);
    // Force page-level state refresh in case docId didn't change (viewer was just closed)
    window.dispatchEvent(new Event('reopen-viewer'));
  }

  const handleDelete = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (deletingId || !confirm('Delete this document? Chat history will be lost.')) return;

    setDeletionError(null);
    setDeletingId(id);
    try {
      await docsService.deleteDocument(id);
      setDocuments(previous => previous.filter(doc => doc._id !== id));
      if (new URLSearchParams(window.location.search).get('docId') === id) router.replace('/viewer');
    } catch (error) {
      setDeletionError((isAxiosError(error) && error.response?.data?.error) || 'Could not delete this document. Please retry.');
    } finally {
      setDeletingId(null);
    }
  };


  const toggleSection = (section: keyof typeof expandedSections) => {
    setExpandedSections((prev) => ({ ...prev, [section]: !prev[section] }));
  };

  return (
    <div className="w-full h-full bg-[#171717] border-l border-white/10 flex flex-col overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/10 flex-shrink-0">
        <h2 className="text-sm font-semibold text-[#ececec] tracking-tight">Library</h2>
        <span className="text-xs text-[#b4b4b4] bg-[#2f2f2f] px-2 py-0.5 rounded-full">
          {documents.length}
        </span>
      </div>

      {/* Scrollable Content */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3 scrollbar-hide">
        {/* Upload Button */}
        <button
          type="button"
          onClick={onUploadDocument}
          className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg bg-[#2f2f2f] hover:bg-[#3a3a3a] border border-white/10 transition-colors text-[#ececec] text-sm font-medium"
        >
          <Plus size={16} />
          <span>Upload PDF</span>
        </button>

        <Link href="/rooms" className="block rounded-lg border border-white/10 px-3 py-2 text-center text-sm text-[#b4b4b4] hover:text-[#ececec] hover:bg-[#2f2f2f] transition-colors">
          Document rooms
        </Link>

        {/* Library Section */}
        <div className="rounded-xl overflow-hidden">
          <button
            type="button"
            onClick={() => toggleSection('library')}
            aria-expanded={expandedSections.library}
            className="w-full flex items-center justify-between px-2.5 py-2 hover:bg-[#2f2f2f] rounded-lg transition-colors"
          >
            <h3 className="text-xs font-medium uppercase tracking-wider text-[#8e8e8e] flex items-center gap-2">
              <FileText size={14} className="text-[#b4b4b4]" />
              My Documents
            </h3>
            {expandedSections.library ? <ChevronUp size={14} className="text-[#8e8e8e]" /> : <ChevronDown size={14} className="text-[#8e8e8e]" />}
          </button>

          {expandedSections.library && (
            <div className="mt-1 space-y-0.5">
              {deletionError && <p role="alert" className="p-2 text-xs text-red-300">{deletionError}</p>}
              {loading ? (
                <div role="status" aria-label="Loading documents" className="flex justify-center p-4">
                  <Loader2 size={18} className="animate-spin text-[#8e8e8e]" />
                </div>
              ) : documents.length === 0 ? (
                <p className="text-xs text-center text-[#8e8e8e] p-4">No documents yet.</p>
              ) : (
                documents.map((doc) => {
                  const active = currentDocId === doc._id;
                  const label = doc.originalName || doc.filename;
                  return (
                    <div
                      key={doc._id}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleDocClick(doc)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleDocClick(doc);
                        }
                      }}
                      className={`group flex items-center justify-between px-2.5 py-2 rounded-lg cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/35 ${active
                        ? 'bg-[#2f2f2f] text-[#ececec]'
                        : 'hover:bg-[#2a2a2a] text-[#b4b4b4]'
                        }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileText size={15} className={active ? 'text-[#10a37f] shrink-0' : 'text-[#8e8e8e] shrink-0'} />
                        <div className="min-w-0">
                          <p className={`text-sm truncate ${active ? 'text-[#ececec] font-medium' : 'text-[#ececec]/90'}`}>
                            {label}
                          </p>
                          <p className="text-[11px] text-[#8e8e8e]">
                            {new Date(doc.createdAt).toLocaleDateString()}
                          </p>
                        </div>
                      </div>

                      {/* Delete Button */}
                      <button
                        type="button"
                        onClick={(e) => handleDelete(e, doc._id)}
                        disabled={deletingId !== null}
                        aria-label={`Delete ${label}`}
                        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 p-1.5 hover:bg-red-500/20 rounded-md text-[#8e8e8e] hover:text-red-400 transition-all shrink-0"
                        title="Delete"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="border-t border-white/10 px-4 py-2.5 flex-shrink-0">
        <p className="text-[11px] text-center text-[#8e8e8e]">
          {documents.length} {documents.length === 1 ? 'document' : 'documents'} saved
        </p>
      </div>
    </div>
  );
}