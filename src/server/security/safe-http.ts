import dns from 'node:dns';
import net from 'node:net';
import ipaddr from 'ipaddr.js';
import { Agent, request as undiciRequest } from 'undici';
import { env } from '../env';

/** Error whose message is safe to show to the user who configured the request. */
export class OutboundError extends Error {
  constructor(
    public code: 'BLOCKED_DESTINATION' | 'NETWORK' | 'TIMEOUT' | 'TOO_LARGE' | 'REDIRECT' | 'INVALID_REQUEST',
    message: string,
    public retryable = false,
  ) {
    super(message);
    this.name = 'OutboundError';
  }
}

/** Only globally routable unicast addresses are allowed. */
export function isPublicAddress(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  const parsed = ipaddr.process(address); // unwraps IPv4-mapped IPv6
  return parsed.range() === 'unicast';
}

const isAllowedPrivate = (host: string, port: number) => env().allowedPrivateHosts.has(`${host}:${port}`);
const stripBrackets = (host: string) => host.replace(/^\[|\]$/g, '');

const blocked = () =>
  new OutboundError(
    'BLOCKED_DESTINATION',
    'This destination is not allowed. Requests to private, local or reserved network addresses are blocked.',
  );

/** Resolves a host and returns one address, refusing it if any resolved address is not public. */
export async function resolvePublicHost(
  hostname: string,
  port: number,
): Promise<{ address: string; family: 4 | 6 }> {
  const host = stripBrackets(hostname);
  let records: dns.LookupAddress[];
  try {
    records = net.isIP(host)
      ? [{ address: host, family: net.isIP(host) }]
      : await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new OutboundError('NETWORK', `The host name ${host} could not be resolved.`, true);
  }
  if (!records.length)
    throw new OutboundError('NETWORK', `The host name ${host} could not be resolved.`, true);
  if (!isAllowedPrivate(host, port) && !records.every((r) => isPublicAddress(r.address))) throw blocked();
  const first = records.find((r) => r.family === 4) ?? records[0]!;
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

export function assertAllowedUrl(raw: string | URL): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OutboundError(
      'INVALID_REQUEST',
      'The URL is not valid. Use a full address such as https://api.example.com/items.',
    );
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new OutboundError('BLOCKED_DESTINATION', 'Only http:// and https:// addresses are allowed.');
  if (url.username || url.password)
    throw new OutboundError(
      'INVALID_REQUEST',
      'Do not put credentials in the URL. Use an HTTP credential instead.',
    );
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const host = stripBrackets(url.hostname);
  if (isAllowedPrivate(host, port)) return url;
  if (port !== 80 && port !== 443 && port < 1024)
    throw new OutboundError('BLOCKED_DESTINATION', `Port ${port} is not allowed.`);
  // Connections to IP literals never reach the DNS hook below, so check them here.
  if (net.isIP(host) && !isPublicAddress(host)) throw blocked();
  if (/(^|\.)(localhost|local|internal|localdomain)\.?$/i.test(host)) throw blocked();
  return url;
}

// The DNS answer that is validated is the one the socket connects to, so a second
// lookup cannot swap in a private address (DNS rebinding).
const agent = new Agent({
  connect: {
    timeout: 10_000,
    lookup(hostname, options, callback) {
      // Port 0 never matches the development allow list, so names always need public addresses.
      resolvePublicHost(hostname, 0).then(
        ({ address, family }) => {
          if (options.all)
            (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, [{ address, family }]);
          else callback(null, address, family);
        },
        (error) => callback(error as NodeJS.ErrnoException, '', 4),
      );
    },
  },
  keepAliveTimeout: 1_000,
  maxResponseSize: 20 * 1024 * 1024,
});

const FORBIDDEN_HEADERS =
  /^(host|content-length|transfer-encoding|connection|upgrade|te|trailer|keep-alive|expect|proxy-.*|x-workflowpilot-.*)$/i;

export type SafeRequest = {
  url: string;
  method: string;
  headers?: Record<string, string>;
  /** Headers added after user headers; dropped when a redirect leaves the origin. */
  privateHeaders?: Record<string, string>;
  systemHeaders?: Record<string, string>;
  body?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  maxBytes?: number;
  /** Called for every hop, before anything is sent. */
  checkUrl?: (url: URL) => void;
};
export type SafeResponse = { status: number; headers: Record<string, string>; text: string; url: string };

export async function safeRequest(input: SafeRequest): Promise<SafeResponse> {
  const maxBytes = input.maxBytes ?? 1024 * 1024;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    if (FORBIDDEN_HEADERS.test(name))
      throw new OutboundError(
        'INVALID_REQUEST',
        `The header "${name}" is set by the platform and cannot be changed.`,
      );
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || /[\r\n\0]/.test(value))
      throw new OutboundError(
        'INVALID_REQUEST',
        `The header "${name}" contains characters that are not allowed.`,
      );
    headers[name.toLowerCase()] = value;
  }
  headers['user-agent'] ??= 'WorkflowPilot/1.0';
  headers['accept-encoding'] = 'identity';

  const timeout = AbortSignal.timeout(input.timeoutMs);
  const signal = input.signal ? AbortSignal.any([timeout, input.signal]) : timeout;
  let url = assertAllowedUrl(input.url);
  const origin = url.origin;
  let refusal: unknown;

  try {
    for (let hop = 0; ; hop++) {
      try {
        input.checkUrl?.(url);
      } catch (error) {
        refusal = error;
        throw error;
      }
      const response = await undiciRequest(url, {
        method: input.method as 'GET',
        headers: {
          ...headers,
          ...(url.origin === origin ? input.privateHeaders : {}),
          ...input.systemHeaders,
        },
        body: input.body,
        signal,
        dispatcher: agent,
      });
      const location = response.headers.location;
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && typeof location === 'string') {
        response.body.on('error', () => {}).destroy();
        if (input.method !== 'GET' && input.method !== 'HEAD')
          throw new OutboundError(
            'REDIRECT',
            `The server redirected a ${input.method} request. Use the final address instead.`,
          );
        if (hop >= 3) throw new OutboundError('REDIRECT', 'The server redirected too many times.');
        const next = new URL(location, url);
        if (url.protocol === 'https:' && next.protocol === 'http:')
          throw new OutboundError(
            'REDIRECT',
            'The server redirected from https to http, which is not allowed.',
          );
        url = assertAllowedUrl(next);
        continue;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += (chunk as Buffer).length;
        if (size > maxBytes) {
          response.body.on('error', () => {}).destroy();
          throw new OutboundError(
            'TOO_LARGE',
            `The response is larger than the ${Math.round(maxBytes / 1024)} KB limit.`,
          );
        }
        chunks.push(chunk as Buffer);
      }
      return {
        status: response.statusCode,
        headers: Object.fromEntries(
          Object.entries(response.headers).map(([k, v]) => [
            k,
            Array.isArray(v) ? v.join(', ') : String(v ?? ''),
          ]),
        ),
        text: Buffer.concat(chunks).toString('utf8'),
        url: url.href,
      };
    }
  } catch (error) {
    if (error instanceof OutboundError || (refusal && error === refusal)) throw error;
    if (input.signal?.aborted) throw input.signal.reason ?? error;
    if (timeout.aborted)
      throw new OutboundError(
        'TIMEOUT',
        `No complete response within ${Math.round(input.timeoutMs / 1000)} seconds.`,
        true,
      );
    const cause = (error as { cause?: unknown }).cause;
    if (cause instanceof OutboundError) throw cause;
    const code = (error as { code?: string }).code ?? (cause as { code?: string } | undefined)?.code;
    throw new OutboundError(
      'NETWORK',
      `The request could not be completed${code ? ` (${code})` : ''}.`,
      true,
    );
  }
}
