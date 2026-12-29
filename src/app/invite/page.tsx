'use client';

import { useState } from 'react';
import { Button, ErrorNote, Logo } from '@/components/ui';
import { api, ApiFailure, errorText } from '@/lib/client';

export default function InvitePage() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function accept() {
    setBusy(true);
    setError('');
    try {
      const { workspaceId } = await api<{ workspaceId: string }>('POST', '/invitations/accept', {
        token: window.location.hash.slice(1),
      });
      window.location.assign(`/w/${workspaceId}`);
    } catch (e) {
      if (e instanceof ApiFailure && e.code === 'SIGNED_OUT') {
        window.location.assign(`/login?next=/invite${window.location.hash}`);
        return;
      }
      setError(errorText(e));
      setBusy(false);
    }
  }
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-start justify-center gap-4 px-6">
      <Logo />
      <h1 className="text-2xl">You have been invited to a workspace</h1>
      <p className="text-muted">
        Sign in or create an account with the email address the invitation was made for, then accept it here.
      </p>
      {error && <ErrorNote>{error}</ErrorNote>}
      <Button variant="primary" busy={busy} onClick={accept}>
        Accept invitation
      </Button>
    </main>
  );
}
