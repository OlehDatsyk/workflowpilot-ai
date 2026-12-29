import { z } from 'zod';

export const LIMITS = {
  nodes: 100,
  edges: 300,
  configBytes: 32 * 1024,
  definitionBytes: 512 * 1024,
} as const;

const key = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Use lowercase letters, numbers and underscores, starting with a letter.');

export const NODE_TYPES = [
  'trigger.manual',
  'trigger.schedule',
  'trigger.webhook',
  'action.http',
  'action.email',
  'action.task',
  'action.transform',
  'action.notification',
  'action.ai',
  'logic.condition',
  'logic.filter',
  'logic.stop',
] as const;
export type NodeType = (typeof NODE_TYPES)[number];

export const nodeSchema = z.strictObject({
  id: key,
  type: z.enum(NODE_TYPES),
  label: z.string().trim().min(1).max(80),
  config: z.record(z.string().max(100), z.unknown()),
  position: z.strictObject({
    x: z.number().min(-100_000).max(100_000),
    y: z.number().min(-100_000).max(100_000),
  }),
});
export const edgeSchema = z.strictObject({
  id: z.string().min(1).max(200),
  source: key,
  sourceHandle: z.enum(['out', 'true', 'false', 'error']),
  target: key,
});
/** Shape check only. `validateWorkflow` decides whether the workflow can run. */
export const definitionSchema = z.strictObject({
  nodes: z.array(nodeSchema).max(LIMITS.nodes),
  edges: z.array(edgeSchema).max(LIMITS.edges),
});
export type WorkflowNode = z.infer<typeof nodeSchema>;
export type WorkflowEdge = z.infer<typeof edgeSchema>;
export type WorkflowDefinition = z.infer<typeof definitionSchema>;
export type Handle = WorkflowEdge['sourceHandle'];
