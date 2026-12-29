'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Issue } from './workflow/validate';

export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields: Record<string, string> = {},
    public issues: Issue[] = [],
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiFailure(
      0,
      'OFFLINE',
      'The server could not be reached. Check your connection and try again.',
    );
  }
  const data = (await response.json().catch(() => null)) as { error?: Record<string, unknown> } | null;
  if (!response.ok) {
    // The invitation page handles this itself, to keep the token in the address.
    if (
      response.status === 401 &&
      data?.error?.code === 'SIGNED_OUT' &&
      window.location.pathname !== '/invite'
    )
      window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
    const { code, message, fields, issues, ...extra } = data?.error ?? {};
    throw new ApiFailure(
      response.status,
      String(code ?? 'UNKNOWN'),
      String(message ?? 'The server did not answer as expected. Try again in a moment.'),
      fields as Record<string, string>,
      issues as Issue[],
      extra,
    );
  }
  return data as T;
}

export const errorText = (error: unknown) =>
  error instanceof ApiFailure
    ? error.message
    : 'Something went wrong in the browser. Reload the page and try again.';

/** Loads data and optionally refreshes it. Data from the previous load stays visible while refreshing. */
export function useApi<T>(path: string | null, pollMs?: number | ((data: T | null) => number | null)) {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null }>({
    path: null,
    data: null,
    error: null,
  });
  const [tick, setTick] = useState(0);
  const pollRef = useRef(pollMs);
  useEffect(() => {
    pollRef.current = pollMs;
  });

  useEffect(() => {
    if (!path) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      let data: T | null = null;
      try {
        // Background tabs do not need fresh data.
        if (!document.hidden) {
          data = await api<T>('GET', path);
          if (!stopped) setState({ path, data, error: null });
        }
      } catch (error) {
        if (!stopped)
          setState((s) => ({ path, data: s.path === path ? s.data : null, error: errorText(error) }));
      }
      const poll = pollRef.current;
      const delay = typeof poll === 'function' ? (document.hidden ? 5000 : poll(data)) : poll;
      if (!stopped && delay) timer = setTimeout(load, delay);
    };
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [path, tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  const current = state.path === path;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    loading: !!path && (!current || (!state.data && !state.error)),
    reload,
  };
}

/** Only paths inside this app; anything else could send people to another site after signing in. */
export function safeNext(value: string | null | undefined): string {
  return value && /^\/(?![/\\])[\w\-./]*$/.test(value) ? value : '/w';
}
