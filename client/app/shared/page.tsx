'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import AssistantMarkdown from '@/components/AssistantMarkdown';
import ChatChart from '@/components/ChatChart';
import DebatePanel from '@/components/DebatePanel';
import SourcesSection from '@/components/SourcesSection';
import CitationCheckStatus from '@/components/CitationCheckStatus';
import { Button } from '@/components/ui/button';
import { CHAT_PAGE_SIZE, formatHistoryMessages, getCitationWarning, mergeChatHistory, type ChatMessageItem } from '@/lib/chatHistory';
import { loadSharedChat } from '@/lib/sharedDocument';

const DocumentViewer = dynamic(() => import('@/components/DocumentViewer'), { ssr: false });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'long' });

export default function SharedDocumentPage() {
  const [token, setToken] = useState<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  const [loaded, setLoaded] = useState<{
    token: string;
    document: { name: string; filename: string } | null;
    messages: ChatMessageItem[];
    more: boolean;
    error: string;
  } | null>(null);
  const [citation, setCitation] = useState<{ page: number } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const validToken = token !== null && /^[a-zA-Z0-9_-]{43}$/.test(token);
  const isCurrent = validToken && loaded?.token === token;
  const document = isCurrent ? loaded.document : null;
  const messages = isCurrent ? loaded.messages : [];
  const more = isCurrent ? loaded.more : false;
  const error = token !== null && !validToken
    ? 'Open the complete share link to view this document.'
    : (isCurrent ? loaded.error : '');

  useEffect(() => {
    const readToken = () => {
      setToken(window.location.hash.slice(1));
      setCitation(null);
      setLoadingOlder(false);
    };
    readToken();
    window.addEventListener('hashchange', readToken);
    return () => window.removeEventListener('hashchange', readToken);
  }, []);

  useEffect(() => {
    if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token)) return;

    const request = new AbortController();
    requestRef.current = request;
    loadSharedChat(token, request.signal).then(({ name, filename, messages: loadedMessages }) => {
      if (request.signal.aborted) return;
      setLoaded({
        token,
        document: { name, filename },
        messages: formatHistoryMessages(loadedMessages),
        more: loadedMessages.length === CHAT_PAGE_SIZE,
        error: '',
      });
    }).catch((failure: Error) => {
      if (!request.signal.aborted) {
        setLoaded({
          token,
          document: null,
          messages: [],
          more: false,
          error: failure.message,
        });
      }
    });
    return () => {
      request.abort();
      requestRef.current = null;
    };
  }, [token]);

  async function loadOlder() {
    const oldest = messages[0];
    const request = requestRef.current;
    if (!token || !oldest || loadingOlder || !request) return;
    setLoadingOlder(true);
    setLoaded(current => current && current.token === token ? { ...current, error: '' } : current);
    try {
      const result = await loadSharedChat(token, request.signal, {
        timestamp: oldest.timestamp.toISOString(),
        id: oldest.id,
      });
      if (request.signal.aborted) return;
      setLoaded(current => current && current.token === token ? {
        ...current,
        messages: mergeChatHistory(current.messages, formatHistoryMessages(result.messages)),
        more: result.messages.length === CHAT_PAGE_SIZE,
      } : current);
    } catch (failure) {
      if (!request.signal.aborted) {
        const message = failure instanceof Error ? failure.message : 'Could not load older messages.';
        setLoaded(current => current && current.token === token ? { ...current, error: message } : current);
      }
    } finally {
      if (!request.signal.aborted) setLoadingOlder(false);
    }
  }

  if (!document || !token) {
    return (
      <main className="grid min-h-dvh place-items-center p-6">
        <p role={error ? 'alert' : 'status'}>{error || 'Loading shared document…'}</p>
      </main>
    );
  }

  return (
    <main className="flex min-h-dvh flex-col lg:h-dvh lg:overflow-hidden">
      <header className="border-b px-5 py-3">
        <h1 className="truncate font-semibold">{document.name}</h1>
        <p className="text-sm text-muted-foreground">Shared PDF and chat · Read only</p>
      </header>
      <div className="grid flex-1 gap-px lg:min-h-0 lg:grid-cols-[minmax(0,3fr)_minmax(20rem,2fr)]">
        <section aria-label="PDF" className="flex h-[65dvh] min-w-0 lg:h-full lg:min-h-0">
          <DocumentViewer shareToken={token} documentName={document.filename} displayName={document.name} citation={citation} />
        </section>
        <section aria-labelledby="shared-chat-title" className="min-w-0 space-y-4 border-t p-5 lg:overflow-y-auto lg:border-l lg:border-t-0">
          <h2 id="shared-chat-title" className="font-semibold">Chat history</h2>
          {more && <Button variant="outline" size="sm" onClick={loadOlder} disabled={loadingOlder}>
            {loadingOlder ? 'Loading…' : 'Load older messages'}
          </Button>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {!messages.length && <p className="text-sm text-muted-foreground">No messages yet.</p>}
          {messages.map(message => (
            <article key={message.id} className="min-w-0 space-y-2 rounded-lg border bg-card p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-semibold">{message.role === 'user' ? 'User' : 'DocuBrain'}</span>
                <time className="text-xs text-muted-foreground" dateTime={message.timestamp.toISOString()}>
                  {dateTime.format(message.timestamp)}
                </time>
              </div>
              {message.role === 'assistant' ? (
                <AssistantMarkdown
                  content={message.content}
                  sources={message.sources}
                  documentFilename={document.filename}
                  onCitationClick={(page) => setCitation({ page })}
                  readOnlyShare
                />
              ) : (
                <p className="whitespace-pre-wrap break-words text-sm">{message.content}</p>
              )}
              {message.chart && <ChatChart data={message.chart} />}
              {message.debate && (
                <DebatePanel
                  data={message.debate}
                  sources={message.sources}
                  documentFilename={document.filename}
                  onCitationClick={(page) => setCitation({ page })}
                  readOnlyShare
                />
              )}
              <CitationCheckStatus citationCheck={message.citationVerification} />
              {message.sources && message.sources.length > 0 && (
                <SourcesSection
                  sources={message.sources}
                  content={message.content}
                  debate={message.debate}
                  warning={getCitationWarning(message)}
                  documentFilename={document.filename}
                  onCitationClick={(page) => setCitation({ page })}
                  readOnlyShare
                />
              )}
            </article>
          ))}
        </section>
      </div>
    </main>
  );
}
