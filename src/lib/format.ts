export type RunStatus = 'queued' | 'running' | 'succeeded' | 'completed_with_errors' | 'failed' | 'cancelled';
export type StepStatus = 'running' | 'retrying' | 'succeeded' | 'failed' | 'skipped' | 'cancelled';

export const STATUS_LABEL: Record<RunStatus | StepStatus, string> = {
  queued: 'Waiting',
  running: 'Running',
  retrying: 'Retrying',
  succeeded: 'Succeeded',
  completed_with_errors: 'Finished with errors',
  failed: 'Failed',
  skipped: 'Skipped',
  cancelled: 'Cancelled',
};
export const TRIGGER_LABEL: Record<string, string> = {
  manual: 'Manual',
  schedule: 'Schedule',
  webhook: 'Webhook',
  'trigger.manual': 'Manual',
  'trigger.schedule': 'Schedule',
  'trigger.webhook': 'Webhook',
};
export const bayFor = (status: string | null | undefined) =>
  status === 'succeeded'
    ? 'ok'
    : status === 'failed'
      ? 'bad'
      : status === 'completed_with_errors' || status === 'retrying'
        ? 'warn'
        : undefined;

export const formatDate = (value: string) =>
  new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
export const formatTime = (value: string) =>
  new Intl.DateTimeFormat('en', { timeStyle: 'medium' }).format(new Date(value));

export function formatAgo(value: string): string {
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' });
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['day', 86_400],
    ['hour', 3600],
    ['minute', 60],
  ];
  for (const [unit, size] of units)
    if (Math.abs(seconds) >= size) return format.format(Math.trunc(seconds / size), unit);
  return Math.abs(seconds) < 10 ? 'just now' : format.format(seconds, 'second');
}

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '–';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}
export const between = (start: string | null, end: string | null) =>
  start && end ? new Date(end).getTime() - new Date(start).getTime() : null;
