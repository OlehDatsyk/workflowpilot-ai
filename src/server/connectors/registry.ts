import { z } from 'zod';
import type { IntegrationType } from '@/lib/integrations';
import { AI_PROVIDERS, callAi } from '../ai/providers';
import {
  sendWithResend,
  sendWithSmtp,
  verifyResend,
  verifySmtp,
  type EmailMessage,
  type EmailResult,
} from './email';

type Secret = Record<string, string>;
type Config = Record<string, unknown>;
export type Connector = {
  configSchema: z.ZodType<Config>;
  secretSchema: z.ZodType<Secret>;
  /** Contacts the provider and throws when the credentials do not work. Absent if there is nothing to contact. */
  test?: (config: Config, secret: Secret, signal: AbortSignal) => Promise<string>;
  sendEmail?: (
    config: Config,
    secret: Secret,
    message: EmailMessage,
    signal: AbortSignal,
  ) => Promise<EmailResult>;
};

const line = (max: number, message: string) => z.string().trim().min(1, message).max(max);
const secretText = z.string().trim().min(1, 'Enter the key.').max(5000);
const hostName = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{1,253}$)[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/, 'Enter a host name such as api.example.com.');

const aiConnector = (type: 'openai' | 'anthropic' | 'gemini'): Connector => ({
  configSchema: z.strictObject({
    model: line(200, 'Enter a model name.').regex(/^[\w.:-]+$/, 'Enter a model name.'),
  }),
  secretSchema: z.strictObject({ apiKey: secretText }),
  test: async (config, secret, signal) => {
    // Lists model details; does not generate text, so it costs nothing.
    await AI_PROVIDERS[type].checkModel(secret.apiKey!, String(config.model), signal);
    return 'The key works and the model is available.';
  },
});

/** Adding an integration means adding one entry here and its form in lib/integrations.ts. */
export const CONNECTORS: Record<IntegrationType, Connector> = {
  smtp: {
    configSchema: z.strictObject({
      host: hostName,
      port: z.coerce.number().int().min(1).max(65535),
      username: z.string().trim().max(300).default(''),
      from: line(320, 'Enter the sender address.'),
    }),
    secretSchema: z.strictObject({ password: z.string().max(5000).default('') }),
    test: async (config, secret, signal) => {
      await verifySmtp(config, secret, signal);
      return 'Connected and signed in. No email was sent.';
    },
    sendEmail: sendWithSmtp,
  },
  resend: {
    configSchema: z.strictObject({ from: line(320, 'Enter the sender address.') }),
    secretSchema: z.strictObject({ apiKey: secretText }),
    test: verifyResend,
    sendEmail: sendWithResend,
  },
  http: {
    configSchema: z
      .strictObject({
        scheme: z.enum(['bearer', 'basic', 'header']),
        username: z.string().trim().max(300).default(''),
        headerName: z
          .string()
          .trim()
          .max(100)
          .regex(/^[A-Za-z0-9-]*$/, 'Use letters, numbers and dashes.')
          .refine(
            (v) => !/^(host|content-length|transfer-encoding|connection)$/i.test(v),
            'This header cannot be set.',
          )
          .default(''),
        /** The credential is only ever sent to these hosts. */
        hosts: z.array(hostName).min(1, 'Enter at least one host.').max(20),
      })
      .refine((v) => v.scheme !== 'header' || v.headerName, {
        message: 'Enter the header name.',
        path: ['headerName'],
      }),
    secretSchema: z.strictObject({
      value: secretText.refine((v) => !/[\r\n]/.test(v), 'The value must be a single line.'),
    }),
  },
  openai: aiConnector('openai'),
  anthropic: aiConnector('anthropic'),
  gemini: aiConnector('gemini'),
};

export function httpCredentialHeaders(config: Config, secret: Secret): Record<string, string> {
  const value = secret.value ?? '';
  if (config.scheme === 'bearer') return { authorization: `Bearer ${value}` };
  if (config.scheme === 'basic')
    return { authorization: `Basic ${Buffer.from(`${config.username ?? ''}:${value}`).toString('base64')}` };
  return { [String(config.headerName).toLowerCase()]: value };
}

export { callAi };
