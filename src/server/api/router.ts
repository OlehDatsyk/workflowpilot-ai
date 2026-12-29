import { z } from 'zod';
import { env } from '../env';
import { log } from '../log';
import { rateLimit } from '../security/rate-limit';
import { getSession, type SessionUser } from '../auth/session';
import { requireMember, type Role } from '../auth/access';
import { ApiError, notFound } from './errors';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type Context = {
  request: Request;
  url: URL;
  params: Record<string, string>;
  ip: string;
};
type Result = Response | object | null | void;
type Options<B extends z.ZodType, A> = {
  body?: B;
  /** Upper bound for the request body. */
  maxBytes?: number;
  handler: (ctx: Context & A & { body: z.infer<B> }) => Promise<Result>;
};
type Member = { user: SessionUser; workspaceId: string; role: Role };
type Route = {
  method: Method;
  pattern: string[];
  run: (ctx: Context) => Promise<Result>;
};

const routes: Route[] = [];
const add = (method: Method, path: string, run: Route['run']) =>
  routes.push({ method, pattern: path.split('/').filter(Boolean), run });

const isUuid = (value: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export async function readText(request: Request, maxBytes: number): Promise<string> {
  const tooLarge = () =>
    new ApiError(413, 'TOO_LARGE', `The request is larger than ${Math.round(maxBytes / 1024)} KB.`);
  if (Number(request.headers.get('content-length') ?? 0) > maxBytes) throw tooLarge();
  if (!request.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > maxBytes) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readBody<B extends z.ZodType>(
  request: Request,
  schema: B,
  maxBytes: number,
): Promise<z.infer<B>> {
  if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? ''))
    throw new ApiError(415, 'JSON_REQUIRED', 'Send the request as application/json.');
  let data: unknown;
  try {
    data = JSON.parse(await readText(request, maxBytes));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'INVALID_JSON', 'The request is not valid JSON.');
  }
  const result = schema.safeParse(data);
  if (!result.success) {
    const fields: Record<string, string> = {};
    for (const issue of result.error.issues) fields[issue.path.join('.') || '_'] ??= issue.message;
    throw new ApiError(400, 'INVALID_INPUT', Object.values(fields)[0] ?? 'Check the highlighted fields.', {
      fields,
    });
  }
  return result.data;
}

/** Cookies are sent automatically, so state-changing calls must prove that they come from our own pages. */
function assertSameOrigin(request: Request) {
  if (request.headers.get('origin') !== env().appOrigin)
    throw new ApiError(
      403,
      'BAD_ORIGIN',
      `This request did not come from ${env().appOrigin}. Open the app at that address.`,
    );
}

const withBody =
  <B extends z.ZodType, A>(options: Options<B, A>) =>
  async (ctx: Context, auth: A) => {
    const body = options.body
      ? await readBody(ctx.request, options.body, options.maxBytes ?? 64 * 1024)
      : (undefined as z.infer<B>);
    return options.handler({ ...ctx, ...auth, body });
  };

/** No session needed. Browser calls that change state still have to be same-origin. */
export function publicRoute<B extends z.ZodType>(method: Method, path: string, options: Options<B, object>) {
  add(method, path, async (ctx) => {
    if (method !== 'GET') assertSameOrigin(ctx.request);
    return withBody(options)(ctx, {});
  });
}

/** For other systems, not browsers: no cookies are read, so there is nothing to forge. */
export function machineRoute(method: Method, path: string, handler: (ctx: Context) => Promise<Result>) {
  add(method, path, handler);
}

export function userRoute<B extends z.ZodType>(
  method: Method,
  path: string,
  options: Options<B, { user: SessionUser }>,
) {
  add(method, path, async (ctx) => {
    if (method !== 'GET') assertSameOrigin(ctx.request);
    const user = await getSession(ctx.request);
    if (!user) throw new ApiError(401, 'SIGNED_OUT', 'Sign in to continue.');
    await rateLimit(`user:${user.id}`, 600, 60);
    return withBody(options)(ctx, { user });
  });
}

/**
 * Everything below /workspaces/:ws. Membership and role are checked here, before the
 * handler runs, and handlers only receive the verified workspace ID.
 */
export function workspaceRoute<B extends z.ZodType>(
  method: Method,
  path: string,
  minRole: Role,
  options: Options<B, Member>,
) {
  add(method, `/workspaces/:ws${path}`, async (ctx) => {
    if (method !== 'GET') assertSameOrigin(ctx.request);
    const user = await getSession(ctx.request);
    if (!user) throw new ApiError(401, 'SIGNED_OUT', 'Sign in to continue.');
    await rateLimit(`user:${user.id}`, 600, 60);
    const workspaceId = ctx.params.ws!;
    const role = await requireMember(user.id, workspaceId, minRole);
    return withBody(options)(ctx, { user, workspaceId, role });
  });
}

/** Reads the client address from the hop our own proxy added; earlier entries can be forged. */
export function clientIp(request: Request): string {
  const hops = env().trustedProxyHops;
  if (hops === 0) return 'direct';
  const chain = (request.headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return chain.at(-hops) ?? 'unknown';
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(data ?? { ok: true }, { status, headers: { 'cache-control': 'no-store', ...headers } });

export async function handleApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  try {
    const parts = url.pathname
      .replace(/^\/api\//, '')
      .split('/')
      .filter(Boolean);
    let pathExists = false;
    for (const route of routes) {
      if (route.pattern.length !== parts.length) continue;
      const params: Record<string, string> = {};
      const matches = route.pattern.every((segment, i) => {
        if (!segment.startsWith(':')) return segment === parts[i];
        params[segment.slice(1)] = parts[i]!;
        // Every parameter is a UUID except names that say otherwise.
        return segment.endsWith('_') || isUuid(parts[i]!);
      });
      if (!matches) continue;
      pathExists = true;
      if (route.method !== request.method) continue;
      const result = await route.run({ request, url, params, ip: clientIp(request) });
      return result instanceof Response ? result : json(result);
    }
    if (pathExists) throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'This method is not supported here.');
    throw notFound();
  } catch (error) {
    if (error instanceof ApiError)
      return json(
        { error: { code: error.code, message: error.message, ...error.details } },
        error.status,
        error.details?.retryAfter ? { 'retry-after': String(error.details.retryAfter) } : {},
      );
    const reference = crypto.randomUUID().slice(0, 8);
    log.error('Request failed', error, { reference, method: request.method, path: url.pathname });
    return json(
      { error: { code: 'INTERNAL', message: `Something went wrong on our side. Reference: ${reference}.` } },
      500,
    );
  }
}
