'use client';

import Link from 'next/link';
import {
  between,
  bayFor,
  formatAgo,
  formatDate,
  formatDuration,
  TRIGGER_LABEL,
  type RunStatus,
} from '@/lib/format';
import { Status } from './ui';
import { useWorkspace } from './workspace';

export type Run = {
  id: string;
  workflowId: string;
  workflowName: string;
  trigger: string;
  status: RunStatus;
  errorMessage: string | null;
  cancelRequested: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};
export const isActive = (status: RunStatus) => status === 'queued' || status === 'running';

export function RunList({ runs }: { runs: Run[] }) {
  const { base } = useWorkspace();
  return (
    <ul className="flex flex-col gap-1.5">
      {runs.map((run) => (
        <li key={run.id}>
          <Link href={`${base}/executions/${run.id}`} className="strip hover:border-line-strong">
            <span className="bay" data-bay={bayFor(run.status)} />
            <span className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 px-4 py-2.5 sm:grid-cols-[minmax(0,1fr)_11rem_5.5rem_5rem]">
              <span className="min-w-0">
                <span className="block truncate font-medium">{run.workflowName}</span>
                {run.errorMessage && (
                  <span className="block truncate text-sm text-muted">{run.errorMessage}</span>
                )}
              </span>
              <Status value={run.status} />
              <span className="text-sm text-muted">{TRIGGER_LABEL[run.trigger]}</span>
              <time
                dateTime={run.createdAt}
                title={formatDate(run.createdAt)}
                className="text-right text-sm text-muted"
              >
                {formatAgo(run.createdAt)}
                <span className="block font-mono text-xs">
                  {formatDuration(between(run.startedAt, run.finishedAt))}
                </span>
              </time>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
