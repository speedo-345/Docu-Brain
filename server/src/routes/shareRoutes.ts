import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { getSharedChat, getSharedPdf } from '../controllers/shareController';

const router = Router();
const shareReads = rateLimit({ windowMs: 60_000, limit: 90 });

router.get('/chat', shareReads, getSharedChat);
router.get('/file', shareReads, getSharedPdf);

export default router;
