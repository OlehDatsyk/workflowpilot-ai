'use client';

import Link from 'next/link';
import { useState } from 'react';
import { api, ApiFailure, errorText, safeNext } from '@/lib/client';
import { Button, ErrorNote, Logo, TextField } from './ui';

export function AuthForm({
  mode,
  next,
  open = true,
  demo = false,
}: {
  mode: 'login' | 'register';
  next?: string;
  open?: boolean;
  demo?: boolean;
}) {
  const [error, setError] = useState<ApiFailure | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const register = mode === 'register';
  const target = safeNext(next);
  const other = `${register ? '/login' : '/register'}${target === '/w' ? '' : `?next=${encodeURIComponent(target)}`}`;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    setMessage('');
    try {
      await api('POST', `/auth/${mode}`, Object.fromEntries(form));
      window.location.assign(target === '/invite' ? `/invite${window.location.hash}` : target);
    } catch (e) {
      if (e instanceof ApiFailure) setError(e);
      setMessage(errorText(e));
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-6 px-5 py-10">
      <Link href="/" className="self-start">
        <Logo />
      </Link>
      <h1 className="text-2xl">{register ? 'Create your account' : 'Sign in'}</h1>
      {demo && (
        <p className="rounded-md border border-warn px-4 py-3">
          <strong>Public demo.</strong> Accounts and workflows are deleted whenever the demo goes to sleep or
          restarts. Do not enter real passwords or API keys.
          {!register && ' If your account is gone, create a new one.'}
        </p>
      )}
      {!open ? (
        <p className="text-muted">
          New accounts are turned off on this server. Ask its administrator for access.
        </p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          {message && !Object.keys(error?.fields ?? {}).length && <ErrorNote>{message}</ErrorNote>}
          {register && <TextField label="Name" name="name" autoComplete="name" error={error?.fields.name} />}
          <TextField
            label="Email"
            name="email"
            type="email"
            autoComplete="email"
            error={error?.fields.email}
          />
          <TextField
            label="Password"
            name="password"
            type="password"
            autoComplete={register ? 'new-password' : 'current-password'}
            hint={register ? 'At least 12 characters.' : undefined}
            error={error?.fields.password}
          />
          <Button type="submit" variant="primary" busy={busy}>
            {register ? 'Create account' : 'Sign in'}
          </Button>
        </form>
      )}
      <p className="text-muted">
        {register ? 'Already have an account?' : 'New here?'}{' '}
        {/* A plain anchor keeps an invitation token in the address. */}
        <a
          href={other}
          onClick={(e) => {
            if (!window.location.hash) return;
            e.preventDefault();
            window.location.assign(other + window.location.hash);
          }}
          className="font-medium text-accent underline underline-offset-2"
        >
          {register ? 'Sign in' : 'Create an account'}
        </a>
      </p>
    </main>
  );
}
