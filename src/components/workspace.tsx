'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useState } from 'react';
import {
  Bell,
  ChartColumn,
  History,
  House,
  ListChecks,
  LogOut,
  Menu,
  Plug,
  Settings,
  Sparkles,
  UserRound,
  Workflow,
  X,
} from 'lucide-react';
import { api, errorText, useApi } from '@/lib/client';
import { Button, Dialog, Logo, TextField } from './ui';
import { useToast } from './ui/toast';

export type Role = 'viewer' | 'editor' | 'admin' | 'owner';
type Value = {
  ws: string;
  role: Role;
  user: { id: string; name: string; email: string };
  workspaces: { id: string; name: string; role: Role }[];
};
const WorkspaceContext = createContext<Value | null>(null);
const RANK: Role[] = ['viewer', 'editor', 'admin', 'owner'];

export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error('useWorkspace needs a WorkspaceShell');
  return {
    ...value,
    name: value.workspaces.find((w) => w.id === value.ws)?.name ?? '',
    path: `/workspaces/${value.ws}`,
    base: `/w/${value.ws}`,
    can: (role: Role) => RANK.indexOf(value.role) >= RANK.indexOf(role),
  };
}

const NAV = [
  { href: '', label: 'Overview', icon: House },
  { href: '/workflows', label: 'Workflows', icon: Workflow },
  { href: '/executions', label: 'Runs', icon: History },
  { href: '/analytics', label: 'Analytics', icon: ChartColumn },
  { href: '/assistant', label: 'Assistant', icon: Sparkles },
  { href: '/integrations', label: 'Integrations', icon: Plug },
  { href: '/tasks', label: 'Tasks', icon: ListChecks },
  { href: '/notifications', label: 'Notifications', icon: Bell },
  { href: '/settings', label: 'Workspace settings', icon: Settings },
];

export async function signOut() {
  await api('POST', '/auth/logout');
  // Unsaved drafts belong to the person who made them.
  for (const key of Object.keys(localStorage)) if (key.startsWith('wfp-draft:')) localStorage.removeItem(key);
  window.location.assign('/login');
}

export function WorkspaceShell({ value, children }: { value: Value; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const base = `/w/${value.ws}`;
  const { data } = useApi<{ unread: number }>(`/workspaces/${value.ws}/notifications`, 30_000);
  const isEditor = /\/workflows\/[^/]+$/.test(pathname);

  const nav = (
    <nav aria-label="Main" className="flex flex-1 flex-col gap-0.5 overflow-y-auto p-3">
      <label className="mb-3 flex flex-col gap-1 text-sm text-muted">
        Workspace
        <select
          className="control font-medium"
          value={value.ws}
          onChange={(e) => {
            if (e.target.value === 'new') setCreating(true);
            else router.push(`/w/${e.target.value}`);
          }}
        >
          {value.workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
          <option value="new">New workspace…</option>
        </select>
      </label>
      {NAV.map(({ href, label, icon: Icon }) => {
        const active = href === '' ? pathname === base : pathname.startsWith(base + href);
        return (
          <Link
            key={href}
            href={base + href}
            onClick={() => setOpen(false)}
            aria-current={active ? 'page' : undefined}
            className={`flex min-h-10 items-center gap-3 rounded-md px-3 ${active ? 'bg-accent-soft font-semibold text-accent' : 'hover:bg-sunken'}`}
          >
            <Icon className="size-[18px]" aria-hidden />
            {label}
            {href === '/notifications' && !!data?.unread && (
              <span className="ml-auto rounded bg-accent px-1.5 text-xs font-semibold text-accent-ink">
                {data.unread}
                <span className="sr-only"> unread</span>
              </span>
            )}
          </Link>
        );
      })}
      <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-3">
        <Link href="/account" className="flex min-h-10 items-center gap-3 rounded-md px-3 hover:bg-sunken">
          <UserRound className="size-[18px]" aria-hidden />
          <span className="truncate">{value.user.name}</span>
        </Link>
        <button
          type="button"
          onClick={() => signOut().catch((e) => toast(errorText(e), true))}
          className="flex min-h-10 items-center gap-3 rounded-md px-3 text-left hover:bg-sunken"
        >
          <LogOut className="size-[18px]" aria-hidden />
          Sign out
        </button>
      </div>
    </nav>
  );

  return (
    <WorkspaceContext value={value}>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:bg-surface focus:p-3"
      >
        Skip to content
      </a>
      <div className="flex min-h-dvh flex-col lg:flex-row">
        <header className="flex items-center justify-between border-b border-line bg-surface px-4 py-2.5 lg:hidden">
          <Link href={base}>
            <Logo />
          </Link>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="-mr-2 p-2">
            {open ? <X className="size-6" /> : <Menu className="size-6" />}
            <span className="sr-only">Menu</span>
          </button>
        </header>
        {open && <div className="border-b border-line bg-surface lg:hidden">{nav}</div>}
        <aside className="sticky top-0 hidden h-dvh w-60 shrink-0 flex-col border-r border-line bg-surface lg:flex">
          <Link href={base} className="px-6 pt-5 pb-3">
            <Logo />
          </Link>
          {nav}
        </aside>
        <main
          id="main"
          className={
            isEditor
              ? 'flex min-w-0 flex-1 flex-col'
              : 'mx-auto w-full max-w-6xl min-w-0 flex-1 px-4 py-6 sm:px-8 sm:py-8'
          }
        >
          {children}
        </main>
      </div>
      {creating && <NewWorkspace onClose={() => setCreating(false)} />}
    </WorkspaceContext>
  );
}

function NewWorkspace({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title="New workspace" onClose={onClose}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          try {
            const { id } = await api<{ id: string }>('POST', '/workspaces', { name });
            window.location.assign(`/w/${id}`);
          } catch (e) {
            setError(errorText(e));
            setBusy(false);
          }
        }}
        className="flex flex-col gap-4"
      >
        <TextField
          label="Name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={error}
          hint="Workflows, runs and integrations are kept separate for each workspace."
          autoFocus
        />
        <Button type="submit" variant="primary" busy={busy} className="self-end">
          Create workspace
        </Button>
      </form>
    </Dialog>
  );
}
