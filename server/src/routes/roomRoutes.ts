import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { upload } from '../middleware/upload';
import { AuthRequest, protect } from '../middleware/authMiddleware';
import { publicDemoBudget } from '../middleware/publicDemoBudget';
import { uploadDocument } from '../controllers/docController';
import { listRooms, createRoom, requireOwnedRoom, listRoomDocuments } from '../controllers/roomController';

const router = Router();
const roomUploadLimit = rateLimit({
    windowMs: 60_000,
    limit: 10,
    keyGenerator: req => (req as AuthRequest).user._id.toString()
});

router.use(protect);
router.get('/', listRooms);
router.post('/', createRoom);
router.get('/:roomId/documents', requireOwnedRoom, listRoomDocuments);
router.post('/:roomId/documents', requireOwnedRoom, roomUploadLimit, publicDemoBudget('upload'), upload.single('pdf'), uploadDocument);

export default router;
