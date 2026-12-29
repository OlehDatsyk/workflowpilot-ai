import { Cron } from 'croner';
import { z } from 'zod';
import { ruleSchema } from './conditions';
import type { Handle, NodeType } from './types';

export const SENSITIVE_HEADER =
  /^(authorization|proxy-authorization|cookie|.*(api[-_]?key|token|secret|password).*)$/i;

const text = (max: number, message?: string) =>
  z
    .string()
    .max(max)
    .refine((v) => v.trim() !== '', message ?? 'Required.');
const pairs = (max: number) =>
  z
    .array(z.strictObject({ key: text(200, 'Enter a name.'), value: z.string().max(10_000) }))
    .max(max)
    .superRefine((items, ctx) => {
      const seen = new Set<string>();
      items.forEach((item, i) => {
        const name = item.key.toLowerCase();
        if (seen.has(name))
          ctx.addIssue({ code: 'custom', message: `"${item.key}" is listed twice.`, path: [i, 'key'] });
        seen.add(name);
      });
    });

/** Error handling and limits shared by every action. */
const reliability = {
  onError: z.enum(['fail', 'continue', 'branch']).default('fail'),
  retries: z.number().int().min(0).max(5).default(0),
  retryDelaySeconds: z.number().int().min(1).max(300).default(5),
  timeoutSeconds: z.number().int().min(1).max(120).default(30),
};

export function nextCronRun(expression: string, timezone: string, after = new Date()): Date | null {
  return new Cron(expression, { timezone, mode: '5-part' }).nextRun(after);
}

const schedule = z
  .strictObject({
    cron: text(100, 'Enter a schedule.'),
    timezone: text(64, 'Choose a time zone.').default('UTC'),
  })
  .superRefine((value, ctx) => {
    try {
      if (!nextCronRun(value.cron, value.timezone))
        ctx.addIssue({ code: 'custom', message: 'This schedule never runs.', path: ['cron'] });
    } catch {
      ctx.addIssue({
        code: 'custom',
        message:
          'Not a valid schedule. Use five cron fields, e.g. "0 9 * * 1-5", and a time zone such as Europe/Dublin.',
        path: ['cron'],
      });
    }
  });

export const configSchemas = {
  'trigger.manual': z
    .strictObject({ sampleInput: z.string().max(20_000).default('') })
    .superRefine((v, ctx) => {
      if (!v.sampleInput.trim()) return;
      try {
        JSON.parse(v.sampleInput);
      } catch {
        ctx.addIssue({
          code: 'custom',
          message: 'The default input is not valid JSON.',
          path: ['sampleInput'],
        });
      }
    }),
  'trigger.schedule': schedule,
  'trigger.webhook': z.strictObject({ requireSignature: z.boolean().default(true) }),
  'action.http': z.strictObject({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']).default('GET'),
    url: text(2000, 'Enter the address to call.'),
    headers: pairs(30)
      .default([])
      .superRefine((headers, ctx) =>
        headers.forEach((h, i) => {
          if (SENSITIVE_HEADER.test(h.key))
            ctx.addIssue({
              code: 'custom',
              message: `"${h.key}" looks like a credential. Store it as an HTTP credential under Integrations and select it here.`,
              path: [i, 'key'],
            });
        }),
      ),
    bodyType: z.enum(['none', 'json', 'text']).default('none'),
    body: z.string().max(20_000).default(''),
    integrationId: z.uuid().or(z.literal('')).default(''),
    ...reliability,
  }),
  'action.email': z.strictObject({
    integrationId: z.uuid('Choose an email integration.'),
    to: text(2000, 'Enter at least one recipient.'),
    subject: text(500, 'Enter a subject.'),
    body: text(20_000, 'Enter a message.'),
    ...reliability,
  }),
  'action.task': z.strictObject({
    title: text(500, 'Enter a title.'),
    description: z.string().max(10_000).default(''),
    status: z.enum(['open', 'in_progress', 'done']).default('open'),
    externalKey: z.string().max(300).default(''),
    ...reliability,
  }),
  'action.transform': z.strictObject({
    fields: pairs(50).refine((v) => v.length > 0, 'Add at least one field.'),
    onError: reliability.onError,
  }),
  'action.notification': z.strictObject({
    title: text(300, 'Enter a title.'),
    body: z.string().max(5000).default(''),
    level: z.enum(['info', 'success', 'warning', 'error']).default('info'),
    ...reliability,
  }),
  'action.ai': z.strictObject({
    integrationId: z.uuid('Choose an AI integration.'),
    instructions: z.string().max(10_000).default(''),
    prompt: text(20_000, 'Enter a prompt.'),
    maxTokens: z.number().int().min(16).max(16_000).default(2000),
    ...reliability,
    timeoutSeconds: z.number().int().min(1).max(120).default(60),
  }),
  'logic.condition': z.strictObject({
    match: z.enum(['all', 'any']).default('all'),
    rules: z.array(ruleSchema).min(1, 'Add at least one rule.').max(20),
  }),
  'logic.filter': z.strictObject({
    items: text(2000, 'Choose the list to filter.'),
    match: z.enum(['all', 'any']).default('all'),
    rules: z.array(ruleSchema).min(1, 'Add at least one rule.').max(20),
  }),
  'logic.stop': z.strictObject({
    outcome: z.enum(['success', 'failure']).default('success'),
    message: z.string().max(1000).default(''),
  }),
} satisfies Record<NodeType, z.ZodType>;

export type NodeConfig<T extends NodeType> = z.infer<(typeof configSchemas)[T]>;

export type NodeMeta = {
  label: string;
  group: 'Triggers' | 'Actions' | 'Logic';
  summary: string;
  defaults: Record<string, unknown>;
  /** Top-level output fields, shown as hints in the editor. */
  output: string[];
};
const defaultsReliability = { onError: 'fail', retries: 0, retryDelaySeconds: 5, timeoutSeconds: 30 };

export const NODE_META: Record<NodeType, NodeMeta> = {
  'trigger.manual': {
    label: 'Manual start',
    group: 'Triggers',
    summary: 'Starts when someone presses Run.',
    defaults: { sampleInput: '' },
    output: ['body'],
  },
  'trigger.schedule': {
    label: 'Schedule',
    group: 'Triggers',
    summary: 'Starts at set times.',
    defaults: { cron: '0 9 * * 1-5', timezone: 'UTC' },
    output: ['scheduledFor'],
  },
  'trigger.webhook': {
    label: 'Webhook',
    group: 'Triggers',
    summary: 'Starts when another system calls a private URL.',
    defaults: { requireSignature: true },
    output: ['body', 'query', 'headers'],
  },
  'action.http': {
    label: 'HTTP request',
    group: 'Actions',
    summary: 'Calls an external API.',
    defaults: {
      method: 'GET',
      url: '',
      headers: [],
      bodyType: 'none',
      body: '',
      integrationId: '',
      ...defaultsReliability,
    },
    output: ['status', 'headers', 'body'],
  },
  'action.email': {
    label: 'Send email',
    group: 'Actions',
    summary: 'Sends through your email provider.',
    defaults: { integrationId: '', to: '', subject: '', body: '', ...defaultsReliability },
    output: ['messageId', 'accepted'],
  },
  'action.task': {
    label: 'Create or update task',
    group: 'Actions',
    summary: 'Writes to this workspace’s task list.',
    defaults: { title: '', description: '', status: 'open', externalKey: '', ...defaultsReliability },
    output: ['id', 'created', 'title', 'status'],
  },
  'action.transform': {
    label: 'Transform data',
    group: 'Actions',
    summary: 'Builds new fields from earlier steps.',
    defaults: { fields: [{ key: '', value: '' }], onError: 'fail' },
    output: [],
  },
  'action.notification': {
    label: 'Notify workspace',
    group: 'Actions',
    summary: 'Posts to the in-app notification list.',
    defaults: { title: '', body: '', level: 'info', ...defaultsReliability },
    output: ['id'],
  },
  'action.ai': {
    label: 'Ask AI',
    group: 'Actions',
    summary: 'Sends a prompt to your AI provider.',
    defaults: {
      integrationId: '',
      instructions: '',
      prompt: '',
      maxTokens: 2000,
      ...defaultsReliability,
      timeoutSeconds: 60,
    },
    output: ['text', 'model'],
  },
  'logic.condition': {
    label: 'If / else',
    group: 'Logic',
    summary: 'Sends the run down one of two paths.',
    defaults: { match: 'all', rules: [{ left: '', operator: 'equals', right: '' }] },
    output: ['result'],
  },
  'logic.filter': {
    label: 'Filter list',
    group: 'Logic',
    summary: 'Keeps the list items that match.',
    defaults: { items: '', match: 'all', rules: [{ left: '{{item}}', operator: 'is_not_empty', right: '' }] },
    output: ['items', 'count', 'removed'],
  },
  'logic.stop': {
    label: 'End workflow',
    group: 'Logic',
    summary: 'Ends the run as a success or a failure.',
    defaults: { outcome: 'success', message: '' },
    output: [],
  },
};

export const isTrigger = (type: string) => type.startsWith('trigger.');

export function handlesFor(type: NodeType, config: Record<string, unknown>): Handle[] {
  if (type === 'logic.condition') return ['true', 'false'];
  if (type === 'logic.stop') return [];
  return config.onError === 'branch' ? ['out', 'error'] : ['out'];
}
