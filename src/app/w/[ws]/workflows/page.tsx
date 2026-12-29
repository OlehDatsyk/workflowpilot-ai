'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { Copy, Trash2 } from 'lucide-react';
import {
  Button,
  ConfirmDialog,
  Dialog,
  Empty,
  LinkButton,
  Loaded,
  PageHeader,
  Status,
  TextField,
} from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { useWorkspace } from '@/components/workspace';
import { api, errorText, useApi } from '@/lib/client';
import { bayFor, formatAgo, formatDate, TRIGGER_LABEL, type RunStatus } from '@/lib/format';
import { blankDefinition, TEMPLATES } from '@/lib/templates';

type Row = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  trigger: string | null;
  nextRunAt: string | null;
  lastStatus: RunStatus | null;
  lastRunAt: string | null;
};

export default function Workflows() {
  const { path, base, can } = useWorkspace();
  const router = useRouter();
  const params = useSearchParams();
  const toast = useToast();
  const state = useApi<{ workflows: Row[] }>(`${path}/workflows`, 15_000);
  const [creating, setCreating] = useState(params.get('new') === '1');
  const [deleting, setDeleting] = useState<Row | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  async function act(id: string, action: () => Promise<unknown>, done?: string) {
    setBusy(id);
    try {
      await action();
      if (done) toast(done);
      state.reload();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(null);
    }
  }
  const newButton = can('editor') && (
    <Button variant="primary" onClick={() => setCreating(true)}>
      New workflow
    </Button>
  );

  return (
    <>
      <PageHeader title="Workflows" actions={newButton} />
      <Loaded state={state}>
        {({ workflows }) => {
          if (!workflows.length)
            return (
              <Empty title="No workflows yet" action={newButton}>
                A workflow starts with a trigger and then runs its steps in order.
              </Empty>
            );
          const shown = workflows.filter((w) =>
            `${w.name} ${w.description}`.toLowerCase().includes(query.toLowerCase()),
          );
          return (
            <>
              <input
                type="search"
                aria-label="Search workflows"
                placeholder="Search workflows"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="control mb-4 sm:max-w-xs"
              />
              {!shown.length && <p className="text-muted">No workflow matches “{query}”.</p>}
              <ul className="flex flex-col gap-1.5">
                {shown.map((w) => (
                  <li key={w.id} className="strip">
                    <span className="bay" data-bay={w.enabled ? 'trigger' : undefined} />
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
                      <div className="min-w-0 flex-1 basis-60">
                        <Link
                          href={`${base}/workflows/${w.id}`}
                          className="font-semibold underline-offset-2 hover:underline"
                        >
                          {w.name}
                        </Link>
                        {w.description && <p className="truncate text-sm text-muted">{w.description}</p>}
                      </div>
                      <div className="w-32 text-sm text-muted">
                        {w.trigger ? TRIGGER_LABEL[w.trigger] : 'No trigger'}
                        {w.nextRunAt && <span className="block text-xs">next {formatDate(w.nextRunAt)}</span>}
                      </div>
                      <div className="w-44 text-sm text-muted">
                        {w.lastStatus && w.lastRunAt ? (
                          <span data-bay={bayFor(w.lastStatus)}>
                            <Status value={w.lastStatus} />
                            <span className="block text-xs">{formatAgo(w.lastRunAt)}</span>
                          </span>
                        ) : (
                          'Never run'
                        )}
                      </div>
                      <label className="flex min-h-8 items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          role="switch"
                          className="size-4 accent-(--accent)"
                          checked={w.enabled}
                          disabled={!can('editor') || busy === w.id}
                          onChange={() =>
                            act(
                              w.id,
                              () => api('POST', `${path}/workflows/${w.id}/enabled`, { enabled: !w.enabled }),
                              w.enabled ? `“${w.name}” is off.` : `“${w.name}” is on.`,
                            )
                          }
                        />
                        <span className="w-6">{w.enabled ? 'On' : 'Off'}</span>
                        <span className="sr-only">{w.name}</span>
                      </label>
                      {can('editor') && (
                        <div className="flex gap-1">
                          <Button
                            small
                            variant="quiet"
                            aria-label={`Duplicate ${w.name}`}
                            title="Duplicate"
                            disabled={busy === w.id}
                            onClick={() =>
                              act(
                                w.id,
                                () => api('POST', `${path}/workflows/${w.id}/duplicate`),
                                'Copy created. It is off until you turn it on.',
                              )
                            }
                          >
                            <Copy className="size-4" />
                          </Button>
                          <Button
                            small
                            variant="quiet"
                            aria-label={`Delete ${w.name}`}
                            title="Delete"
                            onClick={() => setDeleting(w)}
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </>
          );
        }}
      </Loaded>
      {creating && (
        <NewWorkflow
          onClose={() => {
            setCreating(false);
            if (params.get('new')) router.replace(`${base}/workflows`);
          }}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete “${deleting.name}”?`}
          action="Delete workflow"
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            await act(
              deleting.id,
              () => api('DELETE', `${path}/workflows/${deleting.id}`),
              'Workflow deleted.',
            );
            setDeleting(null);
          }}
        >
          Its versions and run history are deleted too. This cannot be undone.
        </ConfirmDialog>
      )}
    </>
  );
}

function NewWorkflow({ onClose }: { onClose: () => void }) {
  const { path, base } = useWorkspace();
  const router = useRouter();
  const [name, setName] = useState('');
  const [template, setTemplate] = useState('blank');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const choices = [
    { id: 'blank', name: 'Empty canvas', description: 'Starts with a manual trigger.' },
    ...TEMPLATES,
  ];

  async function create(event: React.FormEvent) {
    event.preventDefault();
    const chosen = TEMPLATES.find((t) => t.id === template);
    setBusy(true);
    try {
      const { id } = await api<{ id: string }>('POST', `${path}/workflows`, {
        name: name.trim() || chosen?.name || 'Untitled workflow',
        description: chosen?.description ?? '',
        definition: chosen ? chosen.create() : blankDefinition(),
        source: chosen ? 'template' : 'blank',
      });
      router.push(`${base}/workflows/${id}`);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }
  return (
    <Dialog title="New workflow" onClose={onClose}>
      <form onSubmit={create} className="flex flex-col gap-4">
        <TextField
          label="Name"
          optional
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={error}
          maxLength={120}
        />
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-sm font-medium">Start from</legend>
          {choices.map((c) => (
            <label
              key={c.id}
              className={`flex gap-3 rounded-md border px-3 py-2.5 ${template === c.id ? 'border-accent bg-accent-soft' : 'border-line'}`}
            >
              <input
                type="radio"
                name="template"
                value={c.id}
                checked={template === c.id}
                onChange={() => setTemplate(c.id)}
                className="mt-1 accent-(--accent)"
              />
              <span>
                <span className="font-medium">{c.name}</span>
                {c.id !== 'blank' && <span className="text-sm text-muted"> (template)</span>}
                <span className="block text-sm text-muted">{c.description}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="flex flex-wrap justify-end gap-2">
          <LinkButton href={`${base}/assistant`}>Describe it to the assistant</LinkButton>
          <Button type="submit" variant="primary" busy={busy}>
            Create workflow
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
