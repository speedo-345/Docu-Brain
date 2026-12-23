import { createHash, randomBytes } from 'node:crypto';
import { Request, Response } from 'express';
import { isObjectIdOrHexString } from 'mongoose';
import { AuthRequest } from '../middleware/authMiddleware';
import Document from '../models/Document';
import { sendDocumentChat, sendDocumentPdf } from './docController';

const SHARE_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

function hashToken(token: string) {
    return createHash('sha256').update(token).digest('hex');
}

function ownedDocument(req: AuthRequest) {
    const { docId } = req.params;
    return {
        _id: typeof docId === 'string' && isObjectIdOrHexString(docId) ? docId : null,
        userId: req.user._id,
        status: { $ne: 'deleting' as const }
    };
}

function sharedHeaders(res: Response) {
    res.set('Cache-Control', 'private, no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Robots-Tag', 'noindex, nofollow');
}

function unavailable(res: Response) {
    res.status(404).json({ error: 'This share link is unavailable, expired, or revoked.' });
}

async function findSharedDocument(req: Request) {
    const token = req.get('Authorization')?.match(/^Share ([a-zA-Z0-9_-]{43})$/)?.[1];
    if (!token) return null;

    return Document.findOne({
        'share.tokenHash': hashToken(token),
        'share.expiresAt': { $gt: new Date() },
        status: { $ne: 'deleting' }
    }).select('filename originalName');
}

export async function createDocumentShare(req: AuthRequest, res: Response) {
    sharedHeaders(res);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SHARE_DURATION_MS);
    const changed = await Document.updateOne(
        ownedDocument(req),
        { $set: { share: { tokenHash: hashToken(token), expiresAt } } }
    );

    if (!changed.matchedCount) {
        res.status(404).json({ error: 'Document not found' });
        return;
    }
    res.status(201).json({ token, expiresAt });
}

export async function revokeDocumentShare(req: AuthRequest, res: Response) {
    sharedHeaders(res);
    const changed = await Document.updateOne(ownedDocument(req), { $unset: { share: 1 } });
    if (!changed.matchedCount) {
        res.status(404).json({ error: 'Document not found' });
        return;
    }
    res.status(204).end();
}

export async function getSharedChat(req: Request, res: Response) {
    sharedHeaders(res);
    const doc = await findSharedDocument(req);
    if (!doc) {
        unavailable(res);
        return;
    }
    await sendDocumentChat(res, String(doc._id), req.query, {
        name: doc.originalName || doc.filename,
        filename: doc.filename,
    });
}

export async function getSharedPdf(req: Request, res: Response) {
    sharedHeaders(res);
    const doc = await findSharedDocument(req);
    if (!doc) {
        unavailable(res);
        return;
    }
    sendDocumentPdf(res, doc.filename);
}
