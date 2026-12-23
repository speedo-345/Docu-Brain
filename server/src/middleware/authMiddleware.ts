import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { isObjectIdOrHexString } from 'mongoose';
import User from '../models/User';
import { logFailure } from './requestTrace';

export interface AuthRequest extends Request {
    user?: any;
}

export const protect = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const token = req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) {
        res.status(401).json({ error: 'Sign in to continue.' });
        return;
    }

    let decoded: string | jwt.JwtPayload;
    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET as string);
    } catch {
        res.status(401).json({ error: 'Sign in to continue.' });
        return;
    }
    if (typeof decoded !== 'object' || typeof decoded.id !== 'string' || !isObjectIdOrHexString(decoded.id)) {
        res.status(401).json({ error: 'Sign in to continue.' });
        return;
    }

    let user;
    try {
        user = await User.findById(decoded.id).select('-password');
    } catch {
        logFailure('authentication_lookup_failed');
        res.status(503).json({ error: 'Unable to verify your session right now. Please try again.' });
        return;
    }
    if (!user) {
        res.status(401).json({ error: 'Sign in to continue.' });
        return;
    }
    req.user = user;
    next();
};
