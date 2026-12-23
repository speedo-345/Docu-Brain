'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { isAxiosError } from 'axios';
import { FileText, FolderPlus, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { docsService } from '@/services/docsService';
import { getUploadErrorMessage } from '@/lib/uploadError';
import { roomsService, type Room, type RoomDocument } from '@/services/roomsService';

function messageFor(error: unknown, fallback: string) {
  return isAxiosError(error) && typeof error.response?.data?.error === 'string'
    ? error.response.data.error : fallback;
}

function RoomsContent() {
  const router = useRouter();
  const params = useSearchParams();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [roomName, setRoomName] = useState('');
  const [creating, setCreating] = useState(false);
  const [documents, setDocuments] = useState<{ roomId: string; items: RoomDocument[] } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const room = rooms.find(item => item._id === params.get('roomId')) ?? rooms[0];
  const roomId = room?._id;

  useEffect(() => {
    const request = new AbortController();
    roomsService.list(request.signal).then(setRooms).catch(error => {
      if (!request.signal.aborted) setError(messageFor(error, 'Could not load rooms.'));
    });
    return () => request.abort();
  }, []);

  useEffect(() => {
    if (!roomId) return;
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const items = await roomsService.documents(roomId!, request.signal);
        if (request.signal.aborted) return;
        setDocuments({ roomId: roomId!, items });
        if (items.some(item => item.status === 'pending' || item.status === 'processing')) {
          timer = setTimeout(load, 3000);
        }
      } catch (error) {
        if (!request.signal.aborted) {
          setError(messageFor(error, 'Could not load the room’s PDFs.'));
        }
      }
    }
    void load();
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [roomId, refresh]);

  async function createRoom(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!roomName.trim() || creating) return;
    setError('');
    setCreating(true);
    try {
      const created = await roomsService.create(roomName.trim());
      setRooms(current => [created, ...current]);
      setRoomName('');
      router.replace(`/rooms?roomId=${created._id}`);
    } catch (error) {
      setError(messageFor(error, 'Could not create the room.'));
    } finally {
      setCreating(false);
    }
  }

  async function uploadFiles(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = '';
    if (!roomId || !files.length || uploading) return;
    if (files.length > 10) {
      setError('Select up to 10 PDFs at a time.');
      return;
    }

    setError('');
    setUploading(true);
    const failures: string[] = [];
    let accepted = 0;
    try {
      for (const [index, file] of files.entries()) {
        setNotice(`Uploading ${index + 1} of ${files.length}…`);
        try {
          await docsService.uploadDocument(file, undefined, roomId);
          accepted++;
        } catch (error) {
          failures.push(`${file.name} — ${getUploadErrorMessage(error, 'Upload failed. Try again.')}`);
        }
      }
      setNotice(accepted ? `${accepted} PDF${accepted === 1 ? '' : 's'} uploaded.` : '');
      if (failures.length) setError(failures.join('\n'));
      setRefresh(value => value + 1);
    } finally {
      setUploading(false);
    }
  }

  const items = documents?.roomId === roomId ? documents?.items : undefined;
  return (
    <main className="mx-auto max-w-5xl space-y-6 p-5 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Document rooms</h1>
        <Button asChild variant="outline"><Link href="/viewer">Open library</Link></Button>
      </header>
      <div className="grid gap-5 md:grid-cols-[16rem_minmax(0,1fr)]">
        <section aria-label="Rooms" className="space-y-4 rounded-xl border bg-card p-4">
          <form className="space-y-2" onSubmit={createRoom}>
            <label className="text-sm font-medium" htmlFor="new-room">New room</label>
            <Input id="new-room" value={roomName} maxLength={80} onChange={event => setRoomName(event.target.value)} />
            <Button type="submit" size="sm" disabled={creating || uploading || !roomName.trim()}>
              <FolderPlus size={16} /> {creating ? 'Creating…' : 'Create room'}
            </Button>
          </form>
          {rooms.length > 0 && (
            <label className="block space-y-2 text-sm font-medium">
              <span>Open room</span>
              <select className="w-full rounded-md border bg-background p-2" value={roomId} disabled={uploading}
                onChange={event => {
                  setError('');
                  setNotice('');
                  router.replace(`/rooms?roomId=${event.target.value}`);
                }}>
                {rooms.map(item => <option key={item._id} value={item._id}>{item.name}</option>)}
              </select>
            </label>
          )}
        </section>
        <section aria-label="Room files" className="min-w-0 space-y-4 rounded-xl border bg-card p-5">
          {room ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="break-words text-lg font-semibold">{room.name}</h2>
                <Button asChild variant="outline">
                  <label className={uploading ? 'pointer-events-none opacity-50' : 'cursor-pointer'}>
                    <Upload size={16} /> Upload files
                    <input type="file" accept=".pdf,.docx,.txt,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,application/vnd.openxmlformats-officedocument.presentationml.presentation" className="sr-only" autoComplete="off"
                      multiple disabled={uploading} aria-label="Upload PDF, DOCX, TXT, or PPTX files" onChange={uploadFiles} />
                  </label>
                </Button>
              </div>
              {notice && <p role="status" className="text-sm">{notice}</p>}
              {items === undefined && <p className="text-sm text-muted-foreground">Loading PDFs…</p>}
              {items?.length === 0 && <p className="text-sm text-muted-foreground">Upload related PDFs to start this room.</p>}
              {items && items.length > 0 && (
                <ul className="divide-y">
                  {items.map(item => {
                    const query = new URLSearchParams({
                      docId: item._id, file: item.filename,
                      name: item.originalName || item.filename, roomId: room._id
                    });
                    return (
                      <li key={item._id} className="flex items-center justify-between gap-3 py-3">
                        <Link href={`/viewer?${query}`} className="flex min-w-0 items-center gap-2 text-sm hover:underline">
                          <FileText size={16} className="shrink-0" />
                          <span className="truncate">{item.originalName || item.filename}</span>
                        </Link>
                        <span className="text-xs capitalize text-muted-foreground">{item.status}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          ) : <p className="text-sm text-muted-foreground">Create a room to group related PDFs and cross-check their evidence.</p>}
          {error && <p role="alert" className="whitespace-pre-line text-sm text-destructive">{error}</p>}
        </section>
      </div>
    </main>
  );
}

export default function RoomsPage() {
  return <Suspense fallback={<p className="p-6">Loading rooms…</p>}><RoomsContent /></Suspense>;
}
