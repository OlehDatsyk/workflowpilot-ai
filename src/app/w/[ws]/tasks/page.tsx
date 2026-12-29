'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button, Empty, Loaded, PageHeader } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { useWorkspace } from '@/components/workspace';
import { api, errorText, useApi } from '@/lib/client';
import { formatAgo } from '@/lib/format';

type Task = {
  id: string;
  title: string;
  description: string;
  status: 'open' | 'in_progress' | 'done';
  executionId: string | null;
  updatedAt: string;
};
const STATUS = { open: 'Open', in_progress: 'In progress', done: 'Done' };

export default function Tasks() {
  const { path, base, can } = useWorkspace();
  const toast = useToast();
  const state = useApi<{ tasks: Task[] }>(`${path}/tasks`, 15_000);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);

  async function act(action: () => Promise<unknown>) {
    setBusy(true);
    try {
      await action();
      state.reload();
      return true;
    } catch (e) {
      toast(errorText(e), true);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader title="Tasks">Created by workflows or by hand.</PageHeader>
      {can('editor') && (
        <form
          className="mb-5 flex gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await act(() => api('POST', `${path}/tasks`, { title }))) setTitle('');
          }}
        >
          <input
            className="control sm:max-w-md"
            aria-label="New task"
            placeholder="What needs doing?"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={500}
            required
          />
          <Button type="submit" busy={busy}>
            Add task
          </Button>
        </form>
      )}
      <Loaded state={state}>
        {({ tasks }) =>
          !tasks.length ? (
            <Empty title="No tasks">
              Add one above, or use the “Create or update task” step in a workflow.
            </Empty>
          ) : (
            <ul className="panel divide-y divide-line">
              {tasks.map((task) => (
                <li key={task.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                  <div className="min-w-0 flex-1 basis-60">
                    <p
                      className={`break-words ${task.status === 'done' ? 'text-muted line-through' : 'font-medium'}`}
                    >
                      {task.title}
                    </p>
                    {task.description && (
                      <p className="text-sm break-words whitespace-pre-wrap text-muted">{task.description}</p>
                    )}
                    <p className="text-xs text-muted">
                      {formatAgo(task.updatedAt)}
                      {task.executionId && (
                        <>
                          {' · '}
                          <Link href={`${base}/executions/${task.executionId}`} className="underline">
                            from a run
                          </Link>
                        </>
                      )}
                    </p>
                  </div>
                  <select
                    aria-label={`Status of ${task.title}`}
                    className="control w-auto"
                    value={task.status}
                    disabled={!can('editor') || busy}
                    onChange={(e) =>
                      act(() => api('PATCH', `${path}/tasks/${task.id}`, { status: e.target.value }))
                    }
                  >
                    {Object.entries(STATUS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                  {can('editor') && (
                    <Button
                      small
                      variant="quiet"
                      aria-label={`Delete ${task.title}`}
                      title="Delete"
                      disabled={busy}
                      onClick={() => act(() => api('DELETE', `${path}/tasks/${task.id}`))}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </>
  );
}
