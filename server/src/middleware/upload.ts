import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';

export const uploadDir = path.resolve(__dirname, '../../uploads');
export const maxUploadMb = process.env.FILE_STORAGE === 'mongo' ? 4 : 10;
fs.mkdirSync(uploadDir, { recursive: true });

export const upload = multer({
    storage: multer.diskStorage({
        destination: uploadDir,
        filename: (_req, _file, callback) => callback(null, `${randomUUID()}.pdf`)
    }),
    limits: { fileSize: maxUploadMb * 1024 * 1024, files: 1, fields: 0, parts: 2 }
});
