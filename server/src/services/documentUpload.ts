import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { maxUploadMb } from '../middleware/upload';
import { logFailure } from '../middleware/requestTrace';
import { convertFileToPdf } from './aiService';

const CONVERTIBLE_EXTENSIONS = new Set(['.docx', '.txt', '.pptx']);

export interface UploadValidationFailure {
    status: number;
    error: string;
}

function extractConversionError(convertError: unknown, ext: string): string {
    let message = `Could not extract text from this ${ext.slice(1).toUpperCase()} file.`;
    if (!axios.isAxiosError(convertError)) return message;
    try {
        const raw = convertError.response?.data;
        const text = Buffer.isBuffer(raw)
            ? raw.toString('utf8')
            : raw instanceof ArrayBuffer
                ? Buffer.from(raw).toString('utf8')
                : null;
        const parsed = text !== null ? JSON.parse(text) : raw;
        if (typeof parsed?.error === 'string' && parsed.error.trim()) message = parsed.error.trim();
    } catch {
        // Keep fallback message
    }
    return message;
}

export async function prepareUploadedPdf(
    filePath: string,
    originalName: string
): Promise<UploadValidationFailure | null> {
    const ext = path.extname(originalName).toLowerCase();
    const handle = await fs.promises.open(filePath, 'r');
    const signature = Buffer.alloc(5);
    try {
        await handle.read(signature, 0, signature.length, 0);
    } finally {
        await handle.close();
    }
    const isPdfSignature = signature.toString() === '%PDF-';

    if (CONVERTIBLE_EXTENSIONS.has(ext)) {
        if (ext === '.docx' || ext === '.pptx') {
            const isZipSignature = signature[0] === 0x50 && signature[1] === 0x4b && signature[2] === 0x03 && signature[3] === 0x04;
            if (!isZipSignature) {
                await fs.promises.unlink(filePath);
                return { status: 400, error: `Upload a valid ${ext.slice(1).toUpperCase()} file.` };
            }
        }
        try {
            const pdfBytes = await convertFileToPdf(filePath, originalName);
            if (pdfBytes.subarray(0, 5).toString() !== '%PDF-') {
                await fs.promises.unlink(filePath);
                return { status: 502, error: 'Could not convert this document to PDF. Please try again.' };
            }
            await fs.promises.writeFile(filePath, pdfBytes);
        } catch (convertError) {
            if (fs.existsSync(filePath)) await fs.promises.unlink(filePath).catch(() => { });
            if (axios.isAxiosError(convertError) && convertError.response?.status === 422) {
                return { status: 400, error: extractConversionError(convertError, ext) };
            }
            logFailure('document_conversion_failed');
            return { status: 502, error: 'Could not convert this document to PDF. Please try again.' };
        }
    } else if (!isPdfSignature) {
        await fs.promises.unlink(filePath);
        return {
            status: 400,
            error: ext === '.pdf' || !ext ? 'Upload a valid PDF file.' : 'Upload a valid PDF, DOCX, TXT, or PPTX file.'
        };
    }

    if ((await fs.promises.stat(filePath)).size > maxUploadMb * 1024 * 1024) {
        await fs.promises.unlink(filePath);
        return { status: 413, error: `Converted PDF exceeds ${maxUploadMb} MB.` };
    }

    return null;
}
