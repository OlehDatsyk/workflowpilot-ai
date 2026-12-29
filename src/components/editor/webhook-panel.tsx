'use client';

import { useState } from 'react';
import { api, errorText } from '@/lib/client';
import { Button } from '../ui';
import { useToast } from '../ui/toast';
import { useWorkspace } from '../workspace';

export type WebhookInfo = { url: string; hasSecret: boolean } | null;

export function WebhookPanel({
  workflowId,
  webhook,
  onChanged,
}: {
  workflowId: string;
  webhook: WebhookInfo;
  onChanged: () => void;
}) {
  const { path } = useWorkspace();
  const toast = useToast();
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  if (!webhook) return <p className="text-sm text-muted">Save the workflow to get its address.</p>;
  const copy = (value: string) =>
    navigator.clipboard.writeText(value).then(
      () => toast('Copied.'),
      () => toast('Copying is blocked here. Select the text and copy it.', true),
    );
  async function rotate() {
    if (
      webhook?.hasSecret &&
      !window.confirm('Create a new secret? The current one stops working immediately.')
    )
      return;
    setBusy(true);
    try {
      setSecret(
        (await api<{ secret: string }>('POST', `${path}/workflows/${workflowId}/webhook-secret`)).secret,
      );
      onChanged();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div>
        <p className="font-medium">Address (POST)</p>
        <p className="rounded bg-sunken p-2 font-mono text-xs break-all">{webhook.url}</p>
        <Button small className="mt-1.5" onClick={() => copy(webhook.url)}>
          Copy address
        </Button>
      </div>
      <div>
        <p className="font-medium">Signing secret</p>
        {secret ? (
          <>
            <p className="rounded bg-warn-soft p-2 font-mono text-xs break-all">{secret}</p>
            <p className="my-1.5">Copy it now. It is not shown again.</p>
            <Button small onClick={() => copy(secret)}>
              Copy secret
            </Button>
          </>
        ) : (
          <>
            <p className="mb-1.5 text-muted">
              {webhook.hasSecret
                ? 'A secret is set.'
                : 'No secret yet. One is needed before this workflow can be turned on.'}
            </p>
            <Button small busy={busy} onClick={rotate}>
              {webhook.hasSecret ? 'Create new secret' : 'Create secret'}
            </Button>
          </>
        )}
      </div>
      <p className="text-muted">
        Sign each request with the header{' '}
        <code className="font-mono text-xs">X-WorkflowPilot-Signature: t=TIME,v1=HMAC</code>, the hex
        HMAC-SHA256 of <code className="font-mono text-xs">TIME.BODY</code>. The README has an example.
      </p>
    </div>
  );
}
