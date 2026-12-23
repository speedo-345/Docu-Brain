import { Types } from 'mongoose';
import Document from '../models/Document';
import { logFailure } from '../middleware/requestTrace';
import { getProcessingStatus, sendFileToAI } from './aiService';
import { activeIndexing, pendingStatusWrites } from './documentLocks';
import { persistentPdfStorage, removePdfCache } from './pdfStorage';

const STATUS_WRITE_DELAYS_MS = [250, 1000, 3000];

export async function saveIndexingStatus(
    id: Types.ObjectId | string,
    status: 'ready' | 'failed',
    delaysMs: number[] = STATUS_WRITE_DELAYS_MS
): Promise<boolean> {
    const attemptWrite = async (nextStatus: 'ready' | 'failed') => {
        await Document.updateOne({ _id: id, status: 'processing' }, { $set: { status: nextStatus } });
    };

    for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
        try {
            await attemptWrite(status);
            pendingStatusWrites.delete(String(id));
            return true;
        } catch {
            if (attempt === delaysMs.length) {
                logFailure('indexing_status_write_failed');
                break;
            }
            await new Promise(resolve => setTimeout(resolve, delaysMs[attempt]));
        }
    }

    pendingStatusWrites.set(String(id), status);
    return false;
}

export async function indexDocument(
    id: Types.ObjectId | string,
    filePath: string,
    filename: string,
    userId: string,
    roomDocument = false,
    statusWriteDelaysMs: number[] = STATUS_WRITE_DELAYS_MS
) {
    const key = String(id);
    activeIndexing.add(key);
    let status: 'ready' | 'failed' | undefined = 'failed';
    try {
        try {
            const result = await sendFileToAI(filePath, filename, userId, roomDocument);
            if (result?.status === 'complete') status = 'ready';
        } catch {
            logFailure('indexing_request_failed');
            try {
                // A lost HTTP response does not mean the vector write failed.
                const stage = await getProcessingStatus(filename, userId);
                if (stage?.stage === 'complete') status = 'ready';
                else if (stage?.active === true) status = undefined;
            } catch {
                // The engine is unavailable. Keep the original PDF retryable.
            }
        }
        if (status) await saveIndexingStatus(id, status, statusWriteDelaysMs);
    } finally {
        activeIndexing.delete(key);
        if (persistentPdfStorage()) await removePdfCache(filename).catch(() => logFailure('pdf_cache_cleanup_failed'));
    }
}
