'use client';

import Link from 'next/link';
import { useState } from 'react';
import { RunChart, type Day } from '@/components/run-chart';
import { Empty, Loaded, PageHeader } from '@/components/ui';
import { useWorkspace } from '@/components/workspace';
import { useApi } from '@/lib/client';
import { formatDuration } from '@/lib/format';

type Row = {
  id: string;
  name: string;
  runs: number;
  succeeded: number;
  withErrors: number;
  failed: number;
  averageMs: number | null;
  p95Ms: number | null;
};

export default function Analytics() {
  const { path, base } = useWorkspace();
  const [days, setDays] = useState(30);
  const state = useApi<{ daily: Day[]; perWorkflow: Row[] }>(`${path}/stats?days=${days}`);
  return (
    <>
      <PageHeader
        title="Analytics"
        actions={
          <select
            aria-label="Period"
            className="control w-auto"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            {[7, 30, 90].map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
          </select>
        }
      />
      <Loaded state={state}>
        {({ daily, perWorkflow }) =>
          !perWorkflow.length ? (
            <Empty title="No finished runs in this period">
              Statistics appear here once a workflow has run.
            </Empty>
          ) : (
            <div className="flex flex-col gap-8">
              <section className="panel p-5">
                <RunChart days={daily} />
              </section>
              <section>
                <h2 className="mb-3 text-lg">By workflow</h2>
                <div className="panel overflow-x-auto">
                  <table className="w-full min-w-2xl text-left tabular-nums">
                    <thead>
                      <tr className="border-b border-line text-sm text-muted">
                        {[
                          'Workflow',
                          'Runs',
                          'Succeeded',
                          'With errors',
                          'Failed',
                          'Average time',
                          '95% finish within',
                        ].map((h, i) => (
                          <th
                            key={h}
                            scope="col"
                            className={`px-4 py-2.5 font-medium ${i ? 'text-right' : ''}`}
                          >
                            {h}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {perWorkflow.map((w) => (
                        <tr key={w.id} className="border-b border-line last:border-0">
                          <th scope="row" className="px-4 py-2.5 font-medium">
                            <Link
                              href={`${base}/workflows/${w.id}`}
                              className="underline-offset-2 hover:underline"
                            >
                              {w.name}
                            </Link>
                          </th>
                          <td className="px-4 text-right">{w.runs}</td>
                          <td className="px-4 text-right">
                            {w.succeeded}{' '}
                            <span className="text-muted">({Math.round((w.succeeded / w.runs) * 100)}%)</span>
                          </td>
                          <td className="px-4 text-right">{w.withErrors}</td>
                          <td className="px-4 text-right">{w.failed}</td>
                          <td className="px-4 text-right">{formatDuration(w.averageMs)}</td>
                          <td className="px-4 text-right">{formatDuration(w.p95Ms)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-sm text-muted">Times include the waiting time between retries.</p>
              </section>
            </div>
          )
        }
      </Loaded>
    </>
  );
}
