'use client';

import Link from 'next/link';
import { FileText } from 'lucide-react';
import type { ChatMessageSource, DebateMessageData } from '@/lib/chatHistory';
import { getCrossDocHref, partitionSources } from '@/lib/assistantMarkdown';

interface SourcesSectionProps {
  sources?: ChatMessageSource[];
  content?: string;
  debate?: DebateMessageData;
  warning?: string | null;
  documentFilename?: string | null;
  roomId?: string;
  onCitationClick?: (page: number) => void;
  readOnlyShare?: boolean;
}

function SourceRow({
  source,
  documentFilename,
  roomId,
  onCitationClick,
  readOnlyShare,
}: {
  source: ChatMessageSource;
  documentFilename?: string | null;
  roomId?: string;
  onCitationClick?: (page: number) => void;
  readOnlyShare?: boolean;
}) {
  const page = source.pageNumber;
  if (!page) return null;

  const isOtherFile = !!source.filename && source.filename !== documentFilename;
  const crossDocHref = getCrossDocHref(source, documentFilename, roomId, readOnlyShare);
  const badge = source.citationId ? (
    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#171717] border border-white/10 text-[10px] font-medium text-[#b4b4b4] shrink-0">
      {source.citationId}
    </span>
  ) : null;

  return (
    <div className="rounded-lg bg-[#2a2a2a] border border-white/10 px-2.5 py-2 space-y-1">
      <div className="flex items-center gap-2 min-w-0">
        {badge}
        {crossDocHref ? (
          <Link
            href={crossDocHref}
            className="flex items-center gap-1 min-w-0 text-xs text-[#93c5fd] hover:text-[#bfdbfe] hover:underline underline-offset-2"
          >
            <FileText size={12} className="shrink-0" />
            <span className="truncate">{source.documentTitle || source.filename} · p.{page}</span>
          </Link>
        ) : isOtherFile ? (
          <span className="flex items-center gap-1 min-w-0 text-xs text-amber-300/90">
            <FileText size={12} className="shrink-0" />
            <span className="truncate">{source.documentTitle || source.filename} · p.{page}</span>
          </span>
        ) : onCitationClick ? (
          <button
            type="button"
            onClick={() => onCitationClick(page)}
            className="flex items-center gap-1 min-w-0 text-xs text-[#10a37f] hover:text-[#34d399] hover:underline underline-offset-2 cursor-pointer"
          >
            <FileText size={12} className="shrink-0" />
            <span>Page {page}</span>
          </button>
        ) : (
          <span className="flex items-center gap-1 min-w-0 text-xs text-[#b4b4b4]">
            <FileText size={12} className="shrink-0" />
            <span>Page {page}</span>
          </span>
        )}
      </div>
      {source.textSnippet && (
        <details className="text-[11px] text-[#8e8e8e]">
          <summary className="cursor-pointer hover:text-[#ececec]">Evidence excerpt</summary>
          <p className="mt-1 whitespace-pre-wrap break-words rounded bg-[#171717] p-2 text-[#b4b4b4] leading-relaxed">
            {source.textSnippet}
          </p>
        </details>
      )}
    </div>
  );
}

export default function SourcesSection({
  sources,
  content,
  debate,
  warning,
  documentFilename,
  roomId,
  onCitationClick,
  readOnlyShare = false,
}: SourcesSectionProps) {
  const { citedSources, otherSources } = partitionSources(sources, content, debate);
  if (citedSources.length === 0 && otherSources.length === 0 && !warning) return null;

  return (
    <div className="mt-3 space-y-2 border-t border-white/10 pt-2.5">
      {warning && (
        <p className="text-xs text-amber-300">{warning}</p>
      )}

      {citedSources.length > 0 && (
        <div className="space-y-1.5">
          <span className="block text-[11px] text-[#8e8e8e] font-medium uppercase tracking-wider">
            Sources
          </span>
          <div className="space-y-1.5">
            {citedSources.map((source, i) => (
              <SourceRow
                key={`${source.citationId ?? 'src'}-${source.filename ?? ''}-${source.pageNumber}-${i}`}
                source={source}
                documentFilename={documentFilename}
                roomId={roomId}
                onCitationClick={onCitationClick}
                readOnlyShare={readOnlyShare}
              />
            ))}
          </div>
        </div>
      )}

      {otherSources.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer text-[11px] font-medium text-[#8e8e8e] hover:text-[#b4b4b4] select-none py-1">
            Other retrieved evidence ({otherSources.length})
          </summary>
          <div className="mt-1.5 space-y-1.5">
            {otherSources.map((source, i) => (
              <SourceRow
                key={`${source.citationId ?? 'other'}-${source.filename ?? ''}-${source.pageNumber}-${i}`}
                source={source}
                documentFilename={documentFilename}
                roomId={roomId}
                onCitationClick={onCitationClick}
                readOnlyShare={readOnlyShare}
              />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
