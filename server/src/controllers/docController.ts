import { Request, Response } from 'express';
import axios from 'axios';
import { isObjectIdOrHexString, Types } from 'mongoose';
import fs from 'fs';
import path from 'path';
import { Readable } from 'node:stream';
import { uploadDir } from '../middleware/upload';
import { AuthRequest } from '../middleware/authMiddleware';
import { logFailure } from '../middleware/requestTrace';
import Document from '../models/Document';
import Message, { CitationVerification, MessageChart, MessageDebate } from '../models/Message';
import { readEvents } from '../services/answerEvents';
import { deleteFileFromAI, getProcessingStatus, searchAI } from '../services/aiService';
import { indexDocument } from '../services/documentIndexing';
import { activeChats, activeDeletes, activeIndexing, activeTurns, pendingStatusWrites } from '../services/documentLocks';
import { prepareUploadedPdf } from '../services/documentUpload';
import { ensureLocalPdf, persistentPdfStorage, readStoredPdf, removePdfCache, removePersistentPdf, storePdf } from '../services/pdfStorage';
import {
    buildDebatePayload,
    debateErrorMessages,
    isMessageChart,
    isValidCitationVerification,
    loadSearchContext,
    markCitedSources,
    normalizeStreamResults,
    replaySavedTurn,
    StreamSource
} from '../services/chatStream';

export { indexDocument, saveIndexingStatus } from '../services/documentIndexing';
export { isMessageChart } from '../services/chatStream';

const MAX_CHAT_PAGE_SIZE = 100;
const DEFAULT_CHAT_PAGE_SIZE = 50;

function findOwnedDocument(docId: unknown, userId: string) {
    return Document.findOne({ _id: isObjectIdOrHexString(docId) ? docId : null, userId });
}

export const uploadDocument = async (req: AuthRequest, res: Response): Promise<void> => {
    let durableFilename: string | undefined;
    try {
        if (!req.file) {
            res.status(400).json({ error: 'No file uploaded' });
            return;
        }
        if (!req.user) {
            res.status(400).json({ error: 'User not found' });
            return;
        }

        const filePath = req.file.path;
        const filename = req.file.filename;
        const originalName = req.file.originalname || filename;

        const failure = await prepareUploadedPdf(filePath, originalName);
        if (failure) {
            res.status(failure.status).json({ error: failure.error });
            return;
        }
        if (persistentPdfStorage()) {
            await storePdf(filename, filePath);
            durableFilename = filename;
        }

        // Create doc immediately with 'processing' status so the client can redirect while indexing runs.
        const newDoc = await Document.create({
            userId: req.user._id,
            ...(res.locals.roomId ? { roomId: res.locals.roomId } : {}),
            filename,
            originalName,
            fileUrl: filePath,
            status: 'processing'
        });
        durableFilename = undefined;

        res.json({
            message: 'Uploading',
            filename,
            originalName,
            docId: newDoc._id
        });

        void indexDocument(newDoc._id as Types.ObjectId, filePath, filename, req.user._id.toString(), Boolean(res.locals.roomId))
            .catch(() => logFailure('indexing_status_save_failed'));
    } catch {
        logFailure('upload_failed');
        if (durableFilename) await removePersistentPdf(durableFilename).catch(() => logFailure('pdf_storage_cleanup_failed'));
        if (req.file && req.file.path && fs.existsSync(req.file.path)) {
            try {
                fs.unlinkSync(req.file.path);
            } catch {
                logFailure('orphaned_upload_cleanup_failed');
            }
        }
        res.status(500).json({ error: 'Failed to process document' });
    }
};

export const getDocumentFile = async (req: AuthRequest, res: Response): Promise<void> => {
    const doc = await findOwnedDocument(req.params.docId, req.user._id);
    if (!doc || doc.status === 'deleting') {
        res.status(404).json({ error: 'Document not found' });
        return;
    }
    sendDocumentPdf(res, doc.filename);
};

export function sendDocumentPdf(res: Response, filename: string): void {
    if (filename !== path.basename(filename)) {
        res.status(404).json({ error: 'Document not found' });
        return;
    }
    if (persistentPdfStorage()) {
        void readStoredPdf(filename).then(bytes => {
            if (!bytes) { res.status(404).json({ error: 'PDF file not found' }); return; }
            res.set({ 'Content-Type': 'application/pdf', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
            res.send(bytes);
        }).catch(() => {
            if (!res.headersSent) res.status(503).json({ error: 'PDF storage temporarily unavailable.' });
            else res.destroy();
        });
        return;
    }
    res.sendFile(filename, {
        root: uploadDir,
        headers: { 'Content-Type': 'application/pdf', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' }
    }, error => {
        if (error && !res.headersSent) res.status(404).json({ error: 'PDF file not found' });
        else if (error) res.destroy();
    });
}

export const getDocumentStatus = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
        const { docId } = req.params;
        const doc = await findOwnedDocument(docId, req.user._id).select('status filename roomId updatedAt');
        if (!doc) {
            res.status(404).json({ error: 'Document not found' });
            return;
        }

        let currentStatus = doc.status;
        const docKey = String(doc._id ?? docId);
        let stage = null;
        if (currentStatus === 'processing' || currentStatus === 'failed') {
            try {
                stage = await getProcessingStatus(doc.filename, String(req.user._id));
            } catch {
                // An abandoned job remains retryable if the engine is unreachable.
            }
            if (!activeIndexing.has(docKey)) {
                const pending = pendingStatusWrites.get(docKey);
                const nextStatus = stage?.stage === 'complete' || pending === 'ready' ? 'ready'
                    : stage?.active === true ? 'processing' : 'failed';
                if (nextStatus !== currentStatus) {
                    // A delayed poll cannot overwrite a newer retry or deletion.
                    const changed = await Document.updateOne(
                        { _id: doc._id, status: currentStatus, updatedAt: doc.updatedAt },
                        { $set: { status: nextStatus } }
                    );
                    if (changed.modifiedCount) {
                        currentStatus = nextStatus;
                        pendingStatusWrites.delete(docKey);
                    } else {
                        const latest = await findOwnedDocument(docId, req.user._id).select('status roomId');
                        if (!latest) {
                            res.status(404).json({ error: 'Document not found' });
                            return;
                        }
                        currentStatus = latest.status;
                        stage = null;
                    }
                } else if (pending === currentStatus) {
                    pendingStatusWrites.delete(docKey);
                }
            }
        }

        if (currentStatus === 'failed' && stage?.stage !== 'failed') stage = null;
        res.json({ status: currentStatus, stage, ...(doc.roomId ? { roomId: String(doc.roomId) } : {}) });
    } catch {
        logFailure('document_status_failed');
        res.status(500).json({ error: 'Failed to check status' });
    }
};

export const retryDocument = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
        const { docId } = req.params;
        const doc = await findOwnedDocument(docId, req.user._id);
        if (!doc) {
            res.status(404).json({ error: 'Document not found' });
            return;
        }
        if (doc.status !== 'failed' || activeIndexing.has(String(doc._id))) {
            res.status(400).json({ error: 'Only failed documents can be retried' });
            return;
        }

        // If the old request survived an API restart or timeout, resume observing it.
        try {
            const stage = await getProcessingStatus(doc.filename, String(req.user._id));
            if (stage?.stage === 'complete' || stage?.active === true) {
                const restored = await Document.updateOne(
                    { _id: doc._id, userId: req.user._id, status: 'failed', updatedAt: doc.updatedAt },
                    { $set: { status: stage.stage === 'complete' ? 'ready' : 'processing' } }
                );
                if (!restored.modifiedCount) {
                    res.status(409).json({ error: 'Document status has changed' });
                    return;
                }
                res.json({ message: 'Indexing status recovered' });
                return;
            }
        } catch {
            // An unavailable engine can be retried using the original PDF.
        }

        const filePath = path.join(uploadDir, path.basename(doc.filename));
        if (!await ensureLocalPdf(doc.filename)) {
            res.status(400).json({ error: 'Original file no longer exists on server. Please re-upload.' });
            return;
        }

        const claimed = await Document.updateOne({ _id: docId, userId: req.user._id, status: 'failed', updatedAt: doc.updatedAt }, { status: 'processing' });
        if (!claimed.modifiedCount) {
            res.status(409).json({ error: 'Document status has changed' });
            return;
        }
        res.json({ message: 'Retry started' });

        void indexDocument(doc._id as Types.ObjectId, filePath, doc.filename, req.user._id.toString(), Boolean(doc.roomId))
            .catch(() => logFailure('indexing_status_save_failed'));
    } catch {
        logFailure('indexing_retry_failed');
        res.status(500).json({ error: 'Failed to initiate retry' });
    }
};

export const searchDocument = async (req: AuthRequest, res: Response): Promise<void> => {
    let chatKey: string | undefined;
    let activeTurnKey: string | undefined;
    let deletionWasActive = false;
    let searchStream: Readable | undefined;
    const controller = new AbortController();
    const cancel = () => {
        controller.abort();
        searchStream?.destroy();
    };
    res.once('close', cancel);
    const startStream = () => {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.flushHeaders();
    };
    const send = (event: object) => {
        if (!res.destroyed) res.write(`data: ${JSON.stringify(event)}\n\n`);
    };

    try {
        const { query, docId, turnId } = req.body ?? {};
        if (turnId !== undefined && (typeof turnId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(turnId))) {
            res.status(400).json({ error: 'Invalid chat turn ID.' });
            return;
        }
        const turn = turnId ? { turnId } : {};

        if (typeof query !== 'string' || !query.trim() || query.length > 4000) {
            res.status(400).json({ error: 'Enter a question of up to 4,000 characters.' });
            return;
        }
        if (!docId) {
            res.status(400).json({ error: 'Document ID is required' });
            return;
        }

        if (isObjectIdOrHexString(docId)) {
            const key = String(docId).toLowerCase();
            deletionWasActive = activeDeletes.has(key);
            chatKey = key;
            activeChats.set(key, (activeChats.get(key) ?? 0) + 1);
        }

        const doc = await findOwnedDocument(docId, req.user._id);
        if (!doc) {
            res.status(404).json({ error: 'Document not found' });
            return;
        }
        if (doc.status !== 'ready' || deletionWasActive) {
            res.status(409).json({ error: doc.status === 'deleting' || deletionWasActive ? 'Document deletion is in progress.' : 'Wait for the PDF to finish indexing before asking a question.' });
            return;
        }

        if (controller.signal.aborted) return;
        let userMsg;
        if (turnId) {
            const key = `${chatKey}:${turnId}`;
            if (activeTurns.has(key)) {
                res.status(409).json({ error: 'This question is already being answered.' });
                return;
            }
            activeTurns.add(key);
            activeTurnKey = key;
            userMsg = await Message.findOne({ documentId: docId, turnId, role: 'user' }).sort({ createdAt: 1, _id: 1 }).lean();
            if (userMsg && userMsg.content !== query) {
                res.status(409).json({ error: 'This chat turn belongs to a different question.' });
                return;
            }
            const saved = await Message.findOne({ documentId: docId, turnId, role: 'assistant' }).sort({ createdAt: 1, _id: 1 }).lean();
            if (controller.signal.aborted) return;
            if (saved) {
                if (!userMsg) {
                    res.status(409).json({ error: 'This chat turn is incomplete. Please start a new question.' });
                    return;
                }
                startStream();
                replaySavedTurn(saved, send);
                res.end();
                return;
            }
        }
        userMsg ??= await Message.create({ documentId: docId, role: 'user', content: query, ...turn });
        if (controller.signal.aborted) return;

        const userId = req.user._id;
        const { history, roomSources, roomContext } = await loadSearchContext(docId, doc, userId, userMsg._id);
        if (controller.signal.aborted) return;
        searchStream = await searchAI(query, doc.filename, userId.toString(), history, roomContext, controller.signal);
        if (controller.signal.aborted) return;
        startStream();

        let answer = '';
        let sources: StreamSource[] = [];
        let chart: MessageChart | undefined;
        let citationVerification: CitationVerification | undefined;
        let debate: MessageDebate | undefined;
        let complete = false;
        try {
            for await (const event of readEvents(searchStream.setEncoding('utf8'))) {
                if (controller.signal.aborted) return;
                if (event.type === 'error') {
                    const message = debateErrorMessages.get(event.code) ?? 'Could not complete the answer. Please try again.';
                    send({ type: 'error', data: message });
                    return;
                }
                if (event.type === 'done') {
                    complete = true;
                    break;
                }
                if ((event.type === 'token' || event.type === 'debate_verdict') && typeof event.data === 'string') {
                    answer += event.data;
                }
                if (event.type === 'debate_advocate' && typeof event.data === 'string') {
                    if (!debate) debate = { advocate: '', critic: '', verdict: '' };
                    debate.advocate = event.data;
                }
                if (event.type === 'debate_critic' && typeof event.data === 'string') {
                    if (!debate) debate = { advocate: '', critic: '', verdict: '' };
                    debate.critic = event.data;
                }
                if (event.type === 'debate_verdict' && typeof event.data === 'string') {
                    if (!debate) debate = { advocate: '', critic: '', verdict: '' };
                    debate.verdict += event.data;
                }
                if (event.type === 'chart') {
                    if (!isMessageChart(event.data)) continue;
                    chart = event.data;
                }
                if (event.type === 'citation_verification') {
                    if (!isValidCitationVerification(event.data)) continue;
                    citationVerification = { status: event.data.status, issues: event.data.issues };
                    // Send only after saving the completed turn.
                    continue;
                }
                if (event.type === 'results') {
                    sources = normalizeStreamResults(event.data, doc.filename, roomSources);
                    event.data = sources;
                }
                send(event);
            }
            if (controller.signal.aborted) return;
            if (!complete || !answer.trim()) throw new Error('AI response was incomplete');
            const debatePayload = buildDebatePayload(debate);
            sources = markCitedSources(sources, answer, debate);
            await Message.create({ documentId: docId, role: 'assistant', content: answer, sources, ...turn, ...(chart ? { chart } : {}), ...debatePayload, ...(citationVerification ? { citationVerification } : {}) });
            if (sources.some(source => source.citationId)) send({ type: 'results', data: sources });
            if (citationVerification) send({ type: 'citation_verification', data: citationVerification });
            send({ type: 'done' });
        } catch {
            if (!controller.signal.aborted) {
                logFailure('answer_stream_failed');
                send({ type: 'error', data: 'Could not complete the answer. Please try again.' });
            }
        } finally {
            if (!res.destroyed) res.end();
        }
    } catch (error) {
        if (!controller.signal.aborted && !res.destroyed) {
            if (axios.isAxiosError(error) && error.response?.status === 429) {
                error.response.data?.destroy?.();
                res.set('Retry-After', '60').status(429).json({ error: 'The AI provider rate limit was reached. Wait a minute and retry.' });
            } else {
                res.status(502).json({ error: 'Could not reach the document assistant. Please try again.' });
            }
        }
    } finally {
        res.off('close', cancel);
        searchStream?.destroy();
        if (activeTurnKey) activeTurns.delete(activeTurnKey);
        if (chatKey) {
            const remaining = (activeChats.get(chatKey) ?? 1) - 1;
            if (remaining === 0) activeChats.delete(chatKey);
            else activeChats.set(chatKey, remaining);
        }
    }
};

export async function sendDocumentChat(
    res: Response,
    docId: string,
    params: Request['query'],
    sharedDocument?: { name: string; filename: string },
): Promise<void> {
    const requestedLimit = Number.parseInt(params.limit as string, 10);
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
        ? Math.min(requestedLimit, MAX_CHAT_PAGE_SIZE)
        : DEFAULT_CHAT_PAGE_SIZE;
    const { before, beforeId } = params;
    const query: Record<string, unknown> = { documentId: docId };

    if (before !== undefined || beforeId !== undefined) {
        if (typeof before !== 'string' || Number.isNaN(Date.parse(before))) {
            res.status(400).json({ error: 'Invalid before timestamp' });
            return;
        }
        const beforeDate = new Date(before);
        if (beforeId === undefined) {
            query.createdAt = { $lt: beforeDate };
        } else {
            if (typeof beforeId !== 'string' || !isObjectIdOrHexString(beforeId)) {
                res.status(400).json({ error: 'Invalid before message ID' });
                return;
            }
            query.$or = [
                { createdAt: { $lt: beforeDate } },
                { createdAt: beforeDate, _id: { $lt: beforeId } }
            ];
        }
    }

    const request = Message.find(query).sort({ createdAt: -1, _id: -1 }).limit(limit);
    if (sharedDocument) request.select('role content chart debate sources citationVerification createdAt');
    const messages = (await request.lean()).reverse();
    if (sharedDocument) {
        const sharedMessages = messages.map(message => ({
            ...message,
            sources: message.sources?.filter(source => source.filename === sharedDocument.filename)
        }));
        res.json({ ...sharedDocument, messages: sharedMessages });
    } else {
        res.json(messages);
    }
}

export const getDocumentChat = async (req: AuthRequest, res: Response): Promise<void> => {
    try {
        const { docId } = req.params;
        const doc = await findOwnedDocument(docId, req.user._id);
        if (!doc) {
            res.status(404).json({ error: 'Document not found' });
            return;
        }
        await sendDocumentChat(res, String(docId), req.query);
    } catch {
        res.status(500).json({ error: 'Failed to fetch chats' });
    }
};

export const getUserDocuments = async (req: AuthRequest, res: Response) => {
    try {
        const docs = await Document.find({ userId: req.user._id })
            .select('filename originalName _id createdAt status roomId')
            .sort({ createdAt: -1 });
        res.json(docs);
    } catch {
        logFailure('document_list_failed');
        res.status(500).json({ error: 'Failed to fetch documents' });
    }
};

export const deleteDocument = async (req: AuthRequest, res: Response): Promise<void> => {
    let deleteKey: string | undefined;
    try {
        const { docId } = req.params;
        const userId = req.user._id;
        const doc = await findOwnedDocument(docId, userId);
        if (!doc) {
            res.status(404).json({ error: 'Document not found' });
            return;
        }

        const key = String(doc._id).toLowerCase();
        if (activeChats.has(key) || activeDeletes.has(key)) {
            res.status(409).json({ error: 'Wait for the current document operation to finish, then retry deletion.' });
            return;
        }
        deleteKey = key;
        activeDeletes.add(key);

        const claimed = await Document.findOneAndUpdate(
            { _id: doc._id, userId, status: { $ne: 'processing' } },
            { $set: { status: 'deleting' } }
        );
        if (!claimed) {
            res.status(409).json({ error: 'Wait for indexing to finish, then retry deletion.' });
            return;
        }

        const aiDeleted = await deleteFileFromAI(doc.filename, userId.toString());
        if (!aiDeleted) {
            res.status(502).json({ error: 'Could not remove this document from search. Please retry deletion.' });
            return;
        }

        await removePersistentPdf(doc.filename);
        await removePdfCache(doc.filename);
        await Message.deleteMany({ documentId: doc._id });
        await Document.deleteOne({ _id: doc._id, userId, status: 'deleting' });
        res.json({ message: 'Document deleted successfully' });
    } catch {
        logFailure('document_delete_failed');
        res.status(500).json({ error: 'Deletion could not finish. Please retry deletion.' });
    } finally {
        if (deleteKey) activeDeletes.delete(deleteKey);
    }
};
