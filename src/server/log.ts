import { redact, redactText } from './security/redact';

type Level = 'info' | 'warn' | 'error';

function write(level: Level, message: string, fields: Record<string, unknown> = {}) {
  if (process.env.NODE_ENV === 'test' && level !== 'error') return;
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    message: redactText(message),
    ...(redact(fields) as object),
  });
  if (level === 'error') console.error(line);
  else console.log(line);
}

/** Structured JSON logs. Fields are redacted before they are written. */
export const log = {
  info: (message: string, fields?: Record<string, unknown>) => write('info', message, fields),
  warn: (message: string, fields?: Record<string, unknown>) => write('warn', message, fields),
  error: (message: string, error?: unknown, fields?: Record<string, unknown>) =>
    write('error', message, {
      ...fields,
      error:
        error instanceof Error ? { name: error.name, message: error.message, stack: error.stack } : error,
    }),
};
