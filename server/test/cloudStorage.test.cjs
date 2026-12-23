const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const mongoose = require('mongoose');
const { uploadDir } = require('../dist/middleware/upload');
const storage = require('../dist/services/pdfStorage');

test('cloud PDF persists independently of local cache and supports deletion', async () => {
    const previous = process.env.FILE_STORAGE;
    const original = mongoose.connection.db;
    const documents = new Map();
    const filename = 'cloud-storage-test.pdf';
    const local = path.join(uploadDir, filename);
    const content = Buffer.from('%PDF- test bytes');
    process.env.FILE_STORAGE = 'mongo';
    mongoose.connection.db = {
        collection: () => ({
            insertOne: async item => documents.set(item._id, item),
            findOne: async query => documents.get(query._id) || null,
            deleteOne: async query => documents.delete(query._id)
        })
    };
    try {
        await fs.writeFile(local, content);
        await storage.storePdf(filename, local);
        await storage.removePdfCache(filename);
        assert.deepEqual(await storage.readStoredPdf(filename), content);
        assert.equal(await storage.ensureLocalPdf(filename), true);
        assert.deepEqual(await fs.readFile(local), content);
        await storage.removePersistentPdf(filename);
        assert.equal(await storage.readStoredPdf(filename), null);
        await assert.rejects(storage.readStoredPdf('../private.pdf'));
    } finally {
        mongoose.connection.db = original;
        if (previous === undefined) delete process.env.FILE_STORAGE;
        else process.env.FILE_STORAGE = previous;
        await storage.removePdfCache(filename);
    }
});
