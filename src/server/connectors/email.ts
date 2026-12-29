import nodemailer from 'nodemailer';
import { env } from '../env';
import { OutboundError, resolvePublicHost, safeRequest } from '../security/safe-http';

export type EmailMessage = { to: string[]; subject: string; text: string; idempotencyKey: string };
export type EmailResult = { messageId: string; accepted: string[] };

/** `uncertain` means the provider may have sent the message, so it must not be retried. */
export class EmailError extends Error {
  constructor(
    message: string,
    public retryable: boolean,
    public uncertain = false,
  ) {
    super(message);
    this.name = 'EmailError';
  }
}

async function smtpTransport(
  config: Record<string, unknown>,
  secret: Record<string, string>,
  signal: AbortSignal,
) {
  const host = String(config.host);
  const port = Number(config.port);
  const isDevHost = env().allowedPrivateHosts.has(`${host}:${port}`);
  if (![25, 465, 587, 2465, 2525, 2587].includes(port) && !isDevHost)
    throw new OutboundError('BLOCKED_DESTINATION', 'Use a mail port: 465, 587, 2465, 2525 or 2587.');
  // Connect to the address that was checked, while still verifying the certificate for the host name.
  const { address } = await resolvePublicHost(host, port);
  const username = String(config.username ?? '');
  const transport = nodemailer.createTransport({
    host: address,
    port,
    secure: port === 465 || port === 2465,
    requireTLS: !isDevHost,
    ignoreTLS: isDevHost,
    tls: { servername: host, minVersion: 'TLSv1.2' },
    auth: username ? { user: username, pass: secret.password ?? '' } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const onAbort = () => transport.close();
  signal.addEventListener('abort', onAbort, { once: true });
  return { transport, done: () => (signal.removeEventListener('abort', onAbort), transport.close()) };
}

/** Rejects as soon as the signal fires, even if the library does not stop by itself. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** `sending` is true once the message may have left; then only an explicit refusal proves it did not. */
function smtpError(error: unknown, sending: boolean): Error {
  if (error instanceof OutboundError) return error;
  const { code, responseCode } = error as { code?: string; responseCode?: number };
  if (code === 'EAUTH') return new EmailError('The mail server rejected the user name or password.', false);
  if (responseCode)
    return new EmailError(
      `The mail server refused the message (code ${responseCode}).`,
      responseCode >= 400 && responseCode < 500,
    );
  if (sending)
    return new EmailError(
      'The connection was lost while sending. The message may have been delivered.',
      false,
      true,
    );
  if (code === 'ETLS')
    return new EmailError('A secure connection to the mail server could not be established.', false);
  return new EmailError(`The mail server could not be reached${code ? ` (${code})` : ''}.`, true);
}

export async function verifySmtp(
  config: Record<string, unknown>,
  secret: Record<string, string>,
  signal: AbortSignal,
) {
  const { transport, done } = await smtpTransport(config, secret, signal);
  try {
    await abortable(transport.verify(), signal);
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    throw smtpError(error, false);
  } finally {
    done();
  }
}

export async function sendWithSmtp(
  config: Record<string, unknown>,
  secret: Record<string, string>,
  message: EmailMessage,
  signal: AbortSignal,
): Promise<EmailResult> {
  const { transport, done } = await smtpTransport(config, secret, signal);
  let sending = false;
  try {
    // Connect and sign in first: problems up to here are safe to retry.
    await abortable(transport.verify(), signal);
    sending = true;
    const info = await abortable(
      transport.sendMail({
        from: String(config.from),
        to: message.to,
        subject: message.subject,
        text: message.text,
        headers: { 'X-Entity-Ref-ID': message.idempotencyKey },
      }),
      signal,
    );
    const accepted = ((info.accepted ?? []) as (string | { address: string })[]).map((a) =>
      typeof a === 'string' ? a : a.address,
    );
    if (accepted.length < message.to.length) {
      const refused = message.to.length - accepted.length;
      throw new EmailError(
        `The mail server refused ${refused} of ${message.to.length} recipients.`,
        false,
        accepted.length > 0,
      );
    }
    return { messageId: String(info.messageId ?? ''), accepted };
  } catch (error) {
    if (error instanceof EmailError) throw error;
    if (signal.aborted) throw signal.reason;
    throw smtpError(error, sending);
  } finally {
    done();
  }
}

export async function sendWithResend(
  config: Record<string, unknown>,
  secret: Record<string, string>,
  message: EmailMessage,
  signal: AbortSignal,
): Promise<EmailResult> {
  const response = await safeRequest({
    url: 'https://api.resend.com/emails',
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': message.idempotencyKey },
    privateHeaders: { authorization: `Bearer ${secret.apiKey}` },
    body: JSON.stringify({ from: config.from, to: message.to, subject: message.subject, text: message.text }),
    timeoutMs: 20_000,
    signal,
  });
  const data = parseJson(response.text);
  if (response.status < 200 || response.status >= 300 || typeof data?.id !== 'string') {
    const reason = typeof data?.message === 'string' ? `: ${data.message.slice(0, 300)}` : '.';
    throw new EmailError(
      `Resend did not accept the message (${response.status})${reason}`,
      response.status === 429 || response.status >= 500,
    );
  }
  return { messageId: data.id, accepted: message.to };
}

export async function verifyResend(
  _config: Record<string, unknown>,
  secret: Record<string, string>,
  signal: AbortSignal,
) {
  const response = await safeRequest({
    url: 'https://api.resend.com/domains',
    method: 'GET',
    privateHeaders: { authorization: `Bearer ${secret.apiKey}` },
    timeoutMs: 15_000,
    signal,
  });
  if (response.status === 200) return 'The key works. No email was sent.';
  // Keys limited to sending cannot list domains, but the error proves that the key is valid.
  if (parseJson(response.text)?.name === 'restricted_api_key')
    return 'The key works (send-only). No email was sent.';
  throw new EmailError('Resend rejected this API key.', false);
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
