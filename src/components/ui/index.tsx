'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import {
  Ban,
  Check,
  CircleAlert,
  Clock,
  LoaderCircle,
  Minus,
  RotateCw,
  TriangleAlert,
  X,
} from 'lucide-react';
import { STATUS_LABEL, type RunStatus, type StepStatus } from '@/lib/format';

type Variant = 'primary' | 'secondary' | 'quiet' | 'danger';
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-accent-ink hover:opacity-90 border-transparent',
  secondary: 'bg-surface text-ink border-line-strong hover:bg-sunken',
  quiet: 'border-transparent text-ink hover:bg-sunken',
  danger: 'border-bad text-bad bg-surface hover:bg-bad-soft',
};
const buttonClass = (variant: Variant, small?: boolean) =>
  `inline-flex items-center justify-center gap-2 rounded-md border font-medium whitespace-nowrap disabled:opacity-55 ${
    small ? 'min-h-8 px-2.5 text-sm' : 'min-h-10 px-4'
  } ${VARIANTS[variant]}`;

export function Button({
  variant = 'secondary',
  small,
  busy,
  className = '',
  children,
  disabled,
  ...props
}: React.ComponentProps<'button'> & { variant?: Variant; small?: boolean; busy?: boolean }) {
  return (
    <button
      type="button"
      {...props}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`${buttonClass(variant, small)} ${className}`}
    >
      {busy && <LoaderCircle className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

export function LinkButton({
  variant = 'secondary',
  small,
  className = '',
  ...props
}: React.ComponentProps<typeof Link> & { variant?: Variant; small?: boolean }) {
  return <Link {...props} className={`${buttonClass(variant, small)} ${className}`} />;
}

/** Label, control, hint and error, wired together for assistive technology. */
export function Field({
  label,
  hint,
  error,
  optional,
  children,
}: {
  label: string;
  hint?: React.ReactNode;
  error?: string;
  optional?: boolean;
  children: (props: {
    id: string;
    'aria-invalid': boolean;
    'aria-describedby': string | undefined;
  }) => React.ReactNode;
}) {
  const id = useId();
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
        {optional && <span className="font-normal text-muted"> (optional)</span>}
      </label>
      {children({ id, 'aria-invalid': !!error, 'aria-describedby': described })}
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="flex gap-1.5 text-sm text-bad">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {error}
        </p>
      )}
    </div>
  );
}

export function TextField({
  label,
  hint,
  error,
  optional,
  ...props
}: React.ComponentProps<'input'> & {
  label: string;
  hint?: React.ReactNode;
  error?: string;
  optional?: boolean;
}) {
  return (
    <Field label={label} hint={hint} error={error} optional={optional}>
      {(field) => <input {...field} {...props} className="control" />}
    </Field>
  );
}

export function SelectField({
  label,
  hint,
  error,
  options,
  ...props
}: React.ComponentProps<'select'> & {
  label: string;
  hint?: React.ReactNode;
  error?: string;
  options: { value: string; label: string }[];
}) {
  return (
    <Field label={label} hint={hint} error={error}>
      {(field) => (
        <select {...field} {...props} className="control">
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

/** Native modal dialog: focus stays inside and Escape closes it. */
export function Dialog({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className={`panel max-h-[90dvh] w-[calc(100vw-2rem)] overflow-y-auto p-5 ${wide ? 'max-w-2xl' : 'max-w-lg'}`}
    >
      <div className="mb-4 flex items-start justify-between gap-4">
        <h2 id={titleId} className="text-lg">
          {title}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="-m-1.5 rounded p-1.5 hover:bg-sunken"
        >
          <X className="size-5" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function ConfirmDialog({
  title,
  children,
  action,
  onConfirm,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  action: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="text-muted">{children}</div>
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose}>Keep</Button>
        <Button
          variant="danger"
          busy={busy}
          onClick={async () => {
            setBusy(true);
            await onConfirm().finally(() => setBusy(false));
          }}
        >
          {action}
        </Button>
      </div>
    </Dialog>
  );
}

const STATUS_STYLE: Record<RunStatus | StepStatus, { icon: typeof Check; color: string }> = {
  queued: { icon: Clock, color: 'text-muted' },
  running: { icon: LoaderCircle, color: 'text-accent' },
  retrying: { icon: RotateCw, color: 'text-warn' },
  succeeded: { icon: Check, color: 'text-ok' },
  completed_with_errors: { icon: TriangleAlert, color: 'text-warn' },
  failed: { icon: X, color: 'text-bad' },
  skipped: { icon: Minus, color: 'text-muted' },
  cancelled: { icon: Ban, color: 'text-muted' },
};
export function Status({ value }: { value: RunStatus | StepStatus }) {
  const { icon: Icon, color } = STATUS_STYLE[value];
  return (
    <span className={`inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap ${color}`}>
      <Icon className={`size-4 ${value === 'running' ? 'animate-spin' : ''}`} aria-hidden />
      {STATUS_LABEL[value]}
    </span>
  );
}

export function PageHeader({
  title,
  children,
  actions,
}: {
  title: string;
  children?: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-2xl break-words">{title}</h1>
        {children && <div className="mt-1 max-w-prose text-muted">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function ErrorNote({ children, retry }: { children: React.ReactNode; retry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-md border border-bad bg-bad-soft px-4 py-3"
    >
      <CircleAlert className="size-5 shrink-0 text-bad" aria-hidden />
      <div className="min-w-0 flex-1 break-words">{children}</div>
      {retry && (
        <Button small onClick={retry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-dashed border-line-strong px-6 py-10 text-center">
      <h2 className="text-lg">{title}</h2>
      {children && <p className="mx-auto mt-1 max-w-prose text-muted">{children}</p>}
      {action && <div className="mt-4 flex justify-center gap-2">{action}</div>}
    </div>
  );
}

export function Loading({ rows = 4 }: { rows?: number }) {
  return (
    <div role="status" className="flex flex-col gap-2">
      <span className="sr-only">Loading…</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-14 animate-pulse rounded-md bg-line/60" />
      ))}
    </div>
  );
}

/** Shows loading and error states, then the content. A failed refresh keeps the old content on screen. */
export function Loaded<T>({
  state,
  children,
  rows,
}: {
  state: { data: T | null; error: string | null; loading: boolean; reload: () => void };
  children: (data: T) => React.ReactNode;
  rows?: number;
}) {
  if (state.loading) return <Loading rows={rows} />;
  return (
    <>
      {state.error && (
        <div className="mb-4">
          <ErrorNote retry={state.reload}>{state.error}</ErrorNote>
        </div>
      )}
      {state.data && children(state.data)}
    </>
  );
}

export function Logo() {
  return (
    <span className="inline-flex items-center gap-2 font-semibold [font-stretch:112%]">
      <svg viewBox="0 0 22 20" className="h-5 w-auto" aria-hidden>
        {['var(--bay-trigger)', 'var(--bay-action)', 'var(--bay-logic)'].map((color, i) => (
          <g key={color} transform={`translate(${i * 4} ${i * 7})`}>
            <rect width={22 - i * 4} height="5.5" rx="1.2" fill="var(--ink)" />
            <rect width="4.5" height="5.5" rx="1.2" fill={color} />
          </g>
        ))}
      </svg>
      WorkflowPilot AI
    </span>
  );
}
