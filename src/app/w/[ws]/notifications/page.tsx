'use client';

import Link from 'next/link';
import { Button, Empty, Loaded, PageHeader } from '@/components/ui';
import { useToast } from '@/components/ui/toast';
import { useWorkspace } from '@/components/workspace';
import { api, errorText, useApi } from '@/lib/client';
import { formatAgo } from '@/lib/format';

type Notice = {
  id: string;
  title: string;
  body: string;
  level: 'info' | 'success' | 'warning' | 'error';
  executionId: string | null;
  createdAt: string;
  unread: boolean;
};
const LEVEL = {
  info: ['Info', undefined],
  success: ['Success', 'ok'],
  warning: ['Warning', 'warn'],
  error: ['Error', 'bad'],
} as const;

export default function Notifications() {
  const { path, base } = useWorkspace();
  const toast = useToast();
  const state = useApi<{ notifications: Notice[]; unread: number }>(`${path}/notifications`, 10_000);
  return (
    <>
      <PageHeader
        title="Notifications"
        actions={
          !!state.data?.unread && (
            <Button
              onClick={() =>
                api('POST', `${path}/notifications/read`)
                  .then(state.reload)
                  .catch((e) => toast(errorText(e), true))
              }
            >
              Mark all as read
            </Button>
          )
        }
      />
      <Loaded state={state}>
        {({ notifications }) =>
          !notifications.length ? (
            <Empty title="No notifications">
              Messages from the “Notify workspace” step appear here for every member.
            </Empty>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {notifications.map((n) => (
                <li key={n.id} className="strip">
                  <span className="bay" data-bay={LEVEL[n.level][1]} />
                  <div className="px-4 py-3">
                    <p className="flex flex-wrap items-baseline gap-x-3">
                      <span className={`min-w-0 break-words ${n.unread ? 'font-semibold' : ''}`}>
                        {n.title}
                      </span>
                      <span className="text-sm text-muted">
                        {LEVEL[n.level][0]} · {formatAgo(n.createdAt)}
                        {n.unread && ' · new'}
                      </span>
                    </p>
                    {n.body && <p className="break-words whitespace-pre-wrap text-muted">{n.body}</p>}
                    {n.executionId && (
                      <Link
                        href={`${base}/executions/${n.executionId}`}
                        className="text-sm text-accent underline underline-offset-2"
                      >
                        Open run
                      </Link>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
    </>
  );
}
