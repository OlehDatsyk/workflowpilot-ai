'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { isActive, type Run } from '@/components/runs';
import { Button, ErrorNote, Loaded, PageHeader, Status } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { useWorkspace } from '@/components/workspace';
import { api, errorText, useApi } from '@/lib/client';
import {
  bayFor,
  between,
  formatDate,
  formatDuration,
  formatTime,
  TRIGGER_LABEL,
  type StepStatus,
} from '@/lib/format';

type Step = {
  nodeKey: string;
  type: string;
  label: string;
  status: StepStatus;
  attempts: number;
  nextAttemptAt: string | null;
  input: unknown;
  output: unknown;
  errorMessage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};
type Detail = {
  execution: Run & { version: number; input: unknown };
  steps: Step[];
  logs: { id: number; nodeKey: string | null; level: string; message: string; createdAt: string }[];
};

export default function RunDetail() {
  const { id } = useParams<{ id: string }>();
  const { path, base, can } = useWorkspace();
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const [answer, setAnswer] = useState<{ text?: string; error?: string } | null>(null);
  const state = useApi<Detail>(`${path}/executions/${id}`, (d) =>
    !d || isActive(d.execution.status) ? 1000 : null,
  );
  const ai = useApi<{ configured: boolean }>(can('editor') ? `${path}/ai` : null);

  async function run(name: string, action: () => Promise<void>) {
    setBusy(name);
    try {
      await action();
    } catch (e) {
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  }

  return (
    <Loaded state={state}>
      {({ execution, steps, logs }) => {
        const troubled = execution.status === 'failed' || execution.status === 'completed_with_errors';
        return (
          <>
            <p className="mb-2 text-sm">
              <Link href={`${base}/executions`} className="text-accent underline underline-offset-2">
                Runs
              </Link>
            </p>
            <PageHeader
              title={execution.workflowName}
              actions={
                can('editor') && (
                  <>
                    <Button onClick={() => router.push(`${base}/workflows/${execution.workflowId}`)}>
                      Open workflow
                    </Button>
                    {isActive(execution.status) ? (
                      <Button
                        variant="danger"
                        busy={busy === 'cancel' || execution.cancelRequested}
                        onClick={() =>
                          run('cancel', async () => {
                            await api('POST', `${path}/executions/${id}/cancel`);
                            state.reload();
                          })
                        }
                      >
                        {execution.cancelRequested ? 'Cancelling…' : 'Cancel run'}
                      </Button>
                    ) : (
                      <Button
                        variant="primary"
                        busy={busy === 'rerun'}
                        title="Uses the same input with the current version of the workflow"
                        onClick={() =>
                          run('rerun', async () => {
                            const next = await api<{ id: string }>('POST', `${path}/executions/${id}/rerun`, {
                              requestId: crypto.randomUUID(),
                            });
                            router.push(`${base}/executions/${next.id}`);
                          })
                        }
                      >
                        Run again
                      </Button>
                    )}
                  </>
                )
              }
            >
              <span className="flex flex-wrap items-center gap-x-5 gap-y-1">
                <Status value={execution.status} />
                <span>{TRIGGER_LABEL[execution.trigger]} start</span>
                <span>{formatDate(execution.createdAt)}</span>
                <span>Version {execution.version}</span>
                {execution.finishedAt && (
                  <span>{formatDuration(between(execution.startedAt, execution.finishedAt))}</span>
                )}
              </span>
              <span className="mt-1 block font-mono text-xs">{execution.id}</span>
            </PageHeader>

            {execution.errorMessage && <ErrorNote>{execution.errorMessage}</ErrorNote>}
            {troubled && can('editor') && ai.data && (
              <div className="mt-4">
                {ai.data.configured ? (
                  <Button
                    busy={busy === 'ai'}
                    onClick={async () => {
                      setBusy('ai');
                      try {
                        setAnswer({
                          text: (await api<{ text: string }>('POST', `${path}/ai/execution/${id}`)).text,
                        });
                      } catch (e) {
                        setAnswer({ error: errorText(e) });
                      } finally {
                        setBusy('');
                      }
                    }}
                  >
                    Explain with AI
                  </Button>
                ) : (
                  <p className="text-sm text-muted">
                    Add an AI provider under Integrations to get an explanation of errors here.
                  </p>
                )}
              </div>
            )}
            {answer?.error && (
              <div className="mt-3">
                <ErrorNote>{answer.error}</ErrorNote>
              </div>
            )}
            {answer?.text && (
              <section className="panel mt-3 p-5">
                <h2 className="mb-2">AI explanation</h2>
                <p className="max-w-prose break-words whitespace-pre-wrap">{answer.text}</p>
                <p className="mt-3 text-sm text-muted">
                  Written by AI and possibly wrong. Check it against the step details below.
                </p>
              </section>
            )}

            <h2 className="mt-8 mb-3 text-lg">Steps</h2>
            {!steps.length && (
              <p className="text-muted">
                {execution.status === 'queued'
                  ? 'Waiting for the worker to pick this run up.'
                  : 'No step was started.'}
              </p>
            )}
            <ol className="flex flex-col gap-1.5">
              {steps.map((step) => (
                <li key={step.nodeKey} className="strip">
                  <span className="bay" data-bay={bayFor(step.status)} />
                  <details open={step.status === 'failed' || undefined} className="group min-w-0">
                    <summary className="flex list-none flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 hover:bg-sunken">
                      <ChevronRight
                        className="size-4 text-muted transition-transform group-open:rotate-90"
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 basis-40">
                        <span className="font-medium">{step.label}</span>{' '}
                        <span className="font-mono text-xs text-muted">{step.nodeKey}</span>
                      </span>
                      {step.attempts > 1 && (
                        <span className="text-sm text-muted">{step.attempts} attempts</span>
                      )}
                      <Status value={step.status} />
                      <span className="w-20 text-right font-mono text-xs text-muted">
                        {formatDuration(between(step.startedAt, step.finishedAt))}
                      </span>
                    </summary>
                    <div className="flex flex-col gap-4 border-t border-line px-4 py-4">
                      {step.errorMessage && <p className="break-words text-bad">{step.errorMessage}</p>}
                      {step.nextAttemptAt && (
                        <p className="text-sm text-muted">
                          Next attempt at {formatTime(step.nextAttemptAt)}.
                        </p>
                      )}
                      <Data title="Settings used" value={step.input} />
                      <Data title="Output" value={step.output} />
                      <Log rows={logs.filter((l) => l.nodeKey === step.nodeKey)} />
                    </div>
                  </details>
                </li>
              ))}
            </ol>
            {logs.some((l) => !l.nodeKey) && (
              <section className="mt-8">
                <h2 className="mb-3 text-lg">Run log</h2>
                <Log rows={logs.filter((l) => !l.nodeKey)} />
              </section>
            )}
          </>
        );
      }}
    </Loaded>
  );
}

function Data({ title, value }: { title: string; value: unknown }) {
  if (value === null || value === undefined) return null;
  return (
    <div>
      <h3 className="mb-1 text-sm">{title}</h3>
      <pre
        tabIndex={0}
        className="max-h-80 overflow-auto rounded bg-sunken p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
      >
        {typeof value === 'string' ? value : JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

function Log({ rows }: { rows: Detail['logs'] }) {
  if (!rows.length) return null;
  return (
    <ul className="flex flex-col gap-1 font-mono text-xs">
      {rows.map((row) => (
        <li key={row.id} className="flex gap-3">
          <time className="shrink-0 text-muted">{formatTime(row.createdAt)}</time>
          <span
            className={`min-w-0 break-words ${row.level === 'error' ? 'text-bad' : row.level === 'warning' ? 'text-warn' : ''}`}
          >
            {row.message}
          </span>
        </li>
      ))}
    </ul>
  );
}
