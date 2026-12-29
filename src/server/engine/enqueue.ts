import { and, count, eq, inArray } from 'drizzle-orm';
import { ApiError } from '../api/errors';
import type { Conn } from '../db';
import { executions, workflowVersions } from '../db/schema';
import { encryptJson } from '../security/crypto';
import { redact } from '../security/redact';

const MAX_QUEUED_PER_WORKSPACE = 500;
export const executionPurpose = (workspaceId: string) => `execution:${workspaceId}`;

type Input = {
  workspaceId: string;
  workflowId: string;
  version: number;
  trigger: 'manual' | 'schedule' | 'webhook';
  payload: Record<string, unknown>;
  dedupeKey?: string;
  depth?: number;
  createdBy?: string;
};

/** Adds a run to the queue. With a known dedupeKey the existing run is returned instead. */
export async function enqueueExecution(
  conn: Conn,
  input: Input,
): Promise<{ id: string; duplicate: boolean }> {
  const [{ pending } = { pending: 0 }] = await conn
    .select({ pending: count() })
    .from(executions)
    .where(
      and(eq(executions.workspaceId, input.workspaceId), inArray(executions.status, ['queued', 'running'])),
    );
  if (pending >= MAX_QUEUED_PER_WORKSPACE)
    throw new ApiError(
      429,
      'QUEUE_FULL',
      'This workspace already has 500 runs waiting. Try again when some have finished.',
    );
  const [version] = await conn
    .select({ id: workflowVersions.id })
    .from(workflowVersions)
    .where(
      and(eq(workflowVersions.workflowId, input.workflowId), eq(workflowVersions.version, input.version)),
    );
  if (!version) throw new Error('Workflow version is missing');

  const [row] = await conn
    .insert(executions)
    .values({
      workspaceId: input.workspaceId,
      workflowId: input.workflowId,
      versionId: version.id,
      trigger: input.trigger,
      dedupeKey: input.dedupeKey,
      depth: input.depth ?? 0,
      createdBy: input.createdBy,
      inputEnc: encryptJson(input.payload, executionPurpose(input.workspaceId)),
      inputView: redact(input.payload),
    })
    .onConflictDoNothing({ target: [executions.workflowId, executions.dedupeKey] })
    .returning({ id: executions.id });
  if (row) return { id: row.id, duplicate: false };
  const [existing] = await conn
    .select({ id: executions.id })
    .from(executions)
    .where(and(eq(executions.workflowId, input.workflowId), eq(executions.dedupeKey, input.dedupeKey!)));
  return { id: existing!.id, duplicate: true };
}
