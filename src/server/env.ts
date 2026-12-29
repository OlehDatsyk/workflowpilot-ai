import { z } from 'zod';

const bool = (fallback: boolean) =>
  z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? fallback : v === 'true'));
const int = (fallback: number, min: number, max: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);
const optional = z
  .string()
  .optional()
  .transform((v) => v?.trim() || undefined);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_URL: optional,
  RENDER_EXTERNAL_URL: optional,
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: bool(false),
  DATABASE_POOL_MAX: int(10, 1, 100),
  ENCRYPTION_KEY: z.string().min(32, 'ENCRYPTION_KEY must be at least 32 random characters'),
  ENCRYPTION_KEY_PREVIOUS: optional,
  TRUSTED_PROXY_HOPS: int(0, 0, 10),
  ALLOW_REGISTRATION: bool(true),
  DEMO_MODE: bool(false),
  WORKER_CONCURRENCY: int(5, 1, 50),
  WORKSPACE_CONCURRENCY: int(3, 1, 50),
  EXECUTION_RETENTION_DAYS: int(30, 1, 365),
  ASSISTANT_PROVIDER: z.enum(['openai', 'anthropic', 'gemini']).optional(),
  ASSISTANT_API_KEY: optional,
  ASSISTANT_MODEL: optional,
  HTTP_ALLOWED_PRIVATE_HOSTS: optional,
});

export function parseEnv(source: Record<string, string | undefined>) {
  // An empty value in a .env file means "not set".
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    const details = result.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  const e = result.data;
  const appUrl = new URL(e.APP_URL ?? e.RENDER_EXTERNAL_URL ?? 'http://localhost:3000');
  const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(appUrl.hostname);
  if (e.NODE_ENV === 'production') {
    if (appUrl.protocol !== 'https:' && !isLocal) throw new Error('APP_URL must use https:// in production.');
    if (e.HTTP_ALLOWED_PRIVATE_HOSTS)
      throw new Error('HTTP_ALLOWED_PRIVATE_HOSTS is a development setting and is refused in production.');
    if (/replace-with/i.test(e.ENCRYPTION_KEY))
      throw new Error('ENCRYPTION_KEY still holds the placeholder value.');
  }
  return {
    nodeEnv: e.NODE_ENV,
    appOrigin: appUrl.origin,
    secureCookies: appUrl.protocol === 'https:',
    databaseUrl: e.DATABASE_URL,
    databaseSsl: e.DATABASE_SSL,
    databasePoolMax: e.DATABASE_POOL_MAX,
    encryptionKey: e.ENCRYPTION_KEY,
    encryptionKeyPrevious: e.ENCRYPTION_KEY_PREVIOUS,
    trustedProxyHops: e.TRUSTED_PROXY_HOPS,
    allowRegistration: e.ALLOW_REGISTRATION,
    demo: e.DEMO_MODE,
    workerConcurrency: e.WORKER_CONCURRENCY,
    workspaceConcurrency: e.WORKSPACE_CONCURRENCY,
    retentionDays: e.EXECUTION_RETENTION_DAYS,
    assistant:
      e.ASSISTANT_PROVIDER && e.ASSISTANT_API_KEY && e.ASSISTANT_MODEL
        ? { provider: e.ASSISTANT_PROVIDER, apiKey: e.ASSISTANT_API_KEY, model: e.ASSISTANT_MODEL }
        : null,
    allowedPrivateHosts: new Set(
      (e.HTTP_ALLOWED_PRIVATE_HOSTS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  };
}

let cached: ReturnType<typeof parseEnv> | undefined;
/** Parsed lazily so that `next build` does not need production secrets. */
export function env() {
  return (cached ??= parseEnv(process.env));
}
