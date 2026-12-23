import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { upload } from '../middleware/upload';
import { uploadDocument, searchDocument, getDocumentChat, getUserDocuments, getDocumentStatus, retryDocument, getDocumentFile, deleteDocument } from '../controllers/docController';
import { createDocumentShare, revokeDocumentShare } from '../controllers/shareController';
import { AuthRequest, protect } from '../middleware/authMiddleware';
import { publicDemoBudget } from '../middleware/publicDemoBudget';

const router = Router();
const uploadLimit = rateLimit({ windowMs: 60_000, limit: 3, keyGenerator: req => (req as AuthRequest).user._id.toString() });
const chatLimit = rateLimit({ windowMs: 60_000, limit: 10, keyGenerator: req => (req as AuthRequest).user._id.toString() });

router.post('/upload', protect, uploadLimit, publicDemoBudget('upload'), upload.single('pdf'), uploadDocument);
router.post('/search', protect, chatLimit, publicDemoBudget('chat'), searchDocument);
router.post('/:docId/share', protect, createDocumentShare);
router.delete('/:docId/share', protect, revokeDocumentShare);
router.get('/:docId/file', protect, getDocumentFile);
router.get('/:docId/chat', protect, getDocumentChat);
router.get('/:docId/status', protect, getDocumentStatus);
router.post('/:docId/retry', protect, uploadLimit, publicDemoBudget('upload'), retryDocument);
router.get('/list', protect, getUserDocuments);
router.delete('/:docId', protect, deleteDocument);

export default router;
