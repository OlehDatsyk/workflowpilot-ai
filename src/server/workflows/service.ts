import { and, count, eq, inArray, lt, notExists } from 'drizzle-orm';
import { isTrigger, nextCronRun } from '@/lib/workflow/nodes';
import type { WorkflowDefinition } from '@/lib/workflow/types';
import { findInlineSecrets, validateWorkflow, type Issue } from '@/lib/workflow/validate';
import { ApiError, notFound } from '../api/errors';
import { audit } from '../auth/access';
import { db, type Conn, type Tx } from '../db';
import {
  executions,
  integrations,
  webhookEndpoints,
  workflows,
  workflowSchedules,
  workflowVersions,
} from '../db/schema';
import { randomToken } from '../security/crypto';
import { insertDefinition, loadDefinition } from './definition';

const KEEP_VERSIONS = 50;
type Ref = { workspaceId: string; id: string };

export async function getWorkflow(conn: Conn, ref: Ref) {
  const [row] = await conn
    .select()
    .from(workflows)
    .where(and(eq(workflows.id, ref.id), eq(workflows.workspaceId, ref.workspaceId)));
  if (!row) throw notFound('Workflow');
  return row;
}

async function lockWorkflow(tx: Tx, ref: Ref) {
  const [row] = await tx
    .select()
    .from(workflows)
    .where(and(eq(workflows.id, ref.id), eq(workflows.workspaceId, ref.workspaceId)))
    .for('update');
  if (!row) throw notFound('Workflow');
  return row;
}

export async function getVersion(conn: Conn, workflowId: string, version: number) {
  const [row] = await conn
    .select()
    .from(workflowVersions)
    .where(and(eq(workflowVersions.workflowId, workflowId), eq(workflowVersions.version, version)));
  if (!row) throw notFound('Version');
  return { ...row, definition: await loadDefinition(conn, row.id) };
}

function assertStorable(def: WorkflowDefinition) {
  const secrets = findInlineSecrets(def);
  if (secrets.length) throw new ApiError(422, 'INLINE_SECRET', secrets[0]!.message, { issues: secrets });
  // The database needs unique IDs and existing endpoints; anything else may be saved as a draft.
  const ids = new Set(def.nodes.map((n) => n.id));
  const edgeIds = new Set(def.edges.map((e) => e.id));
  if (
    ids.size !== def.nodes.length ||
    edgeIds.size !== def.edges.length ||
    def.edges.some((e) => !ids.has(e.source) || !ids.has(e.target)) ||
    def.nodes.some((n) => JSON.stringify(n.config).length > 32 * 1024)
  )
    throw new ApiError(
      422,
      'INVALID_GRAPH',
      'The workflow contains duplicate steps, broken connections or oversized settings.',
      {
        issues: validateWorkflow(def),
      },
    );
}

/** Structure plus the checks that need the database: selected integrations must exist in this workspace. */
export async function checkRunnable(
  conn: Conn,
  workspaceId: string,
  def: WorkflowDefinition,
): Promise<Issue[]> {
  const issues = validateWorkflow(def);
  const used = def.nodes.filter((n) => typeof n.config.integrationId === 'string' && n.config.integrationId);
  const ids = [...new Set(used.map((n) => String(n.config.integrationId)))].filter((id) =>
    /^[0-9a-f-]{36}$/i.test(id),
  );
  if (ids.length) {
    const rows = await conn
      .select({ id: integrations.id, type: integrations.type })
      .from(integrations)
      .where(and(eq(integrations.workspaceId, workspaceId), inArray(integrations.id, ids)));
    const types = new Map(rows.map((r) => [r.id, r.type]));
    const fits: Record<string, string[]> = {
      'action.http': ['http'],
      'action.email': ['smtp', 'resend'],
      'action.ai': ['openai', 'anthropic', 'gemini'],
    };
    for (const node of used)
      if (!fits[node.type]?.includes(types.get(String(node.config.integrationId)) ?? ''))
        issues.push({
          nodeId: node.id,
          field: 'integrationId',
          message: `The integration selected in "${node.label}" does not exist in this workspace.`,
        });
  }
  return issues;
}

const invalid = (issues: Issue[], message: string) =>
  new ApiError(422, 'INVALID_WORKFLOW', message, { issues });

/** Keeps the schedule and webhook rows in step with the live version. */
async function syncTrigger(tx: Tx, workflowId: string, enabled: boolean, def: WorkflowDefinition) {
  const trigger = def.nodes.find((n) => isTrigger(n.type));
  if (enabled && trigger?.type === 'trigger.schedule') {
    const { cron, timezone } = trigger.config as { cron: string; timezone: string };
    const nextRunAt = nextCronRun(cron, timezone)!;
    await tx
      .insert(workflowSchedules)
      .values({ workflowId, cron, timezone, nextRunAt })
      .onConflictDoUpdate({ target: workflowSchedules.workflowId, set: { cron, timezone, nextRunAt } });
  } else await tx.delete(workflowSchedules).where(eq(workflowSchedules.workflowId, workflowId));
  if (trigger?.type === 'trigger.webhook')
    await tx
      .insert(webhookEndpoints)
      .values({ workflowId, publicId: randomToken(24) })
      .onConflictDoNothing();
}

export async function createWorkflow(input: {
  workspaceId: string;
  userId: string;
  name: string;
  description: string;
  definition: WorkflowDefinition;
  source: string;
}) {
  assertStorable(input.definition);
  return db().transaction(async (tx) => {
    const [{ n } = { n: 0 }] = await tx
      .select({ n: count() })
      .from(workflows)
      .where(eq(workflows.workspaceId, input.workspaceId));
    if (n >= 500) throw new ApiError(409, 'LIMIT', 'A workspace can hold at most 500 workflows.');
    const [workflow] = await tx
      .insert(workflows)
      .values({
        workspaceId: input.workspaceId,
        name: input.name,
        description: input.description,
        createdBy: input.userId,
      })
      .returning();
    const [version] = await tx
      .insert(workflowVersions)
      .values({ workflowId: workflow!.id, version: 1, createdBy: input.userId })
      .returning();
    await insertDefinition(tx, version!.id, input.definition);
    // Always starts disabled, whatever the source.
    await syncTrigger(tx, workflow!.id, false, input.definition);
    await audit(tx, {
      workspaceId: input.workspaceId,
      actorId: input.userId,
      action: 'workflow.created',
      targetId: workflow!.id,
      detail: `${input.name} (${input.source})`,
    });
    return workflow!;
  });
}

/** Every save adds a version. `baseVersion` must be the live one, so nobody's changes are overwritten unseen. */
export async function saveDefinition(
  input: Ref & { userId: string; baseVersion: number; definition: WorkflowDefinition },
) {
  assertStorable(input.definition);
  return db().transaction(async (tx) => {
    const workflow = await lockWorkflow(tx, input);
    if (workflow.version !== input.baseVersion)
      throw new ApiError(
        409,
        'VERSION_CONFLICT',
        'Someone else saved this workflow after you opened it. Reload to see their version; your changes are still in this editor.',
        {
          currentVersion: workflow.version,
        },
      );
    const issues = await checkRunnable(tx, input.workspaceId, input.definition);
    if (workflow.enabled && issues.length)
      throw invalid(
        issues,
        'This workflow is on, so it can only be saved without errors. Fix them, or turn it off first.',
      );
    const version = workflow.version + 1;
    const [row] = await tx
      .insert(workflowVersions)
      .values({ workflowId: workflow.id, version, createdBy: input.userId })
      .returning();
    await insertDefinition(tx, row!.id, input.definition);
    await tx.update(workflows).set({ version, updatedAt: new Date() }).where(eq(workflows.id, workflow.id));
    await syncTrigger(tx, workflow.id, workflow.enabled, input.definition);
    await tx
      .delete(workflowVersions)
      .where(
        and(
          eq(workflowVersions.workflowId, workflow.id),
          lt(workflowVersions.version, version - KEEP_VERSIONS),
          notExists(
            tx
              .select({ id: executions.id })
              .from(executions)
              .where(eq(executions.versionId, workflowVersions.id)),
          ),
        ),
      );
    await audit(tx, {
      workspaceId: input.workspaceId,
      actorId: input.userId,
      action: 'workflow.saved',
      targetId: workflow.id,
      detail: `${workflow.name}, version ${version}`,
    });
    return { version, issues };
  });
}

export async function setEnabled(ref: Ref & { userId: string; enabled: boolean }) {
  return db().transaction(async (tx) => {
    const workflow = await lockWorkflow(tx, ref);
    const { definition } = await getVersion(tx, workflow.id, workflow.version);
    if (ref.enabled) {
      const issues = await checkRunnable(tx, ref.workspaceId, definition);
      if (issues.length)
        throw invalid(issues, `This workflow cannot be turned on yet: ${issues[0]!.message}`);
      const trigger = definition.nodes.find((n) => n.type === 'trigger.webhook');
      if (trigger && trigger.config.requireSignature !== false) {
        const [endpoint] = await tx
          .select()
          .from(webhookEndpoints)
          .where(eq(webhookEndpoints.workflowId, workflow.id));
        if (!endpoint?.secretEnc)
          throw invalid(
            [{ nodeId: trigger.id, message: 'Create a signing secret for this webhook first.' }],
            'Create a signing secret in the webhook step before turning this workflow on.',
          );
      }
    }
    await tx
      .update(workflows)
      .set({ enabled: ref.enabled, updatedAt: new Date() })
      .where(eq(workflows.id, workflow.id));
    await syncTrigger(tx, workflow.id, ref.enabled, definition);
    await audit(tx, {
      workspaceId: ref.workspaceId,
      actorId: ref.userId,
      action: ref.enabled ? 'workflow.enabled' : 'workflow.disabled',
      targetId: workflow.id,
      detail: workflow.name,
    });
  });
}
