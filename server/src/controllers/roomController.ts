import { NextFunction, Response } from 'express';
import { isObjectIdOrHexString } from 'mongoose';
import { AuthRequest } from '../middleware/authMiddleware';
import Room from '../models/Room';
import Document from '../models/Document';

export async function listRooms(req: AuthRequest, res: Response) {
    const rooms = await Room.find({ userId: req.user._id }).select('name').sort({ createdAt: -1 });
    res.json(rooms);
}

export async function createRoom(req: AuthRequest, res: Response) {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (!name || name.length > 80) {
        res.status(400).json({ error: 'Enter a room name from 1 to 80 characters.' });
        return;
    }

    const room = await Room.create({ name, userId: req.user._id });
    res.status(201).json({ _id: room._id, name: room.name });
}

export async function requireOwnedRoom(req: AuthRequest, res: Response, next: NextFunction) {
    const { roomId } = req.params;
    const room = typeof roomId === 'string' && isObjectIdOrHexString(roomId)
        ? await Room.findOne({ _id: roomId, userId: req.user._id }).select('name')
        : null;
    if (!room) {
        res.status(404).json({ error: 'Room not found' });
        return;
    }

    res.locals.roomId = room._id;
    next();
}

export async function listRoomDocuments(req: AuthRequest, res: Response) {
    const documents = await Document.find({ userId: req.user._id, roomId: res.locals.roomId })
        .select('filename originalName status roomId createdAt').sort({ createdAt: -1 });
    res.json(documents);
}
