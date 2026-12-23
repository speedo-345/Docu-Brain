import type { Request, RequestHandler } from 'express';
import mongoose from 'mongoose';
import type { AuthRequest } from './authMiddleware';

type Action = 'chat' | 'upload' | 'register';
type Counter = { _id: string; count: number };
type Consume = (key: string, limit: number) => Promise<boolean>;

// Mongo's unique _id and conditional upsert keep the budget atomic across
// concurrent callers and process restarts. A duplicate key means the cap
// was reached (or an initial insert raced); conservatively reject that call.
export async function consumeDemoCounter(key: string, limit: number): Promise<boolean> {
    const db = mongoose.connection.db;
    if (!db) throw new Error('Demo quota database unavailable');
    try {
        const result = await db.collection<Counter>('public_demo_budgets').updateOne(
            { _id: key, count: { $lt: limit } },
            { $inc: { count: 1 } },
            { upsert: true }
        );
        return result.modifiedCount === 1 || result.upsertedCount === 1;
    } catch (error) {
        if ((error as { code?: number }).code === 11000) return false;
        throw error;
    }
}

const defaults: Record<Action, { daily: number; perUser: number; total?: number }> = {
    chat: { daily: 12, perUser: 4 },
    upload: { daily: 4, perUser: 2, total: 30 },
    register: { daily: 8, perUser: 0, total: 100 },
};

function limitFor(action: Action, kind: 'daily' | 'perUser' | 'total', fallback: number): number {
    const suffix = kind === 'perUser' ? 'PER_USER_DAILY' : kind.toUpperCase();
    const value = Number(process.env[`PUBLIC_DEMO_${action.toUpperCase()}_${suffix}`]);
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function publicDemoBudget(action: Action, consume: Consume = consumeDemoCounter): RequestHandler {
    return async (req: Request, res, next) => {
        if (process.env.PUBLIC_DEMO_MODE !== 'true') return next();
        const limits = defaults[action];
        const now = new Date();
        const day = now.toISOString().slice(0, 10);
        const owner = (req as AuthRequest).user?._id?.toString();
        const checks: Array<[string, number]> = [];
        if (action !== 'register') {
            if (!owner) { res.status(401).json({ error: 'Sign in to continue.' }); return; }
            checks.push([`${action}:user:${owner}:${day}`, limitFor(action, 'perUser', limits.perUser)]);
        }
        checks.push([`${action}:global:${day}`, limitFor(action, 'daily', limits.daily)]);
        if (limits.total) checks.push([`${action}:lifetime`, limitFor(action, 'total', limits.total)]);
        try {
            for (const [key, cap] of checks) {
                if (!(await consume(key, cap))) {
                    if (!key.endsWith(':lifetime')) {
                        const until = Date.parse(day + 'T00:00:00Z') + 86_400_000;
                        res.set('Retry-After', String(Math.max(1, Math.ceil((until - now.getTime()) / 1000))));
                    }
                    res.status(429).json({ error: key.endsWith(':lifetime')
                        ? 'The public demo capacity has been reached. Contact the demo owner.'
                        : 'The public demo daily limit has been reached. Try again tomorrow (UTC).' });
                    return;
                }
            }
            next();
        } catch {
            // Fail closed: never spend provider allowance when the counter cannot be checked.
            res.status(503).json({ error: 'The demo quota service is temporarily unavailable. Please try again later.' });
        }
    };
}
