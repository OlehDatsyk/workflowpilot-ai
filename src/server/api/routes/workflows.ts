import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { definitionSchema, LIMITS } from '@/lib/workflow/types';
import { audit } from '../../auth/access';
import { db } from '../../db';
import { users, webhookEndpoints, workflows, workflowVersions } from '../../db/schema';
import { enqueueExecution } from '../../engine/enqueue';
import { env } from '../../env';
import { encrypt, randomToken } from '../../security/crypto';
import { rateLimit } from '../../security/rate-limit';
import {
  checkRunnable,
  createWorkflow,
  getVersion,
  getWorkflow,
  saveDefinition,
  setEnabled,
} from '../../workflows/service';
import { ApiError, notFound } from '../errors';
import { workspaceRoute } from '../router';

const name = z.string().trim().min(1, 'Enter a name.').max(120);
const description = z.string().trim().max(1000);
export const webhookPurpose = (workflowId: string) => `webhook:${workflowId}`;

workspaceRoute('GET', '/workflows', 'viewer', {
  handler: async ({ workspaceId }) => {
    const { rows } = await db().execute(sql`
      select w.id, w.name, w.description, w.enabled, w.version, w.updated_at as "updatedAt",
        (select n.type from workflow_nodes n join workflow_versions v on v.id = n.version_id
          where v.workflow_id = w.id and v.version = w.version and n.type like 'trigger.%' limit 1) as trigger,
        s.next_run_at as "nextRunAt",
        last.status as "lastStatus", last.created_at as "lastRunAt"
      from workflows w
      left join workflow_schedules s on s.workflow_id = w.id
      left join lateral (select status, created_at from executions e where e.workflow_id = w.id
        order by created_at desc limit 1) last on true
      where w.workspace_id = ${workspaceId}
      order by w.updated_at desc`);
    return { workflows: rows };
  },
});

workspaceRoute('POST', '/workflows', 'editor', {
  maxBytes: LIMITS.definitionBytes,
  body: z.strictObject({
    name,
    description: description.default(''),
    definition: definitionSchema,
    source: z.enum(['blank', 'template', 'assistant']).default('blank'),
  }),
  handler: async ({ workspaceId, user, body }) => {
    const workflow = await createWorkflow({ workspaceId, userId: user.id, ...body });
    return { id: workflow.id };
  },
});

workspaceRoute('GET', '/workflows/:id', 'viewer', {
  handler: async ({ workspaceId, params }) => {
    const workflow = await getWorkflow(db(), { workspaceId, id: params.id! });
    const { definition } = await getVersion(db(), workflow.id, workflow.version);
    const [endpoint] = await db()
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.workflowId, workflow.id));
    return {
      workflow: {
        id: workflow.id,
        name: workflow.name,
        description: workflow.description,
        enabled: workflow.enabled,
        version: workflow.version,
        updatedAt: workflow.updatedAt,
      },
      definition,
      webhook: endpoint
        ? { url: `${env().appOrigin}/api/webhooks/${endpoint.publicId}`, hasSecret: !!endpoint.secretEnc }
        : null,
    };
  },
});

workspaceRoute('PATCH', '/workflows/:id', 'editor', {
  body: z.strictObject({ name: name.optional(), description: description.optional() }),
  handler: async ({ workspaceId, params, body }) => {
    const updated = await db()
      .update(workflows)
      .set({ ...body, updatedAt: new Date() })
      .where(and(eq(workflows.id, params.id!), eq(workflows.workspaceId, workspaceId)))
      .returning({ id: workflows.id });
    if (!updated.length) throw notFound('Workflow');
  },
});

workspaceRoute('PUT', '/workflows/:id/definition', 'editor', {
  maxBytes: LIMITS.definitionBytes,
  body: z.strictObject({ baseVersion: z.number().int().positive(), definition: definitionSchema }),
  handler: ({ workspaceId, user, params, body }) =>
    saveDefinition({ workspaceId, id: params.id!, userId: user.id, ...body }),
});

workspaceRoute('DELETE', '/workflows/:id', 'editor', {
  handler: async ({ workspaceId, user, params }) =>
    db().transaction(async (tx) => {
      const [deleted] = await tx
        .delete(workflows)
        .where(and(eq(workflows.id, params.id!), eq(workflows.workspaceId, workspaceId)))
        .returning({ name: workflows.name });
      if (!deleted) throw notFound('Workflow');
      await audit(tx, {
        workspaceId,
        actorId: user.id,
        action: 'workflow.deleted',
        targetId: params.id,
        detail: deleted.name,
      });
    }),
});

workspaceRoute('POST', '/workflows/:id/duplicate', 'editor', {
  handler: async ({ workspaceId, user, params }) => {
    const source = await getWorkflow(db(), { workspaceId, id: params.id! });
    const { definition } = await getVersion(db(), source.id, source.version);
    const copy = await createWorkflow({
      workspaceId,
      userId: user.id,
      name: `${source.name.slice(0, 110)} (copy)`,
      description: source.description,
      definition,
      source: 'copy',
    });
    return { id: copy.id };
  },
});

workspaceRoute('POST', '/workflows/:id/enabled', 'editor', {
  body: z.strictObject({ enabled: z.boolean() }),
  handler: ({ workspaceId, user, params, body }) =>
    setEnabled({ workspaceId, id: params.id!, userId: user.id, enabled: body.enabled }),
});

workspaceRoute('POST', '/workflows/:id/run', 'editor', {
  maxBytes: 256 * 1024,
  body: z.strictObject({
    input: z.json().optional(),
    /** Generated once per click, so a repeated request does not start a second run. */
    requestId: z.uuid(),
  }),
  handler: async ({ workspaceId, user, params, body }) => {
    await rateLimit(`run:${workspaceId}`, 120, 60);
    const workflow = await getWorkflow(db(), { workspaceId, id: params.id! });
    const { definition } = await getVersion(db(), workflow.id, workflow.version);
    const issues = await checkRunnable(db(), workspaceId, definition);
    if (issues.length)
      throw new ApiError(422, 'INVALID_WORKFLOW', `This workflow cannot run yet: ${issues[0]!.message}`, {
        issues,
      });
    const trigger = definition.nodes.find((n) => n.type.startsWith('trigger.'))!;
    const sample = String(trigger.config.sampleInput ?? '').trim();
    const input = body.input ?? (sample ? JSON.parse(sample) : {});
    // Same shape as the real trigger, so references work in a test run too.
    const payload =
      trigger.type === 'trigger.webhook'
        ? { body: input, query: {}, headers: {} }
        : trigger.type === 'trigger.schedule'
          ? { scheduledFor: new Date().toISOString() }
          : { body: input };
    return enqueueExecution(db(), {
      workspaceId,
      workflowId: workflow.id,
      version: workflow.version,
      trigger: 'manual',
      payload,
      dedupeKey: `manual:${body.requestId}`,
      createdBy: user.id,
    });
  },
});

workspaceRoute('GET', '/workflows/:id/versions', 'viewer', {
  handler: async ({ workspaceId, params }) => {
    const workflow = await getWorkflow(db(), { workspaceId, id: params.id! });
    const versions = await db()
      .select({
        version: workflowVersions.version,
        createdAt: workflowVersions.createdAt,
        author: users.name,
      })
      .from(workflowVersions)
      .leftJoin(users, eq(users.id, workflowVersions.createdBy))
      .where(eq(workflowVersions.workflowId, workflow.id))
      .orderBy(desc(workflowVersions.version))
      .limit(100);
    return { versions, current: workflow.version };
  },
});

workspaceRoute('POST', '/workflows/:id/restore', 'editor', {
  body: z.strictObject({ version: z.number().int().positive(), baseVersion: z.number().int().positive() }),
  handler: async ({ workspaceId, user, params, body }) => {
    const workflow = await getWorkflow(db(), { workspaceId, id: params.id! });
    const { definition } = await getVersion(db(), workflow.id, body.version);
    return saveDefinition({
      workspaceId,
      id: workflow.id,
      userId: user.id,
      baseVersion: body.baseVersion,
      definition,
    });
  },
});

workspaceRoute('POST', '/workflows/:id/webhook-secret', 'editor', {
  handler: async ({ workspaceId, user, params }) => {
    const workflow = await getWorkflow(db(), { workspaceId, id: params.id! });
    const secret = `whsec_${randomToken()}`;
    const updated = await db()
      .update(webhookEndpoints)
      .set({ secretEnc: encrypt(secret, webhookPurpose(workflow.id)), rotatedAt: new Date() })
      .where(eq(webhookEndpoints.workflowId, workflow.id))
      .returning({ id: webhookEndpoints.workflowId });
    if (!updated.length)
      throw new ApiError(409, 'NO_WEBHOOK', 'Save the workflow with a webhook trigger first.');
    await audit(db(), {
      workspaceId,
      actorId: user.id,
      action: 'webhook.secret_rotated',
      targetId: workflow.id,
      detail: workflow.name,
    });
    // The only response that ever contains the secret.
    return { secret };
  },
});
