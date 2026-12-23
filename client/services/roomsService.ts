import apiClient from './apiClient';

export interface Room {
  _id: string;
  name: string;
}
export interface RoomDocument {
  _id: string;
  filename: string;
  originalName?: string;
  status: 'pending' | 'processing' | 'ready' | 'failed' | 'deleting';
}

export const roomsService = {
  async list(signal?: AbortSignal) {
    return (await apiClient.get<Room[]>('/rooms', { signal })).data;
  },
  async create(name: string) {
    return (await apiClient.post<Room>('/rooms', { name })).data;
  },
  async documents(roomId: string, signal?: AbortSignal) {
    return (await apiClient.get<RoomDocument[]>(`/rooms/${encodeURIComponent(roomId)}/documents`, { signal })).data;
  },
};
