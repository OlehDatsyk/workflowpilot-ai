'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api, ApiFailure, errorText, useApi } from '@/lib/client';
import { formatAgo } from '@/lib/format';
import { Button, ErrorNote, Loaded, Logo, PageHeader, TextField } from './ui';
import { useToast } from './ui/toast';
import { signOut } from './workspace';

type Failure = { message: string; fields: Record<string, string> } | null;
const failureOf = (e: unknown): Failure => ({
  message: errorText(e),
  fields: e instanceof ApiFailure ? e.fields : {},
});

export function AccountSettings({
  user,
  workspaces,
}: {
  user: { name: string; email: string };
  workspaces: { id: string; name: string }[];
}) {
  const toast = useToast();
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-10 px-5 py-8">
      <div className="flex items-center justify-between">
        <Link href="/w">
          <Logo />
        </Link>
        <Button small onClick={() => signOut().catch((e) => toast(errorText(e), true))}>
          Sign out
        </Button>
      </div>
      <div className="-mb-6">
        <PageHeader title="Account">{user.email}</PageHeader>
      </div>
      <NameForm name={user.name} />
      <PasswordForm />
      <Sessions />
      <Workspaces workspaces={workspaces} />
      <DeleteAccount />
    </main>
  );
}

function NameForm({ name }: { name: string }) {
  const toast = useToast();
  const [value, setValue] = useState(name);
  const [failure, setFailure] = useState<Failure>(null);
  return (
    <form
      className="flex max-w-md flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        try {
          await api('PATCH', '/me', { name: value });
          setFailure(null);
          toast('Name saved.');
        } catch (e) {
          setFailure(failureOf(e));
        }
      }}
    >
      <TextField
        label="Name"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        error={failure?.message}
        autoComplete="name"
      />
      <Button type="submit" className="self-start">
        Save name
      </Button>
    </form>
  );
}

function PasswordForm() {
  const toast = useToast();
  const [failure, setFailure] = useState<Failure>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="flex max-w-md flex-col gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        setBusy(true);
        try {
          await api('POST', '/me/password', Object.fromEntries(new FormData(form)));
          setFailure(null);
          form.reset();
          toast('Password changed. Other devices were signed out.');
        } catch (e) {
          setFailure(failureOf(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2 className="text-lg">Change password</h2>
      {failure && !Object.keys(failure.fields).length && <ErrorNote>{failure.message}</ErrorNote>}
      <TextField
        label="Current password"
        name="currentPassword"
        type="password"
        autoComplete="current-password"
        error={failure?.fields.currentPassword}
      />
      <TextField
        label="New password"
        name="newPassword"
        type="password"
        autoComplete="new-password"
        hint="At least 12 characters."
        error={failure?.fields.newPassword}
      />
      <Button type="submit" busy={busy} className="self-start">
        Change password
      </Button>
    </form>
  );
}

function describeDevice(agent: string | null): string {
  const find = (names: [RegExp, string][]) => names.find(([pattern]) => pattern.test(agent ?? ''))?.[1];
  // Order matters: Edge and Opera also call themselves Chrome, and Chrome calls itself Safari.
  const browser = find([
    [/Edg/, 'Edge'],
    [/OPR/, 'Opera'],
    [/Firefox/, 'Firefox'],
    [/Chrome|CriOS/, 'Chrome'],
    [/Safari/, 'Safari'],
  ]);
  const system = find([
    [/Windows/, 'Windows'],
    [/Android/, 'Android'],
    [/iPhone|iPad/, 'iOS'],
    [/Mac OS/, 'macOS'],
    [/Linux/, 'Linux'],
  ]);
  return [browser ?? 'Unknown browser', system && `on ${system}`].filter(Boolean).join(' ');
}

function Sessions() {
  const toast = useToast();
  const state = useApi<{
    sessions: { id: string; userAgent: string | null; lastSeenAt: string; current: boolean }[];
  }>('/me/sessions');
  return (
    <section>
      <h2 className="mb-3 text-lg">Signed-in devices</h2>
      <Loaded state={state} rows={2}>
        {({ sessions }) => (
          <ul className="panel divide-y divide-line">
            {sessions.map((s) => (
              <li key={s.id} className="flex items-center gap-4 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate">{describeDevice(s.userAgent)}</p>
                  <p className="text-sm text-muted">
                    {s.current ? 'This device' : `Last used ${formatAgo(s.lastSeenAt)}`}
                  </p>
                </div>
                {!s.current && (
                  <Button
                    small
                    onClick={() =>
                      api('DELETE', `/me/sessions/${s.id}`)
                        .then(state.reload)
                        .catch((e) => toast(errorText(e), true))
                    }
                  >
                    Sign out
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </section>
  );
}

function Workspaces({ workspaces }: { workspaces: { id: string; name: string }[] }) {
  const [name, setName] = useState('');
  const [failure, setFailure] = useState<Failure>(null);
  return (
    <section>
      <h2 className="mb-3 text-lg">Workspaces</h2>
      <ul className="mb-4 flex flex-col gap-1">
        {workspaces.map((w) => (
          <li key={w.id}>
            <Link href={`/w/${w.id}`} className="text-accent underline underline-offset-2">
              {w.name}
            </Link>
          </li>
        ))}
      </ul>
      <form
        className="flex max-w-md flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          try {
            const { id } = await api<{ id: string }>('POST', '/workspaces', { name });
            window.location.assign(`/w/${id}`);
          } catch (e) {
            setFailure(failureOf(e));
          }
        }}
      >
        <TextField
          label="New workspace"
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={failure?.message}
        />
        <Button type="submit" className="self-start">
          Create workspace
        </Button>
      </form>
    </section>
  );
}

function DeleteAccount() {
  const [failure, setFailure] = useState<Failure>(null);
  return (
    <section>
      <h2 className="text-lg">Delete account</h2>
      <p className="mt-1 mb-3 text-muted">
        Deletes your account and every workspace where you are the only member. This cannot be undone.
      </p>
      <form
        className="flex max-w-md flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          try {
            await api('POST', '/me/delete', Object.fromEntries(new FormData(event.currentTarget)));
            window.location.assign('/');
          } catch (e) {
            setFailure(failureOf(e));
          }
        }}
      >
        <TextField
          label="Your password"
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          error={failure?.message}
          required
        />
        <Button type="submit" variant="danger" className="self-start">
          Delete account
        </Button>
      </form>
    </section>
  );
}
