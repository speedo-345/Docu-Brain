import { CHAT_PAGE_SIZE, type ChatHistoryCursor, type RawHistoryMessage } from './chatHistory';

export async function loadSharedChat(token: string, signal?: AbortSignal, before?: ChatHistoryCursor) {
  const params = new URLSearchParams({ limit: String(CHAT_PAGE_SIZE) });
  if (before) {
    params.set('before', before.timestamp);
    params.set('beforeId', before.id);
  }
  const response = await fetch(`/api/shares/chat?${params}`, {
    headers: { Authorization: `Share ${token}` },
    signal,
  });
  if (!response.ok) {
    throw new Error(response.status === 404
      ? 'This share link is unavailable, expired, or revoked.'
      : 'Could not load the shared chat. Please try again.');
  }
  return response.json() as Promise<{ name: string; filename: string; messages: RawHistoryMessage[] }>;
}

export async function loadSharedPdf(token: string, signal?: AbortSignal) {
  const response = await fetch('/api/shares/file', {
    headers: { Authorization: `Share ${token}` },
    signal,
  });
  if (!response.ok) throw new Error('Could not open the shared PDF.');
  return response.blob();
}
