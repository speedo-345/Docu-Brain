import mongoose from 'mongoose';
import fs from 'node:fs/promises';
import path from 'node:path';
import { uploadDir } from '../middleware/upload';

type StoredPdf = { _id: string; bytes: Buffer };

export const persistentPdfStorage = () => process.env.FILE_STORAGE === 'mongo';

function collection() {
    if (!mongoose.connection.db) throw new Error('PDF storage unavailable');
    return mongoose.connection.db.collection<StoredPdf>('docubrain_pdf_files');
}

function safePath(filename: string): string {
    if (filename !== path.basename(filename)) throw new Error('Invalid PDF filename');
    return path.join(uploadDir, filename);
}

export async function storePdf(filename: string, localPath: string): Promise<void> {
    if (!persistentPdfStorage()) return;
    const bytes = await fs.readFile(localPath);
    // PDFs are bounded below MongoDB's BSON document size limit.
    await collection().insertOne({ _id: filename, bytes });
}

export async function readStoredPdf(filename: string): Promise<Buffer | null> {
    safePath(filename);
    const item = await collection().findOne({ _id: filename }, { promoteBuffers: true });
    return item ? Buffer.from(item.bytes) : null;
}

export async function ensureLocalPdf(filename: string): Promise<boolean> {
    const local = safePath(filename);
    if (persistentPdfStorage()) {
        const bytes = await readStoredPdf(filename);
        if (!bytes) return false;
        await fs.writeFile(local, bytes);
        return true;
    }
    try { await fs.access(local); return true; } catch { return false; }
}

export async function removePersistentPdf(filename: string): Promise<void> {
    if (persistentPdfStorage()) await collection().deleteOne({ _id: filename });
}

export async function removePdfCache(filename: string): Promise<void> {
    await fs.rm(safePath(filename), { force: true });
}
