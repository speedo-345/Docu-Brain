import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Request, Response, NextFunction } from 'express';

const context = new AsyncLocalStorage<{ requestId: string }>();

export function requestId(): string | undefined {
    return context.getStore()?.requestId;
}

export function logFailure(event: string): void {
    // Never log provider error messages, authorization, request bodies, or URLs.
    console.error(JSON.stringify({ level: 'error', event, requestId: requestId() }));
}

export function traceRequest(req: Request, res: Response, next: NextFunction): void {
    // Generate IDs here instead of trusting arbitrary client-supplied values.
    const id = randomUUID();
    const start = process.hrtime.bigint();
    res.setHeader('X-Request-ID', id);

    let recorded = false;
    const record = (outcome: 'completed' | 'aborted') => {
        if (recorded) return;
        recorded = true;
        console.info(JSON.stringify({
            level: 'info', event: 'http_request', requestId: id,
            method: req.method,
            route: typeof req.route?.path === 'string' ? req.route.path : 'unmatched',
            status: res.headersSent ? res.statusCode : null,
            durationMs: Math.round(Number(process.hrtime.bigint() - start) / 1_000_000),
            outcome,
        }));
    };
    res.once('finish', () => record('completed'));
    res.once('close', () => record(res.writableFinished ? 'completed' : 'aborted'));
    context.run({ requestId: id }, next);
}
