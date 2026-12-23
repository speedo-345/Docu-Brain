import express from 'express';
import rateLimit from 'express-rate-limit';
import { Register, Login } from '../(auth)/authController';
import { publicDemoBudget } from '../middleware/publicDemoBudget';

const router = express.Router();

const registerLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: Number(process.env.AUTH_REGISTER_RATE_LIMIT) || 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many registration attempts. Please try again later.' }
});

const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: Number(process.env.AUTH_LOGIN_RATE_LIMIT) || 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many login attempts. Please try again later.' }
});

router.post('/register', registerLimiter, publicDemoBudget('register'), Register);
router.post('/login', loginLimiter, Login);

export default router;
