import axios from 'axios';

import FormData from 'form-data';// used to bundle up key-value pairs to send to a server
import fs from 'fs';

const INDEX_TIMEOUT_MS = Number(process.env.AI_INDEX_TIMEOUT_MS) || 300_000;
const SEARCH_TIMEOUT_MS = Number(process.env.AI_SEARCH_TIMEOUT_MS) || 60_000;

export const convertFileToPdf = async (filePath: string, originalName: string): Promise<Buffer> => {
    const PYTHON_URL = process.env.PYTHON_URI;
    const form = new FormData();
    form.append('file', fs.createReadStream(filePath), originalName);
    form.append('filename', originalName);

    const response = await axios.post(`${PYTHON_URL}/convert-to-pdf`, form, {
        headers: {
            ...form.getHeaders()
        },
        responseType: 'arraybuffer',
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
        timeout: INDEX_TIMEOUT_MS
    });
    return Buffer.from(response.data);
};

export const sendFileToAI = async (filePath: string, filename: string, userId: string, roomDocument = false) => {
    try {
        const PYTHON_URL = process.env.PYTHON_URI;
        const form = new FormData();

        form.append('file', fs.createReadStream(filePath));
        // CRITICAL: Pass the exact Multer filename so Python uses this same string
        // for all Pinecone metadata. Without this, FastAPI derives a different
        // filename from the stream path, causing a mismatch when searching later.
        form.append('filename', filename);
        form.append('user_id', userId);
        if (roomDocument) form.append('room_document', 'true');

        const response = await axios.post(`${PYTHON_URL}/file-parser`, form, {
            headers: {
                ...form.getHeaders()
            },
            maxContentLength: Infinity,//prevents axios from blocking the big files
            maxBodyLength: Infinity,
            timeout: INDEX_TIMEOUT_MS
        });
        return response.data;
    } catch (error) {
        throw error;
    }
};

export interface RoomSearchContext {
    room_documents: Record<string, string>;
    related_chats: { filename: string; content: string }[];
}

export const searchAI = async (
    queryText: string, filename: string, userId: string, history: any[] = [], room?: RoomSearchContext,
    signal?: AbortSignal
) => {
    const PYTHON_URL = process.env.PYTHON_URI;
    const response = await axios.post(`${PYTHON_URL}/search`, {
        text: queryText,
        filename: filename,
        user_id: userId,
        history: history,
        top_k: 7,
        ...room
    }, {
        timeout: SEARCH_TIMEOUT_MS,
        responseType: 'stream',
        signal
    });
    return response.data;
};

export const getProcessingStatus = async (filename: string, userId: string) => {
    const PYTHON_URL = process.env.PYTHON_URI;
    const response = await axios.get(`${PYTHON_URL}/status/${encodeURIComponent(filename)}`, {
        timeout: 5000,
        params: { user_id: userId }
    });
    return response.data;
};

export const deleteFileFromAI = async (filename: string, userId: string) => {
    try {
        const PYTHON_URL = process.env.PYTHON_URI;
        const response = await axios.post(`${PYTHON_URL}/delete`, {
            filename,
            user_id: userId
        }, { timeout: 30_000 });
        return response.data?.status === 'deleted';
    } catch {
        return false;
    }
};
