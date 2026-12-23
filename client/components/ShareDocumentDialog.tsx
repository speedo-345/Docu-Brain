'use client';

import { useState } from 'react';
import { Share2 } from 'lucide-react';
import { isAxiosError } from 'axios';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import apiClient from '@/services/apiClient';

export default function ShareDocumentDialog({ docId, roomScoped = false }: { docId: string; roomScoped?: boolean }) {
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [action, setAction] = useState<'create' | 'revoke' | null>(null);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const route = `/docs/${encodeURIComponent(docId)}/share`;

  async function changeShare(nextAction: 'create' | 'revoke') {
    setAction(nextAction);
    setFeedback('');
    setError('');
    try {
      if (nextAction === 'revoke') {
        await apiClient.delete(route);
        setLink(null);
        setFeedback('Share link revoked.');
      } else {
        const { data } = await apiClient.post<{ token: string; expiresAt: string }>(route);
        setLink({ url: `${window.location.origin}/shared#${data.token}`, expiresAt: data.expiresAt });
      }
    } catch (error) {
      setError(isAxiosError(error) && error.response?.data?.error || 'Could not update sharing. Please try again.');
    } finally {
      setAction(null);
    }
  }

  async function copyLink() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setFeedback('Link copied.');
    } catch {
      setFeedback('Select the link and copy it manually.');
    }
  }

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm"><Share2 size={16} /> Share</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Share PDF and chat</DialogTitle>
          <DialogDescription>
            Anyone who can reach this site and has the link can view the PDF and its chat history, including new messages.
            {roomScoped && ' This chat may discuss related PDFs from its room.'}
            {' '}Links expire after 7 days. Creating a new link replaces the previous one.
          </DialogDescription>
        </DialogHeader>
        {link && (
          <div className="space-y-2">
            <div className="flex gap-2">
              <Input aria-label="Share link" value={link.url} readOnly onFocus={event => event.currentTarget.select()} />
              <Button type="button" onClick={copyLink} disabled={action !== null}>Copy</Button>
            </div>
            <p className="text-sm text-muted-foreground">
              Expires <time dateTime={link.expiresAt}>{new Date(link.expiresAt).toLocaleString()}</time>
            </p>
          </div>
        )}
        {feedback && <p role="status" className="text-sm">{feedback}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" disabled={action !== null} onClick={() => changeShare('revoke')}>
            {action === 'revoke' ? 'Revoking…' : 'Revoke link'}
          </Button>
          <Button disabled={action !== null} onClick={() => changeShare('create')}>
            {action === 'create' ? 'Creating…' : 'Create new link'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
