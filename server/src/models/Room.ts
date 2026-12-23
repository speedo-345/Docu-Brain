import mongoose, { Schema } from 'mongoose';

const RoomSchema = new Schema({
    userId: { type: Schema.Types.ObjectId, required: true, ref: 'User' },
    name: { type: String, required: true, trim: true, maxlength: 80 }
}, { timestamps: true });

RoomSchema.index({ userId: 1, createdAt: -1 });

const Room = mongoose.model('Room', RoomSchema);

export default Room;
