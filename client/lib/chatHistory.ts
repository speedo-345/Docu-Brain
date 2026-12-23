import type { ChartPayload } from './chartData.ts';
import { extractReferencedCitationIds } from './assistantMarkdown.ts';

export interface DebateMessageData {
  advocate: string;
  critic: string;
  verdict: string;
  status?: string;
}

export interface ChatMessageSource {
  textSnippet?: string;
  score?: number;
  pageNumber?: number;
  filename?: string | null;
  documentId?: string;
  documentTitle?: string;
  citationId?: string;
  cited?: boolean;
}

export interface CitationVerification {
  status: 'supported' | 'partial' | 'unsupported' | 'unavailable';
  issues: string[];
}

export interface RawHistoryMessage {
  _id: string | { toString(): string };
  role: 'user' | 'assistant';
  content: string;
  createdAt: string | number | Date;
  turnId?: string;
  sources?: ChatMessageSource[];
  chart?: ChartPayload;
  debate?: DebateMessageData;
  citationVerification?: CitationVerification;
}

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
  turnId?: string;
  sources?: ChatMessageSource[];
  chart?: ChartPayload;
  debate?: DebateMessageData;
  citationVerification?: CitationVerification;
}

export interface ChatHistoryCursor {
  timestamp: string;
  id: string;
}

export function getCitationWarning(message: ChatMessageItem): string | null {
  const sources = message.sources?.filter(source => source.citationId && typeof source.cited === 'boolean') ?? [];
  if (!sources.length) return null;
  const known = new Set(sources.map(source => source.citationId));
  const cited = Array.from(extractReferencedCitationIds([message.content, message.debate?.advocate, message.debate?.critic, message.debate?.verdict]));
  if (!cited.length) return 'The answer did not identify a supporting passage.';
  if (cited.some(id => !known.has(id))) return 'Some citation markers do not match the retrieved evidence.';
  return null;
}

export const CHAT_PAGE_SIZE = 50;

export function createWelcomeMessage(): ChatMessageItem {
  return {
    id: '1',
    role: 'assistant',
    content: "Hello! I've analyzed your document. What would you like to know?",
    timestamp: new Date(Date.now() - 60000),
  };
}

export function formatHistoryMessages(rawMessages: RawHistoryMessage[]): ChatMessageItem[] {
  return rawMessages.map((msg) => ({
    id: String(msg._id),
    role: msg.role,
    content: msg.content,
    timestamp: new Date(msg.createdAt),
    turnId: msg.turnId,
    sources: msg.sources || [],
    chart: msg.chart,
    debate: msg.debate,
    citationVerification: msg.citationVerification,
  }));
}

export function mergeChatHistory(
  currentMessages: ChatMessageItem[],
  incomingMessages: ChatMessageItem[],
): ChatMessageItem[] {
  if (incomingMessages.length === 0) {
    return currentMessages;
  }

  const realCurrent = currentMessages.filter((msg) => msg.id !== '1');
  if (realCurrent.length === 0) {
    return incomingMessages;
  }

  const seenIds = new Set(incomingMessages.map(msg => msg.id));
  const savedTurnRoles = new Set(
    incomingMessages.filter(msg => msg.turnId).map(msg => `${msg.turnId}:${msg.role}`)
  );
  const preservedCurrent = realCurrent.filter(msg =>
    !seenIds.has(msg.id) && (!msg.turnId || !savedTurnRoles.has(`${msg.turnId}:${msg.role}`))
  );

  return [...incomingMessages, ...preservedCurrent];
}

export function beginChatTurn<T extends ChatMessageItem>(messages: T[], question: T, assistant: T): T[] {
  if (!question.turnId) return [...messages, question, assistant];
  const remaining = messages.filter(message => message.turnId !== question.turnId || message.role !== 'assistant');
  const questionIndex = remaining.findIndex(message => message.turnId === question.turnId && message.role === 'user');
  if (questionIndex === -1) return [...remaining, question, assistant];
  return [
    ...remaining.slice(0, questionIndex + 1),
    assistant,
    ...remaining.slice(questionIndex + 1),
  ];
}
