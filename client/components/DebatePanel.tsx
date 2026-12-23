'use client';

import { useState } from 'react';
import type { ChatMessageSource } from '@/lib/chatHistory';
import AssistantMarkdown from './AssistantMarkdown';

export interface DebateData {
  advocate: string;
  critic: string;
  verdict: string;
  status?: string;
}

interface DebatePanelProps {
  data: DebateData;
  sources?: ChatMessageSource[];
  documentFilename?: string | null;
  roomId?: string;
  onCitationClick?: (page: number) => void;
  readOnlyShare?: boolean;
}

function isDebateComplete(data: DebateData): boolean {
  return !!data.advocate && !!data.critic && !!data.verdict;
}

function isDebateFailed(data: DebateData): boolean {
  return !data.advocate && !data.critic && !data.verdict && !data.status;
}

export default function DebatePanel({
  data,
  sources,
  documentFilename,
  roomId,
  onCitationClick,
  readOnlyShare = false,
}: DebatePanelProps) {
  const [activeTab, setActiveTab] = useState<'advocate' | 'critic' | 'verdict'>('advocate');

  const tabs = [
    { id: 'advocate' as const, label: 'Advocate', dot: 'bg-emerald-400' },
    { id: 'critic' as const, label: 'Critic', dot: 'bg-rose-400' },
    { id: 'verdict' as const, label: 'Verdict', dot: 'bg-amber-400' },
  ];

  const complete = isDebateComplete(data);
  const failed = isDebateFailed(data);

  const activeText = data[activeTab];
  const fallbackText: Record<'advocate' | 'critic' | 'verdict', string> = {
    advocate: failed ? 'The debate could not complete.' : 'Analyzing...',
    critic: failed ? 'The debate could not complete.' : 'Analyzing...',
    verdict: failed ? 'No verdict was delivered.' : complete ? '' : 'Awaiting arguments...',
  };

  return (
    <div className="w-full my-2.5 animate-fadeInUp min-w-0">
      {/* Status */}
      {data.status && (
        <p role="status" className="text-xs text-[#8e8e8e] mb-2 italic">{data.status}</p>
      )}

      {/* Segmented Tab Bar */}
      <div
        role="tablist"
        aria-label="Debate perspectives"
        className="flex gap-1 p-1 rounded-xl bg-[#171717] border border-white/10 mb-2"
      >
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white/40 ${
                isActive
                  ? 'bg-[#2f2f2f] text-[#ececec]'
                  : 'text-[#8e8e8e] hover:text-[#b4b4b4] hover:bg-white/5'
              }`}
            >
              <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${tab.dot}`} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Content Panel */}
      <div
        role="tabpanel"
        aria-label={activeTab}
        className="p-3.5 rounded-xl bg-[#2a2a2a] border border-white/10"
      >
        {activeText ? (
          <AssistantMarkdown
            content={activeText}
            sources={sources}
            documentFilename={documentFilename}
            roomId={roomId}
            onCitationClick={onCitationClick}
            readOnlyShare={readOnlyShare}
          />
        ) : (
          <p className="text-sm text-[#8e8e8e] italic">{fallbackText[activeTab]}</p>
        )}
      </div>
    </div>
  );
}
