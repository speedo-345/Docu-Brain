'use client';

import { useState, useRef, useEffect, useMemo } from 'react';
import { Send, Menu, X, Mic, MicOff, VolumeX } from 'lucide-react';
import { docsService } from '@/services/docsService';
import AssistantMarkdown from './AssistantMarkdown';
import ChatChart, { ChartPayload } from './ChatChart';
import DebatePanel, { DebateData } from './DebatePanel';
import SourcesSection from './SourcesSection';
import CitationCheckStatus from './CitationCheckStatus';
import { useVoiceInput } from '@/hooks/useVoiceInput';
import { useVoiceOutput } from '@/hooks/useVoiceOutput';
import {
  CHAT_PAGE_SIZE,
  createWelcomeMessage,
  formatHistoryMessages,
  mergeChatHistory,
  beginChatTurn,
  getCitationWarning,
  type ChatMessageItem,
  type ChatHistoryCursor,
} from '@/lib/chatHistory';

type Message = ChatMessageItem & {
  chart?: ChartPayload;
  debate?: DebateData;
  failed?: boolean;
};

interface ChatSidebarProps {
  docId: string;
  documentFilename: string | null;
  roomId?: string;
  onUploadClick?: () => void;
  isCollapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  onCitationClick: (page: number) => void;
  isFullScreen?: boolean;
}

export default function ChatSidebar({
  docId,
  documentFilename,
  roomId,
  isCollapsed = false,
  onCollapsedChange,
  onCitationClick,
}: ChatSidebarProps) {
  const [historyState, setHistoryState] = useState<{
    docId: string;
    messages: Message[];
    hasMoreHistory: boolean;
    isLoadingOlder: boolean;
  }>(() => ({
    docId,
    messages: [createWelcomeMessage()],
    hasMoreHistory: false,
    isLoadingOlder: false,
  }));
  const isCurrentDoc = historyState.docId === docId;
  const messages = useMemo<Message[]>(
    () => (isCurrentDoc ? historyState.messages : [createWelcomeMessage()]),
    [isCurrentDoc, historyState.messages]
  );
  const hasMoreHistory = isCurrentDoc ? historyState.hasMoreHistory : false;
  const isLoadingOlder = isCurrentDoc ? historyState.isLoadingOlder : false;
  const setMessages = (updater: (prev: Message[]) => Message[]) => {
    setHistoryState(prev => {
      const base = prev.docId === docId
        ? prev
        : { docId, messages: [createWelcomeMessage()], hasMoreHistory: false, isLoadingOlder: false };
      return { ...base, messages: updater(base.messages) };
    });
  };

  const [inputValue, setInputValue] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const oldestSaved = useRef<ChatHistoryCursor | undefined>(undefined);
  const historyRequest = useRef<AbortController | null>(null);
  const searchRequest = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const skipAutoScrollRef = useRef(false);
  const voiceTriggeredRef = useRef(false);
  const sendMessageRef = useRef<(isVoice?: boolean, overrideQuery?: string) => Promise<void>>(async () => {});
  const fullAnswerRef = useRef('');

  // Voice hooks
  const { isListening, startListening, stopListening, isSupported: micSupported } = useVoiceInput({
    onTranscript: (text) => {
      if (text) setInputValue(text);
    },
    onStop: (finalText) => {
      if (voiceTriggeredRef.current && finalText.trim()) {
        voiceTriggeredRef.current = false;
        void sendMessageRef.current(true, finalText);
      }
    },
  });
  const { isSpeaking, speak, stop: stopSpeaking, isSupported: ttsSupported } = useVoiceOutput();

  useEffect(() => {
    if (!docId) return;

    const controller = new AbortController();
    historyRequest.current = controller;
    oldestSaved.current = undefined;

    const loadHistory = async () => {
      try {
        const history = await docsService.getChatHistory(docId, undefined, controller.signal, CHAT_PAGE_SIZE);
        if (controller.signal.aborted) return;

        const formatted = formatHistoryMessages(history);
        if (formatted.length > 0) {
          oldestSaved.current = { timestamp: formatted[0].timestamp.toISOString(), id: formatted[0].id };
          setHistoryState(prev => {
            const currentMessages = prev.docId === docId ? prev.messages : [createWelcomeMessage()];
            return {
              docId,
              messages: mergeChatHistory(currentMessages, formatted),
              hasMoreHistory: formatted.length >= CHAT_PAGE_SIZE,
              isLoadingOlder: false,
            };
          });
        }
      } catch (error: unknown) {
        const err = error as { name?: string; code?: string } | null | undefined;
        if (controller.signal.aborted || err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
          return;
        }
        console.error("Failed to load history");
      }
    };
    void loadHistory();

    return () => {
      controller.abort();
      voiceTriggeredRef.current = false;
      searchRequest.current?.abort();
      searchRequest.current = null;
    };
  }, [docId]);

  const handleLoadOlder = async () => {
    if (!docId || isLoadingOlder || !hasMoreHistory) return;
    const cursor = oldestSaved.current;
    const controller = historyRequest.current;
    if (!cursor || !controller || controller.signal.aborted) return;

    setHistoryState(prev => prev.docId === docId ? { ...prev, isLoadingOlder: true } : prev);
    try {
      const older = await docsService.getChatHistory(
        docId,
        cursor,
        controller.signal,
        CHAT_PAGE_SIZE
      );
      if (controller.signal.aborted) return;
      const formatted = formatHistoryMessages(older);
      if (formatted.length > 0) {
        oldestSaved.current = { timestamp: formatted[0].timestamp.toISOString(), id: formatted[0].id };
        skipAutoScrollRef.current = true;
      }
      setHistoryState(prev => {
        if (prev.docId !== docId) return prev;
        return {
          ...prev,
          messages: formatted.length > 0 ? mergeChatHistory(prev.messages, formatted) : prev.messages,
          hasMoreHistory: formatted.length >= CHAT_PAGE_SIZE,
          isLoadingOlder: false,
        };
      });
    } catch {
      if (!controller.signal.aborted) {
        console.error("Failed to load older history");
        setHistoryState(prev => prev.docId === docId ? { ...prev, isLoadingOlder: false } : prev);
      }
    }
  };

  useEffect(() => {
    if (skipAutoScrollRef.current) {
      skipAutoScrollRef.current = false;
      return;
    }
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  const handleSendMessage = async (isVoice: boolean = false, overrideQuery?: string, retryTurnId?: string) => {
    const queryText = overrideQuery ?? inputValue;
    if (!docId || !queryText.trim() || searchRequest.current) return;

    const currentQuery = queryText;
    const turnId = retryTurnId ?? crypto.randomUUID();
    const controller = new AbortController();
    searchRequest.current = controller;
    setIsTyping(true);
    fullAnswerRef.current = '';

    const userMessage: Message = {
      id: `${turnId}:user`,
      turnId,
      role: 'user',
      content: currentQuery,
      timestamp: new Date(),
    };
    const aiMessageId = `${turnId}:assistant`;
    const initialAiMessage: Message = {
      id: aiMessageId,
      turnId,
      role: 'assistant',
      content: "",
      timestamp: new Date(),
      sources: []
    };

    setMessages(prev => beginChatTurn(prev, userMessage, initialAiMessage));
    if (!retryTurnId) setInputValue('');

    try {
      await docsService.searchDocument(
        currentQuery,
        docId,
        (chunk) => {
            fullAnswerRef.current += chunk;
            setMessages(prev => prev.map(m =>
                m.id === aiMessageId
                    ? { ...m, content: m.content + chunk }
                    : m
            ));
        },
        (sources) => {
            setMessages(prev => prev.map(m =>
                m.id === aiMessageId
                    ? { ...m, sources }
                    : m
            ));
        },
        (chartData) => {
            setMessages(prev => prev.map(m =>
                m.id === aiMessageId
                    ? { ...m, chart: chartData }
                    : m
            ));
        },
        (debateType, debateData) => {
            setMessages(prev => prev.map(m => {
                if (m.id !== aiMessageId) return m;
                const currentDebate = m.debate || { advocate: '', critic: '', verdict: '', status: '' };
                if (debateType === 'debate_advocate_delta') {
                    return { ...m, debate: { ...currentDebate, advocate: currentDebate.advocate + debateData } };
                } else if (debateType === 'debate_critic_delta') {
                    return { ...m, debate: { ...currentDebate, critic: currentDebate.critic + debateData } };
                } else if (debateType === 'debate_advocate') {
                    return { ...m, debate: { ...currentDebate, advocate: debateData } };
                } else if (debateType === 'debate_critic') {
                    return { ...m, debate: { ...currentDebate, critic: debateData } };
                } else if (debateType === 'debate_verdict') {
                    return { ...m, debate: { ...currentDebate, verdict: currentDebate.verdict + debateData, status: '' } };
                } else if (debateType === 'debate_status') {
                    return { ...m, debate: { ...currentDebate, status: debateData } };
                }
                return m;
            }));
        },
        turnId,
        controller.signal,
        (citationVerification) => {
            setMessages(prev => prev.map(m => m.id === aiMessageId ? { ...m, citationVerification } : m));
        }
      );

    } catch (error) {
      if (controller.signal.aborted) return;
      console.error("Search failed");
      const errorMessage: Message = {
        id: aiMessageId,
        turnId,
        role: 'assistant',
        content: error instanceof Error ? error.message : 'Could not complete the answer. Please try again.',
        timestamp: new Date(),
        failed: true,
      };
      fullAnswerRef.current = '';
      setMessages((prev) => prev.map(message => message.id === aiMessageId ? errorMessage : message));
    } finally {
      if (searchRequest.current === controller) {
        searchRequest.current = null;
        setIsTyping(false);
        if (!controller.signal.aborted && isVoice && ttsSupported && fullAnswerRef.current) {
          speak(fullAnswerRef.current);
        }
      }
    }
  };

  useEffect(() => {
    sendMessageRef.current = handleSendMessage;
  });

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  /* ── Collapsed state ── */
  if (isCollapsed) {
    return (
      <div className="w-16 h-screen bg-[#171717] border-r border-white/10 flex flex-col items-center justify-between p-4">
        <button
          type="button"
          onClick={() => onCollapsedChange?.(false)}
          aria-label="Expand chat sidebar"
          className="p-2 hover:bg-[#2f2f2f] rounded-lg text-[#b4b4b4] hover:text-[#ececec] transition-colors"
        >
          <Menu size={20} />
        </button>
      </div>
    );
  }

  return (
    <div className="w-full h-full bg-[#212121] border-r border-white/10 flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 bg-[#171717] border-b border-white/10 shrink-0">
        <h2 className="text-sm font-semibold text-[#ececec] tracking-tight">DocuBrain Chat</h2>
        <button
          type="button"
          onClick={() => onCollapsedChange?.(true)}
          aria-label="Collapse chat sidebar"
          className="p-1.5 hover:bg-[#2f2f2f] rounded-lg text-[#8e8e8e] hover:text-[#ececec] transition-colors"
        >
          <X size={16} />
        </button>
      </div>
      {/* Messages Container */}
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-4 py-5 space-y-5 scrollbar-hide"
        style={{ scrollBehavior: 'smooth' }}
      >
        {hasMoreHistory && (
          <div className="flex justify-center">
            <button
              type="button"
              onClick={handleLoadOlder}
              disabled={isLoadingOlder}
              className="px-3.5 py-1.5 text-xs rounded-full bg-[#2f2f2f] hover:bg-[#3a3a3a] border border-white/10 text-[#b4b4b4] hover:text-[#ececec] transition-colors disabled:opacity-50"
            >
              {isLoadingOlder ? 'Loading older messages...' : 'Load older messages'}
            </button>
          </div>
        )}
        {messages.map((message) => (
          <div
            key={message.id}
            className={`flex gap-3 ${message.role === 'user' ? 'justify-end animate-slideInRight' : 'justify-start animate-slideInLeft'}`}
          >
            {/* Assistant avatar */}
            {message.role === 'assistant' && (
              <div
                aria-hidden="true"
                className="w-7 h-7 rounded-full bg-[#171717] border border-white/15 flex items-center justify-center flex-shrink-0 mt-0.5"
              >
                <div className="w-2 h-2 rounded-full bg-[#10a37f]" />
              </div>
            )}

            {/* Message content: ChatGPT-style pill for user, clean unboxed Markdown prose for assistant */}
            <div
              className={`min-w-0 break-words ${message.role === 'user'
                ? 'max-w-[85%] rounded-2xl bg-[#2f2f2f] px-4 py-2.5 text-[#ececec] whitespace-pre-wrap'
                : message.failed
                  ? 'flex-1 rounded-xl bg-red-500/10 border border-red-500/30 px-3.5 py-2.5 text-red-200 whitespace-pre-wrap'
                  : 'flex-1 text-[#ececec] pt-0.5'
                }`}
            >
              {message.content && (
                message.role === 'assistant' && !message.failed ? (
                  <AssistantMarkdown
                    content={message.content}
                    sources={message.sources}
                    documentFilename={documentFilename}
                    roomId={roomId}
                    onCitationClick={onCitationClick}
                  />
                ) : (
                  <p className="text-[14px] leading-relaxed">{message.content}</p>
                )
              )}
              {message.role === 'user' && message.turnId && !isTyping &&
                !messages.some(reply => reply.turnId === message.turnId && reply.role === 'assistant' && !reply.failed) && (
                  <button type="button"
                    onClick={() => void handleSendMessage(false, message.content, message.turnId)}
                    className="mt-2 text-xs text-[#10a37f] hover:text-[#34d399] underline underline-offset-2">
                    Retry answer
                  </button>
                )}

              {/* Generative UI: Chart */}
              {message.chart && (
                <ChatChart data={message.chart} />
              )}

              {/* Multi-Agent Debate */}
              {message.debate && (
                <DebatePanel
                  data={message.debate}
                  sources={message.sources}
                  documentFilename={documentFilename}
                  roomId={roomId}
                  onCitationClick={onCitationClick}
                />
              )}

              <p className="text-[11px] text-[#8e8e8e] mt-1.5">
                {message.timestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </p>

              <CitationCheckStatus citationCheck={message.citationVerification} />
              {message.sources && message.sources.length > 0 && (
                <SourcesSection
                  sources={message.sources}
                  content={message.content}
                  debate={message.debate}
                  warning={getCitationWarning(message)}
                  documentFilename={documentFilename}
                  roomId={roomId}
                  onCitationClick={onCitationClick}
                />
              )}
            </div>
          </div>
        ))}

        {/* Typing indicator */}
        {isTyping && (
          <div role="status" aria-label="Assistant is responding" className="flex gap-3 items-center">
            <div aria-hidden="true" className="w-7 h-7 rounded-full bg-[#171717] border border-white/15 flex items-center justify-center flex-shrink-0">
              <div className="w-2 h-2 rounded-full bg-[#10a37f]" />
            </div>
            <div className="px-3 py-2 flex gap-1.5 items-center">
              <div className="w-1.5 h-1.5 rounded-full bg-[#b4b4b4] animate-bounce" />
              <div className="w-1.5 h-1.5 rounded-full bg-[#b4b4b4] animate-bounce" style={{ animationDelay: '0.15s' }} />
              <div className="w-1.5 h-1.5 rounded-full bg-[#b4b4b4] animate-bounce" style={{ animationDelay: '0.3s' }} />
            </div>
          </div>
        )}
      </div>

      {/* ChatGPT-style pill composer */}
      <div className="px-3 pb-3 pt-2 bg-[#212121] shrink-0">
        <div className="rounded-3xl bg-[#2f2f2f] border border-white/10 px-4 py-2.5 shadow-sm focus-within:border-white/25 transition-colors">
          <textarea
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyPress}
            aria-label="Ask a question about this document"
            placeholder="Ask anything about this PDF..."
            rows={2}
            className="w-full bg-transparent text-sm text-[#ececec] placeholder-[#8e8e8e] focus:outline-none resize-none"
          />
          <div className="mt-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {micSupported && (
                <button
                  type="button"
                  onClick={() => {
                    if (isListening) {
                      stopListening();
                    } else {
                      voiceTriggeredRef.current = true;
                      startListening();
                    }
                  }}
                  aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
                  className={`p-1.5 rounded-full transition-colors ${
                    isListening
                      ? 'bg-red-500/20 text-red-400 animate-pulse'
                      : 'text-[#b4b4b4] hover:text-[#ececec] hover:bg-[#3a3a3a]'
                  }`}
                  title={isListening ? 'Stop listening' : 'Voice input'}
                >
                  {isListening ? <MicOff size={16} /> : <Mic size={16} />}
                </button>
              )}

              {ttsSupported && isSpeaking && (
                <button
                  type="button"
                  onClick={stopSpeaking}
                  aria-label="Stop speaking"
                  className="p-1.5 rounded-full text-amber-400 hover:bg-[#3a3a3a] transition-colors"
                  title="Stop speaking"
                >
                  <VolumeX size={16} />
                </button>
              )}

              {inputValue && (
                <span className="text-[11px] text-[#8e8e8e]">
                  ~{Math.ceil(inputValue.split(/\s+/).filter(Boolean).length * 1.3)} tokens
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => handleSendMessage()}
              disabled={!inputValue.trim() || isTyping}
              aria-label="Send message"
              className="w-8 h-8 rounded-full flex items-center justify-center bg-[#ececec] text-[#171717] hover:bg-white transition-colors disabled:bg-[#525252] disabled:text-[#212121] disabled:cursor-not-allowed"
            >
              <Send size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
