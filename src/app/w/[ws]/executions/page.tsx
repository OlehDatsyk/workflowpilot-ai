'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { isActive, RunList, type Run } from '@/components/runs';
import { Button, Empty, Loaded, PageHeader } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { useWorkspace } from '@/components/workspace';
import { api, errorText, useApi } from '@/lib/client';
import { STATUS_LABEL } from '@/lib/format';

type Page = { executions: Run[]; more: boolean };

export default function Runs() {
  const params = useSearchParams();
  // A new filter starts a new list, including the older pages loaded below it.
  return <RunsFor key={params.toString()} params={params} />;
}

function RunsFor({ params }: { params: URLSearchParams }) {
  const { path } = useWorkspace();
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const query = params.toString();
  const status = params.get('status') ?? '';
  const workflow = params.get('workflow') ?? '';
  const [older, setOlder] = useState<Page | null>(null);
  const [busy, setBusy] = useState(false);
  const workflows = useApi<{ workflows: { id: string; name: string }[] }>(`${path}/workflows`);
  const state = useApi<Page>(`${path}/executions${query ? `?${query}` : ''}`, (d) =>
    d?.executions.some((r) => isActive(r.status)) ? 2000 : 10_000,
  );

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`${pathname}?${next}`);
  };
  async function loadOlder(last: Run) {
    setBusy(true);
    try {
      const next = new URLSearchParams(params);
      next.set('before', last.createdAt);
      next.set('beforeId', last.id);
      const page = await api<Page>('GET', `${path}/executions?${next}`);
      setOlder((o) => ({ executions: [...(o?.executions ?? []), ...page.executions], more: page.more }));
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader title="Runs">Every time a workflow ran, with its result.</PageHeader>
      <div className="mb-4 flex flex-wrap gap-3">
        <select
          aria-label="Status"
          className="control w-auto"
          value={status}
          onChange={(e) => setFilter('status', e.target.value)}
        >
          <option value="">All results</option>
          {(['queued', 'running', 'succeeded', 'completed_with_errors', 'failed', 'cancelled'] as const).map(
            (s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ),
          )}
        </select>
        <select
          aria-label="Workflow"
          className="control w-auto max-w-full"
          value={workflow}
          onChange={(e) => setFilter('workflow', e.target.value)}
        >
          <option value="">All workflows</option>
          {workflows.data?.workflows.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </div>
      <Loaded state={state} rows={8}>
        {(data) => {
          const known = new Set(data.executions.map((r) => r.id));
          const runs = [...data.executions, ...(older?.executions.filter((r) => !known.has(r.id)) ?? [])];
          if (!runs.length)
            return query ? (
              <Empty
                title="No runs match"
                action={<Button onClick={() => router.replace(pathname)}>Clear filters</Button>}
              />
            ) : (
              <Empty title="No runs yet">
                Open a workflow and press Run, or turn it on so its trigger can start it.
              </Empty>
            );
          return (
            <>
              <RunList runs={runs} />
              {(older ?? data).more && (
                <div className="mt-4 flex justify-center">
                  <Button busy={busy} onClick={() => loadOlder(runs.at(-1)!)}>
                    Show older runs
                  </Button>
                </div>
              )}
            </>
          );
        }}
      </Loaded>
    </>
  );
}
