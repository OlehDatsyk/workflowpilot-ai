import { and, eq, sql } from 'drizzle-orm';
import { evaluateRules } from '@/lib/workflow/conditions';
import type { NodeConfig } from '@/lib/workflow/nodes';
import { asText, render, renderDeep, renderText, TemplateError, type Scope } from '@/lib/workflow/template';
import type { Handle, NodeType } from '@/lib/workflow/types';
import { AI_TYPES, EMAIL_TYPES, type IntegrationType } from '@/lib/integrations';
import type { AiProvider } from '../ai/providers';
import { callAi, CONNECTORS, httpCredentialHeaders } from '../connectors/registry';
import { EmailError } from '../connectors/email';
import { db } from '../db';
import { integrations, notifications, tasks } from '../db/schema';
import { decryptJson } from '../security/crypto';
import { safeRequest } from '../security/safe-http';

export class StepError extends Error {
  constructor(
    public code: string,
    message: string,
    public retryable = false,
  ) {
    super(message);
    this.name = 'StepError';
  }
}

export type StepContext = {
  workspaceId: string;
  executionId: string;
  nodeKey: string;
  depth: number;
  scope: Scope;
  signal: AbortSignal;
  timeoutMs: number;
  /** Records the resolved settings for the run page. Redacted before storage. */
  setInput: (value: unknown) => void;
  /** Secret values that must be removed from anything stored or shown. */
  addSecret: (value: string) => void;
};
export type StepResult = { output: unknown; handles?: Handle[]; stop?: { failed: boolean; message: string } };
type Executor<T extends NodeType> = (config: NodeConfig<T>, ctx: StepContext) => Promise<StepResult>;
type ActionType = Exclude<NodeType, `trigger.${string}`>;

export const integrationPurpose = (workspaceId: string) => `integration:${workspaceId}`;

async function loadIntegration(ctx: StepContext, id: string, types: readonly IntegrationType[]) {
  const [row] = await db()
    .select()
    .from(integrations)
    .where(and(eq(integrations.id, id), eq(integrations.workspaceId, ctx.workspaceId)));
  if (!row || !types.includes(row.type as IntegrationType))
    throw new StepError(
      'INTEGRATION_MISSING',
      'The integration selected in this step no longer exists. Choose another one.',
    );
  const secret = decryptJson<Record<string, string>>(row.secretEnc, integrationPurpose(ctx.workspaceId));
  for (const value of Object.values(secret)) ctx.addSecret(value);
  return { type: row.type as IntegrationType, config: row.config, secret };
}

const parseBody = (text: string, contentType: string): unknown => {
  if (!/\bjson\b/i.test(contentType)) return text;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};

const http: Executor<'action.http'> = async (config, ctx) => {
  const url = renderText(config.url, ctx.scope).trim();
  const headers = Object.fromEntries(
    config.headers.map((h) => [h.key.trim(), renderText(h.value, ctx.scope)]),
  );
  let body: string | undefined;
  if (config.bodyType !== 'none' && !['GET', 'HEAD'].includes(config.method)) {
    if (config.bodyType === 'json') {
      // The template is parsed first and values are inserted afterwards, so data cannot break the JSON structure.
      let shape: unknown;
      try {
        shape = JSON.parse(config.body.trim() || '{}');
      } catch {
        throw new StepError(
          'INVALID_BODY',
          'The body is not valid JSON. Put quotes around each {{…}} value; numbers and lists keep their type.',
        );
      }
      body = JSON.stringify(renderDeep(shape, ctx.scope));
      headers['content-type'] ??= 'application/json';
    } else body = renderText(config.body, ctx.scope);
  }
  let privateHeaders: Record<string, string> | undefined;
  let hosts: string[] | undefined;
  if (config.integrationId) {
    const credential = await loadIntegration(ctx, config.integrationId, ['http']);
    privateHeaders = httpCredentialHeaders(credential.config, credential.secret);
    for (const value of Object.values(privateHeaders)) ctx.addSecret(value.replace(/^(Bearer|Basic) /, ''));
    hosts = credential.config.hosts as string[];
  }
  ctx.setInput({ method: config.method, url, headers, body: body?.slice(0, 20_000) });
  const response = await safeRequest({
    url,
    method: config.method,
    headers,
    privateHeaders,
    systemHeaders: {
      'x-workflowpilot-depth': String(ctx.depth + 1),
      ...(['GET', 'HEAD'].includes(config.method)
        ? {}
        : { 'idempotency-key': `${ctx.executionId}:${ctx.nodeKey}` }),
    },
    body,
    timeoutMs: ctx.timeoutMs,
    signal: ctx.signal,
    checkUrl: (target) => {
      if (!hosts) return;
      if (!hosts.includes(target.hostname))
        throw new StepError(
          'CREDENTIAL_HOST',
          `This credential may not be sent to ${target.hostname}. Add the host to the credential, or remove the credential.`,
        );
      if (target.protocol !== 'https:' && process.env.NODE_ENV === 'production')
        throw new StepError('CREDENTIAL_INSECURE', 'Credentials are only sent over https://.');
    },
  });
  const output = {
    status: response.status,
    headers: response.headers,
    body: parseBody(response.text, response.headers['content-type'] ?? ''),
  };
  if (response.status < 200 || response.status >= 300)
    throw new StepError(
      `HTTP_${response.status}`,
      `The server answered with status ${response.status}. ${asText(output.body).slice(0, 300)}`.trim(),
      response.status === 408 || response.status === 429 || response.status >= 500,
    );
  return { output };
};

const email: Executor<'action.email'> = async (config, ctx) => {
  const integration = await loadIntegration(ctx, config.integrationId, EMAIL_TYPES);
  const to = renderText(config.to, ctx.scope)
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!to.length || to.length > 50)
    throw new StepError('INVALID_RECIPIENT', 'Enter between 1 and 50 recipients.');
  // The length check comes first, because the pattern is slow on very long text.
  const invalid = to.find(
    (address) => address.length > 320 || !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(address),
  );
  if (invalid)
    throw new StepError('INVALID_RECIPIENT', `"${invalid.slice(0, 100)}" is not an email address.`);
  const subject = renderText(config.subject, ctx.scope)
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 900);
  const text = renderText(config.body, ctx.scope);
  ctx.setInput({ to, subject, body: text });
  const result = await CONNECTORS[integration.type].sendEmail!(
    integration.config,
    integration.secret,
    { to, subject, text, idempotencyKey: `${ctx.executionId}:${ctx.nodeKey}` },
    ctx.signal,
  );
  return { output: result };
};

const task: Executor<'action.task'> = async (config, ctx) => {
  const values = {
    title: renderText(config.title, ctx.scope).slice(0, 500),
    description: renderText(config.description, ctx.scope).slice(0, 10_000),
    status: config.status,
  };
  if (!values.title.trim()) throw new StepError('EMPTY_TITLE', 'The task title is empty in this run.');
  const externalKey = renderText(config.externalKey, ctx.scope).trim().slice(0, 300);
  ctx.setInput({ ...values, externalKey });
  // Without a key of its own, the task is tied to this step, so a repeated attempt does not create a second one.
  const [row] = await db()
    .insert(tasks)
    .values({
      ...values,
      workspaceId: ctx.workspaceId,
      executionId: ctx.executionId,
      externalKey: externalKey || `run:${ctx.executionId}:${ctx.nodeKey}`,
    })
    .onConflictDoUpdate({
      target: [tasks.workspaceId, tasks.externalKey],
      set: { ...values, updatedAt: new Date() },
    })
    .returning({ id: tasks.id, title: tasks.title, status: tasks.status, created: sql<boolean>`(xmax = 0)` });
  return { output: row };
};

const transform: Executor<'action.transform'> = async (config, ctx) => {
  const values = renderDeep(
    config.fields.map((f) => f.value),
    ctx.scope,
  ) as unknown[];
  const output = Object.fromEntries(config.fields.map((f, i) => [f.key.trim(), values[i] ?? null]));
  ctx.setInput({ fields: config.fields });
  return { output };
};

const notification: Executor<'action.notification'> = async (config, ctx) => {
  const title = renderText(config.title, ctx.scope).slice(0, 300);
  const body = renderText(config.body, ctx.scope).slice(0, 5000);
  ctx.setInput({ title, body, level: config.level });
  const dedupeKey = `${ctx.executionId}:${ctx.nodeKey}`;
  const [row] = await db()
    .insert(notifications)
    .values({
      workspaceId: ctx.workspaceId,
      executionId: ctx.executionId,
      title,
      body,
      level: config.level,
      dedupeKey,
    })
    .onConflictDoUpdate({ target: notifications.dedupeKey, set: { title, body } })
    .returning({ id: notifications.id });
  return { output: row };
};

const ai: Executor<'action.ai'> = async (config, ctx) => {
  const integration = await loadIntegration(ctx, config.integrationId, AI_TYPES);
  const system = renderText(config.instructions, ctx.scope);
  const prompt = renderText(config.prompt, ctx.scope);
  ctx.setInput({ provider: integration.type, model: integration.config.model, instructions: system, prompt });
  const output = await callAi({
    provider: integration.type as AiProvider,
    apiKey: integration.secret.apiKey!,
    model: String(integration.config.model),
    system,
    prompt,
    maxTokens: config.maxTokens,
    timeoutMs: ctx.timeoutMs,
    signal: ctx.signal,
  });
  return { output };
};

const condition: Executor<'logic.condition'> = async (config, ctx) => {
  ctx.setInput({
    match: config.match,
    rules: config.rules.map((r) => ({
      ...r,
      left: render(r.left, ctx.scope, false) ?? null,
      right: render(r.right, ctx.scope, false) ?? null,
    })),
  });
  const result = evaluateRules(config.rules, config.match, ctx.scope);
  return { output: { result }, handles: [result ? 'true' : 'false'] };
};

const filter: Executor<'logic.filter'> = async (config, ctx) => {
  const list = render(config.items, ctx.scope);
  if (!Array.isArray(list)) throw new StepError('NOT_A_LIST', `${config.items} is not a list in this run.`);
  if (list.length > 10_000) throw new StepError('LIST_TOO_LONG', 'Lists can have at most 10,000 items.');
  ctx.setInput({ count: list.length, match: config.match, rules: config.rules });
  const items: unknown[] = [];
  let pause = Date.now() + 50;
  for (const item of list) {
    // Give the worker room for its other runs, and let time limits and cancellation take effect.
    if (Date.now() > pause) {
      await new Promise((resolve) => setImmediate(resolve));
      if (ctx.signal.aborted) throw ctx.signal.reason;
      pause = Date.now() + 50;
    }
    if (evaluateRules(config.rules, config.match, { ...ctx.scope, item })) items.push(item);
  }
  return { output: { items, count: items.length, removed: list.length - items.length } };
};

const stop: Executor<'logic.stop'> = async (config, ctx) => {
  const message = renderText(config.message, ctx.scope).slice(0, 1000);
  ctx.setInput({ outcome: config.outcome, message });
  return {
    output: { outcome: config.outcome, message },
    handles: [],
    stop: { failed: config.outcome === 'failure', message },
  };
};

const EXECUTORS: { [T in ActionType]: Executor<T> } = {
  'action.http': http,
  'action.email': email,
  'action.task': task,
  'action.transform': transform,
  'action.notification': notification,
  'action.ai': ai,
  'logic.condition': condition,
  'logic.filter': filter,
  'logic.stop': stop,
};

export function executeNode(type: ActionType, config: unknown, ctx: StepContext): Promise<StepResult> {
  return (EXECUTORS[type] as Executor<ActionType>)(config as never, ctx);
}

/**
 * Whether a step can safely run again when a worker died in the middle of it.
 * Emails and writing HTTP calls may already have taken effect.
 */
export function isReplaySafe(type: NodeType, config: Record<string, unknown>): boolean {
  if (type === 'action.email') return false;
  if (type === 'action.http') return config.method === 'GET' || config.method === 'HEAD';
  return true;
}

export function describeError(error: unknown): { code: string; message: string; retryable: boolean } {
  if (error instanceof StepError)
    return { code: error.code, message: error.message, retryable: error.retryable };
  if (error instanceof TemplateError) return { code: 'TEMPLATE', message: error.message, retryable: false };
  if (error instanceof EmailError)
    return {
      code: error.uncertain ? 'EMAIL_UNCERTAIN' : 'EMAIL',
      message: error.message,
      retryable: error.retryable,
    };
  if (error instanceof Error && 'retryable' in error)
    return {
      code: 'code' in error ? String(error.code) : 'AI',
      message: error.message,
      retryable: error.retryable === true,
    };
  if (error instanceof Error && error.message.startsWith('Cannot compare'))
    return { code: 'COMPARE', message: error.message, retryable: false };
  // Unknown errors can carry internals (SQL, paths), so only a general message is stored.
  return { code: 'INTERNAL', message: 'An unexpected error occurred in this step.', retryable: false };
}
