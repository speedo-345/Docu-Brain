import { Types } from 'mongoose';
import Document from '../models/Document';
import Message, { CitationVerification, MessageChart, MessageDebate } from '../models/Message';
import { RoomSearchContext } from './aiService';

export const debateErrorMessages = new Map([
    ['provider_rate_limit', 'The AI provider rate limit was reached. Wait a minute and retry.'],
    ['provider_interrupted', 'The AI provider interrupted this answer. Retry the question to generate a complete response.'],
    ['debate_arguments_failed', 'The Advocate and Critic could not deliver arguments. Please try again.'],
    ['debate_advocate_failed', 'The Advocate could not deliver an argument. Please try again.'],
    ['debate_critic_failed', 'The Critic could not deliver an argument. Please try again.'],
    ['debate_judge_failed', 'The Judge could not deliver a verdict. Please try again.']
]);

export interface RoomSourceDoc {
    _id: unknown;
    filename: string;
    originalName?: string;
}

export interface StreamSource {
    textSnippet: string;
    score?: number;
    pageNumber: number;
    filename: string | null;
    citationId?: string;
    cited?: boolean;
    documentId?: string;
    documentTitle?: string;
}

export function isMessageChart(value: unknown): value is MessageChart {
    if (!value || typeof value !== 'object') return false;
    const chart = value as Partial<MessageChart>;
    return (chart.chart_type === 'bar' || chart.chart_type === 'line' || chart.chart_type === 'pie')
        && typeof chart.title === 'string' && chart.title.length > 0
        && Array.isArray(chart.labels) && chart.labels.length > 0 && chart.labels.every(label => typeof label === 'string')
        && Array.isArray(chart.datasets) && chart.datasets.length > 0 && chart.datasets.every(dataset =>
            dataset && typeof dataset.label === 'string' && dataset.label.length > 0
            && Array.isArray(dataset.data)
            && dataset.data.length === chart.labels!.length
            && dataset.data.every(Number.isFinite));
}

export function isValidCitationVerification(data: unknown): data is CitationVerification {
    if (!data || typeof data !== 'object') return false;
    const candidate = data as Partial<CitationVerification>;
    return typeof candidate.status === 'string'
        && ['supported', 'partial', 'unsupported', 'unavailable'].includes(candidate.status)
        && Array.isArray(candidate.issues)
        && candidate.issues.length <= 5
        && candidate.issues.every(issue => typeof issue === 'string' && issue.length <= 300);
}

export function normalizeStreamResults(
    rawResults: unknown[],
    activeFilename: string,
    roomSources: Map<string, RoomSourceDoc>
): StreamSource[] {
    return rawResults.flatMap(entry => {
        const result = entry as Record<string, any>;
        const related = roomSources.get(result.filename);
        if (result.filename !== activeFilename && !related) return [];
        const page = typeof result.page === 'number' || typeof result.page === 'string'
            ? Number(result.page) : NaN;
        if (!Number.isSafeInteger(page) || page < 1) return [];
        const snippet = typeof result.snippet === 'string' && result.snippet.trim()
            ? result.snippet : result.text;
        if (typeof snippet !== 'string' || !snippet.trim()) return [];
        return [{
            textSnippet: snippet.slice(0, 400),
            score: result.score,
            pageNumber: page,
            filename: result.filename || null,
            ...(typeof result.citation_id === 'string' && /^S[1-9]\d*$/.test(result.citation_id)
                ? { citationId: result.citation_id } : {}),
            ...(related ? {
                documentId: String(related._id),
                documentTitle: related.originalName || related.filename
            } : {})
        }];
    });
}

export function markCitedSources(
    sources: StreamSource[],
    answer: string,
    debate?: MessageDebate
): StreamSource[] {
    if (!sources.some(source => source.citationId)) return sources;
    const cited = new Set(Array.from(
        `${answer}\n${debate?.advocate ?? ''}\n${debate?.critic ?? ''}`.matchAll(/\[(S[1-9]\d*(?:\s*[,;]\s*S[1-9]\d*)*)\]/g),
        match => match[1].split(/\s*[,;]\s*/)
    ).flat());
    return sources.map(source => source.citationId
        ? { ...source, cited: cited.has(source.citationId) }
        : source);
}

export function buildDebatePayload(debate?: MessageDebate): Partial<{ debate: MessageDebate }> {
    return debate && debate.advocate && debate.critic && debate.verdict
        ? { debate: { advocate: debate.advocate, critic: debate.critic, verdict: debate.verdict } }
        : {};
}

export async function loadSearchContext(
    docId: Types.ObjectId | string,
    doc: { roomId?: Types.ObjectId; filename: string; originalName?: string },
    userId: Types.ObjectId | string,
    currentUserMsgId: Types.ObjectId | string
): Promise<{
    history: { role: string; content: string }[];
    roomSources: Map<string, RoomSourceDoc>;
    roomContext?: RoomSearchContext;
}> {
    const [recentMessages, roomDocuments] = await Promise.all([
        Message.find({ documentId: docId, role: { $in: ['user', 'assistant'] }, _id: { $ne: currentUserMsgId } })
            .sort({ createdAt: -1, _id: -1 }).limit(6).lean(),
        doc.roomId ? Document.find({
            roomId: doc.roomId, userId, status: 'ready', _id: { $ne: docId }
        }).select('filename originalName').lean() : []
    ]);
    const history = recentMessages.reverse().map(message => ({
        role: message.role,
        content: message.content
    }));
    const roomSources = new Map<string, RoomSourceDoc>(
        roomDocuments.map(document => [document.filename, document] as const)
    );
    const roomById = new Map(Array.from(roomSources.values(), document => [String(document._id), document] as const));
    const recentRoomReplies = roomDocuments.length ? await Message.find({
        documentId: { $in: roomDocuments.map(document => document._id) },
        role: 'assistant'
    }).select('documentId content').sort({ createdAt: -1, _id: -1 }).limit(8).lean() : [];
    const roomContext = doc.roomId ? {
        room_documents: Object.fromEntries(
            [doc, ...roomDocuments].map(document => [document.filename, document.originalName || document.filename])
        ),
        related_chats: recentRoomReplies.map(reply => ({
            filename: roomById.get(String(reply.documentId))!.filename,
            content: reply.content.slice(0, 800)
        }))
    } : undefined;

    return { history, roomSources, roomContext };
}

export function replaySavedTurn(
    saved: {
        sources?: unknown[];
        chart?: unknown;
        debate?: MessageDebate;
        content: string;
        citationVerification?: CitationVerification;
    },
    send: (event: object) => void
): void {
    send({ type: 'results', data: saved.sources ?? [] });
    if (saved.chart) send({ type: 'chart', data: saved.chart });
    if (saved.debate) {
        send({ type: 'debate_advocate', data: saved.debate.advocate });
        send({ type: 'debate_critic', data: saved.debate.critic });
        send({ type: 'debate_verdict', data: saved.debate.verdict });
    } else {
        send({ type: 'token', data: saved.content });
    }
    if (saved.citationVerification) send({ type: 'citation_verification', data: saved.citationVerification });
    send({ type: 'done' });
}
