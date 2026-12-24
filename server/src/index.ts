import 'dotenv/config';
import express, { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { maxUploadMb } from './middleware/upload';
import docRoutes from './routes/docRoutes';
import authRoutes from './routes/authRoutes';
import roomRoutes from './routes/roomRoutes';
import shareRoutes from './routes/shareRoutes';
import Document from './models/Document';
import { Server } from 'node:http';
import axios from 'axios';
import { logFailure, traceRequest } from './middleware/requestTrace';
import { startupDiagnostic } from './services/startupDiagnostics';

const app = express();
app.set('trust proxy', 1);
app.use(traceRequest);
app.use(express.json());
app.get('/health', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ status: 'ok' });
});
app.get('/ready', async (_req, res) => {
    const [mongo, ai] = await Promise.allSettled([
        (async () => {
            if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) throw new Error('MongoDB disconnected');
            const result = await mongoose.connection.db.admin().command({ ping: 1 }, { timeoutMS: 2000 });
            if (result.ok !== 1) throw new Error('MongoDB ping failed');
        })(),
        (async () => {
            const response = await axios.get(`${process.env.PYTHON_URI}/ready`, { timeout: 4000 });
            if (response.data?.status !== 'ready') throw new Error('AI engine unavailable');
        })()
    ]);
    const checks = {
        mongo: mongo.status === 'fulfilled' ? 'ok' : 'unavailable',
        ai: ai.status === 'fulfilled' ? 'ok' : 'unavailable'
    };
    const ready = checks.mongo === 'ok' && checks.ai === 'ok';
    res.set('Cache-Control', 'no-store').status(ready ? 200 : 503).json({
        status: ready ? 'ready' : 'unavailable',
        checks,
    });
});
app.use('/api', authRoutes);
app.use('/api/docs', docRoutes);
app.use('/api/shares', shareRoutes);
app.use('/api/rooms', roomRoutes);

app.use((error: Error, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
        next(error);
        return;
    }
    if (error instanceof multer.MulterError) {
        res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: `Invalid upload or PDF exceeds ${maxUploadMb} MB.` });
        return;
    }
    const bodyError = error as Error & { type?: string; status?: number; statusCode?: number; body?: unknown };
    if (
        bodyError.type === 'entity.parse.failed' ||
        (error instanceof SyntaxError && 'body' in bodyError && (bodyError.status === 400 || bodyError.statusCode === 400))
    ) {
        res.status(400).json({ error: 'Invalid JSON request body.' });
        return;
    }
    if (bodyError.type === 'entity.too.large') {
        res.status(413).json({ error: 'Request body is too large.' });
        return;
    }
    logFailure('request_failed');
    res.status(500).json({ error: 'Request failed' });
});

export async function start() {
    const { MONGO_URI, JWT_SECRET, PYTHON_URI, PORT = '5000' } = process.env;
    if (!MONGO_URI || !JWT_SECRET || !PYTHON_URI) {
        const missing = ['MONGO_URI', 'JWT_SECRET', 'PYTHON_URI'].filter(key => !process.env[key]);
        console.error(JSON.stringify({ level: 'error', event: 'startup_failed', stage: 'configuration', missing }));
        throw new Error('Set MONGO_URI, JWT_SECRET and PYTHON_URI.');
    }
    try {
        await mongoose.connect(MONGO_URI);
    } catch (error) {
        console.error(JSON.stringify(startupDiagnostic('mongo_connect', error)));
        throw error;
    }
    try {
        // Compose runs one Express process. Processing rows left at startup belong to that process's previous run.
        await Document.updateMany({ status: 'processing' }, { $set: { status: 'failed' } });
    } catch (error) {
        console.error(JSON.stringify(startupDiagnostic('mongo_initialize', error)));
        await mongoose.disconnect();
        throw error;
    }
    return app.listen(Number(PORT), () => console.log(`API listening on port ${PORT}`));
}

export async function stop(server: Server, graceMs = 10_000) {
    const deadline = setTimeout(() => server.closeAllConnections(), graceMs);
    deadline.unref();
    try {
        await new Promise<void>((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
        });
    } finally {
        clearTimeout(deadline);
        await mongoose.disconnect();
    }
}

if (require.main === module) {
    start().then(server => {
        let stopping = false;
        const shutdown = () => {
            if (stopping) return;
            stopping = true;
            stop(server).then(() => process.exit(0)).catch(() => {
                console.error('API shutdown failed');
                process.exit(1);
            });
        };
        process.on('SIGTERM', shutdown);
        process.on('SIGINT', shutdown);
    }).catch(() => {
        console.error('API startup failed. Check MONGO_URI, JWT_SECRET, PYTHON_URI and MongoDB connectivity.');
        process.exitCode = 1;
    });
}

export default app;
