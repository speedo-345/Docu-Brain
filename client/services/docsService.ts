import { clearRejectedBrowserSession } from '@/lib/sessionAuth';
import type { ChartPayload } from '@/lib/chartData';
import type { ChatHistoryCursor, ChatMessageSource, CitationVerification } from '@/lib/chatHistory';

import apiClient from './apiClient'

export interface SearchResult {
    text: string;
    score: number;
    filename: string;
    chunk_id?: string;
}

export interface UploadResponse {
    message: string;
    filename?: string;  // the server-saved filename on disk
    originalName?: string;  // the user-friendly original filename
    docId?: string;
    status?: string;
}

export const docsService = {
    uploadDocument: async (file: File, onProgress?: (percent: number) => void, roomId?: string) => {
        const formData = new FormData();
        formData.append('pdf', file);
        const route = roomId ? `/rooms/${encodeURIComponent(roomId)}/documents` : '/docs/upload';
        const response = await apiClient.post(route, formData, {
            headers: {
                'Content-Type': 'multipart/form-data',
            },
            onUploadProgress: (progressEvent) => {
                if (onProgress) {
                    const total = progressEvent.total;
                    if (total) {
                        const percentCompleted = Math.round(
                            (progressEvent.loaded * 100) / total
                        );
                        onProgress(percentCompleted);
                    }
                }
            },
        });
        return response.data as UploadResponse;
    },

    getDocumentFile: async (docId: string, signal?: AbortSignal) => {
        const response = await apiClient.get<Blob>(`/docs/${encodeURIComponent(docId)}/file`, {
            responseType: 'blob', signal
        });
        return response.data;
    },

    searchDocument: async (
        query: string,
        docId: string,
        onChunk?: (text: string) => void,
        onSources?: (sources: ChatMessageSource[]) => void,
        onChart?: (chartData: ChartPayload) => void,
        onDebate?: (type: string, data: string) => void,
        turnId?: string,
        signal?: AbortSignal,
        onCitationVerification?: (verification: CitationVerification) => void
    ) => {
        signal?.throwIfAborted();
        const token = localStorage.getItem('token');
        const response = await fetch("/api/docs/search", {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { 'Authorization': `Bearer ${token}` } : {})
            },
            body: JSON.stringify({ query, docId, turnId }),
            signal
        });

        signal?.throwIfAborted();
        if (!response.ok) {
            if (response.status === 401) clearRejectedBrowserSession(token);
            const body = await response.json().catch(() => null);
            throw new Error(body?.error || 'Search request failed. Please try again.');
        }
        if (!response.body) throw new Error('This browser could not read the answer stream.');

        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        const cancel = () => { void reader.cancel().catch(() => {}); };
        signal?.addEventListener('abort', cancel, { once: true });
        let pending = '';
        let fullAnswer = '';
        let finalSources: ChatMessageSource[] = [];
        let complete = false;
        try {
            signal?.throwIfAborted();
            while (!complete) {
                const { value, done } = await reader.read();
                signal?.throwIfAborted();
                if (done) break;
                pending += value;
                const frames = pending.split('\n\n');
                pending = frames.pop() ?? '';
                for (const frame of frames) {
                    signal?.throwIfAborted();
                    if (!frame.startsWith('data: ')) continue;
                    const event = JSON.parse(frame.slice(6));
                    if (event.type === 'error') throw new Error(event.data);
                    if (event.type === 'done') {
                        complete = true;
                        break;
                    }
                    if (event.type === 'token') {
                        fullAnswer += event.data;
                        onChunk?.(event.data);
                    } else if (event.type === 'results') {
                        finalSources = event.data;
                        onSources?.(finalSources);
                    } else if (event.type === 'chart') {
                        onChart?.(event.data);
                    } else if (event.type === 'citation_verification') {
                        onCitationVerification?.(event.data);
                    } else if (event.type.startsWith('debate_')) {
                        onDebate?.(event.type, event.data);
                    }
                }
            }
            if (!complete) throw new Error('The answer was interrupted. Please try again.');
        } finally {
            signal?.removeEventListener('abort', cancel);
            await reader.cancel().catch(() => {});
            reader.releaseLock();
        }

        return { answer: fullAnswer, sources: finalSources };
    },

    getChatHistory: async (docId: string, before?: ChatHistoryCursor, signal?: AbortSignal, limit: number = 50) => {
        const params = new URLSearchParams();
        params.append('limit', String(limit));
        if (before) {
            params.append('before', before.timestamp);
            params.append('beforeId', before.id);
        }

        const response = await apiClient.get(`/docs/${encodeURIComponent(docId)}/chat?${params.toString()}`, { signal });
        return response.data;
    },

    getMyDocuments: async()=>{
        const response= await apiClient.get('/docs/list');
        return response.data;
    },

    getDocumentStatus: async (docId: string, signal?: AbortSignal) => {
        const response = await apiClient.get(`/docs/${docId}/status`, { signal });
        return response.data;
    },

    retryDocument: async (docId: string, signal?: AbortSignal) => {
        const response = await apiClient.post(`/docs/${docId}/retry`, undefined, { signal });
        return response.data;
    },

    deleteDocument: async(docId: string)=>{
      const response= await apiClient.delete(`/docs/${docId}`);
      return response.data;
    }
};

