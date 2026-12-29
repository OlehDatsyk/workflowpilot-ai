'use client';

import { TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { RunChart, type Day } from '@/components/run-chart';
import { RunList, type Run } from '@/components/runs';
import { Empty, LinkButton, Loaded, PageHeader } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';
import { useApi } from '@/lib/client';

type Stats = {
  totals: {
    workflows: number;
    active: number;
    succeeded: number;
    withErrors: number;
    failed: number;
    inProgress: number;
  };
  daily: Day[];
  recent: Run[];
  workerOnline: boolean;
};

export default function Overview() {
  const { path, base, name, can } = useWorkspace();
  const state = useApi<Stats>(`${path}/stats?days=7`, 10_000);
  return (
    <>
      <PageHeader
        title={name}
        actions={
          can('editor') && (
            <LinkButton href={`${base}/workflows?new=1`} variant="primary">
              New workflow
            </LinkButton>
          )
        }
      />
      <Loaded state={state}>
        {({ totals, daily, recent, workerOnline }) =>
          totals.workflows === 0 ? (
            <Empty
              title="Build your first workflow"
              action={
                can('editor') && (
                  <LinkButton href={`${base}/workflows?new=1`} variant="primary">
                    New workflow
                  </LinkButton>
                )
              }
            >
              Start from a template that runs straight away, from an empty canvas, or by describing it to the
              assistant.
            </Empty>
          ) : (
            <div className="flex flex-col gap-8">
              {!workerOnline && <WorkerOffline />}
              <ul className="panel grid grid-cols-2 divide-line sm:grid-cols-5 sm:divide-x">
                {[
                  ['Workflows', totals.workflows, 'workflows'],
                  ['Turned on', totals.active, 'workflows'],
                  ['Succeeded', totals.succeeded, 'executions?status=succeeded'],
                  ['Finished with errors', totals.withErrors, 'executions?status=completed_with_errors'],
                  ['Failed', totals.failed, 'executions?status=failed'],
                ].map(([label, value, href], i) => (
                  <li key={label}>
                    <Link href={`${base}/${href}`} className="flex h-full flex-col px-5 py-4 hover:bg-sunken">
                      <span className="text-3xl font-semibold tabular-nums">{value}</span>
                      <span className="text-sm text-muted">
                        {label}
                        {i > 1 && <span className="block text-xs">last 7 days</span>}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              <section className="panel p-5">
                <h2 className="mb-4 text-lg">Last 7 days</h2>
                <RunChart days={daily} />
              </section>
              <section>
                <div className="mb-3 flex items-baseline justify-between">
                  <h2 className="text-lg">Recent runs</h2>
                  <Link
                    href={`${base}/executions`}
                    className="font-medium text-accent underline underline-offset-2"
                  >
                    All runs
                  </Link>
                </div>
                {recent.length ? (
                  <RunList runs={recent} />
                ) : (
                  <p className="text-muted">Nothing has run yet. Open a workflow and press Run.</p>
                )}
              </section>
            </div>
          )
        }
      </Loaded>
    </>
  );
}

function WorkerOffline() {
  return (
    <div role="alert" className="flex gap-3 rounded-md bg-warn-soft px-4 py-3">
      <TriangleAlert className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden />
      <p>
        The background worker is not running, so runs stay in the queue. They start as soon as it is back.
      </p>
    </div>
  );
}
