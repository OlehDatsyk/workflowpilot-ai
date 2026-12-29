import { and, asc, count, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { audit } from '../../auth/access';
import { db } from '../../db';
import {
  executionLogs,
  executions,
  executionStatus,
  executionSteps,
  notifications,
  tasks,
  workerHeartbeats,
  workflows,
  workflowVersions,
  workspaceMembers,
} from '../../db/schema';
import { enqueueExecution, executionPurpose } from '../../engine/enqueue';
import { decryptJson } from '../../security/crypto';
import { rateLimit } from '../../security/rate-limit';
import { checkRunnable, getVersion, getWorkflow } from '../../workflows/service';
import { ApiError, notFound } from '../errors';
import { machineRoute, workspaceRoute } from '../router';

const summary = {
  id: executions.id,
  workflowId: executions.workflowId,
  workflowName: workflows.name,
  trigger: executions.trigger,
  status: executions.status,
  errorMessage: executions.errorMessage,
  cancelRequested: executions.cancelRequested,
  createdAt: executions.createdAt,
  startedAt: executions.startedAt,
  finishedAt: executions.finishedAt,
};

workspaceRoute('GET', '/executions', 'viewer', {
  handler: async ({ workspaceId, url }) => {
    const query = z
      .object({
        status: z.enum(executionStatus.enumValues).optional(),
        workflow: z.uuid().optional(),
        before: z.iso.datetime({ offset: true }).optional(),
        beforeId: z.uuid().optional(),
      })
      .safeParse(Object.fromEntries(url.searchParams));
    if (!query.success) throw new ApiError(400, 'INVALID_INPUT', 'These filters are not valid.');
    const { status, workflow, before, beforeId } = query.data;
    const rows = await db()
      .select(summary)
      .from(executions)
      .innerJoin(workflows, eq(workflows.id, executions.workflowId))
      .where(
        and(
          eq(executions.workspaceId, workspaceId),
          status ? eq(executions.status, status) : undefined,
          workflow ? eq(executions.workflowId, workflow) : undefined,
          // The ID settles ties, so runs started in the same millisecond are not skipped.
          before && beforeId
            ? sql`(${executions.createdAt}, ${executions.id}) < (${before}::timestamptz, ${beforeId}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(executions.createdAt), desc(executions.id))
      .limit(51);
    return { executions: rows.slice(0, 50), more: rows.length > 50 };
  },
});

const findExecution = async (workspaceId: string, id: string) => {
  const [row] = await db()
    .select()
    .from(executions)
    .where(and(eq(executions.id, id), eq(executions.workspaceId, workspaceId)));
  if (!row) throw notFound('Run');
  return row;
};

workspaceRoute('GET', '/executions/:id', 'viewer', {
  handler: async ({ workspaceId, params }) => {
    const [row] = await db()
      .select({
        ...summary,
        errorCode: executions.errorCode,
        input: executions.inputView,
        runAt: executions.runAt,
        version: workflowVersions.version,
      })
      .from(executions)
      .innerJoin(workflows, eq(workflows.id, executions.workflowId))
      .innerJoin(workflowVersions, eq(workflowVersions.id, executions.versionId))
      .where(and(eq(executions.id, params.id!), eq(executions.workspaceId, workspaceId)));
    if (!row) throw notFound('Run');
    const steps = await db()
      .select({
        nodeKey: executionSteps.nodeKey,
        type: executionSteps.type,
        label: executionSteps.label,
        status: executionSteps.status,
        attempts: executionSteps.attempts,
        nextAttemptAt: executionSteps.nextAttemptAt,
        input: executionSteps.inputView,
        output: executionSteps.outputView,
        errorCode: executionSteps.errorCode,
        errorMessage: executionSteps.errorMessage,
        startedAt: executionSteps.startedAt,
        finishedAt: executionSteps.finishedAt,
      })
      .from(executionSteps)
      .where(eq(executionSteps.executionId, row.id))
      .orderBy(asc(executionSteps.position));
    const logs = await db()
      .select({
        id: executionLogs.id,
        nodeKey: executionLogs.nodeKey,
        level: executionLogs.level,
        message: executionLogs.message,
        createdAt: executionLogs.createdAt,
      })
      .from(executionLogs)
      .where(eq(executionLogs.executionId, row.id))
      .orderBy(asc(executionLogs.id))
      .limit(1000);
    return { execution: row, steps, logs };
  },
});

workspaceRoute('POST', '/executions/:id/cancel', 'editor', {
  handler: async ({ workspaceId, user, params }) => {
    const row = await findExecution(workspaceId, params.id!);
    // Waiting runs end at once. Active ones are stopped by their worker within a few seconds.
    const outcome = await db().transaction(async (tx) => {
      const [current] = await tx.select().from(executions).where(eq(executions.id, row.id)).for('update');
      if (current?.status === 'queued') {
        await tx
          .update(executions)
          .set({ status: 'cancelled', cancelRequested: true, finishedAt: new Date() })
          .where(eq(executions.id, row.id));
        await tx
          .update(executionSteps)
          .set({ status: 'cancelled', finishedAt: new Date(), nextAttemptAt: null })
          .where(
            and(
              eq(executionSteps.executionId, row.id),
              inArray(executionSteps.status, ['running', 'retrying']),
            ),
          );
        await tx
          .update(executionSteps)
          .set({ outputEnc: null })
          .where(eq(executionSteps.executionId, row.id));
        await tx
          .insert(executionLogs)
          .values({ executionId: row.id, level: 'warning', message: 'Run cancelled.' });
        return 'cancelled';
      }
      if (current?.status === 'running') {
        await tx.update(executions).set({ cancelRequested: true }).where(eq(executions.id, row.id));
        return 'requested';
      }
      throw new ApiError(409, 'ALREADY_FINISHED', 'This run has already finished.');
    });
    await audit(db(), { workspaceId, actorId: user.id, action: 'execution.cancelled', targetId: row.id });
    return { outcome };
  },
});

workspaceRoute('POST', '/executions/:id/rerun', 'editor', {
  body: z.strictObject({ requestId: z.uuid() }),
  handler: async ({ workspaceId, user, params, body }) => {
    await rateLimit(`run:${workspaceId}`, 120, 60);
    const row = await findExecution(workspaceId, params.id!);
    const workflow = await getWorkflow(db(), { workspaceId, id: row.workflowId });
    const { definition } = await getVersion(db(), workflow.id, workflow.version);
    const issues = await checkRunnable(db(), workspaceId, definition);
    if (issues.length)
      throw new ApiError(422, 'INVALID_WORKFLOW', `This workflow cannot run yet: ${issues[0]!.message}`, {
        issues,
      });
    return enqueueExecution(db(), {
      workspaceId,
      workflowId: workflow.id,
      version: workflow.version,
      trigger: 'manual',
      payload: decryptJson(row.inputEnc, executionPurpose(workspaceId)),
      dedupeKey: `manual:${body.requestId}`,
      createdBy: user.id,
    });
  },
});

async function workerOnline() {
  const [{ n } = { n: 0 }] = await db()
    .select({ n: count() })
    .from(workerHeartbeats)
    .where(gt(workerHeartbeats.lastSeenAt, sql`now() - interval '20 seconds'`));
  return n > 0;
}

workspaceRoute('GET', '/stats', 'viewer', {
  handler: async ({ workspaceId, url }) => {
    const days = Number(url.searchParams.get('days') ?? 7);
    if (![7, 30, 90].includes(days)) throw new ApiError(400, 'INVALID_INPUT', 'Choose 7, 30 or 90 days.');
    const since = sql`date_trunc('day', now() at time zone 'utc') at time zone 'utc' - make_interval(days => ${days - 1})`;
    const [totals, daily, perWorkflow, recent, online] = await Promise.all([
      db().execute(sql`
        select (select count(*) from workflows where workspace_id = ${workspaceId})::int as "workflows",
          (select count(*) from workflows where workspace_id = ${workspaceId} and enabled)::int as "active",
          count(*) filter (where status = 'succeeded')::int as "succeeded",
          count(*) filter (where status = 'completed_with_errors')::int as "withErrors",
          count(*) filter (where status = 'failed')::int as "failed",
          count(*) filter (where status in ('queued', 'running'))::int as "inProgress"
        from executions where workspace_id = ${workspaceId} and created_at >= ${since}`),
      db().execute(sql`
        select to_char(d.day at time zone 'utc', 'YYYY-MM-DD') as day,
          count(e.id) filter (where e.status = 'succeeded')::int as succeeded,
          count(e.id) filter (where e.status = 'completed_with_errors')::int as "withErrors",
          count(e.id) filter (where e.status = 'failed')::int as failed
        from (select day at time zone 'utc' as day from generate_series(
          (${since}) at time zone 'utc', now() at time zone 'utc', interval '1 day') as g(day)) d
        left join executions e on e.workspace_id = ${workspaceId}
          and e.created_at >= d.day and e.created_at < d.day + interval '24 hours'
        group by d.day order by d.day`),
      db().execute(sql`
        select w.id, w.name, count(*)::int as runs,
          count(*) filter (where e.status = 'succeeded')::int as succeeded,
          count(*) filter (where e.status = 'completed_with_errors')::int as "withErrors",
          count(*) filter (where e.status = 'failed')::int as failed,
          (avg(extract(epoch from e.finished_at - e.started_at)) * 1000)::float as "averageMs",
          (percentile_cont(0.95) within group (order by extract(epoch from e.finished_at - e.started_at)) * 1000)::float as "p95Ms"
        from executions e join workflows w on w.id = e.workflow_id
        where e.workspace_id = ${workspaceId} and e.created_at >= ${since} and e.finished_at is not null
        group by w.id order by runs desc limit 50`),
      db()
        .select(summary)
        .from(executions)
        .innerJoin(workflows, eq(workflows.id, executions.workflowId))
        .where(eq(executions.workspaceId, workspaceId))
        .orderBy(desc(executions.createdAt))
        .limit(8),
      workerOnline(),
    ]);
    return {
      totals: totals.rows[0],
      daily: daily.rows,
      perWorkflow: perWorkflow.rows,
      recent,
      workerOnline: online,
    };
  },
});

const taskBody = z.strictObject({
  title: z.string().trim().min(1, 'Enter a title.').max(500),
  description: z.string().max(10_000).default(''),
  status: z.enum(['open', 'in_progress', 'done']).default('open'),
});

workspaceRoute('GET', '/tasks', 'viewer', {
  handler: async ({ workspaceId }) => ({
    tasks: await db()
      .select({
        id: tasks.id,
        title: tasks.title,
        description: tasks.description,
        status: tasks.status,
        executionId: tasks.executionId,
        createdAt: tasks.createdAt,
        updatedAt: tasks.updatedAt,
      })
      .from(tasks)
      .where(eq(tasks.workspaceId, workspaceId))
      .orderBy(desc(tasks.createdAt))
      .limit(200),
  }),
});

workspaceRoute('POST', '/tasks', 'editor', {
  body: taskBody,
  handler: async ({ workspaceId, body }) => {
    const [row] = await db()
      .insert(tasks)
      .values({ workspaceId, ...body })
      .returning({ id: tasks.id });
    return row!;
  },
});

workspaceRoute('PATCH', '/tasks/:id', 'editor', {
  body: z.strictObject({
    title: taskBody.shape.title.optional(),
    description: z.string().max(10_000).optional(),
    status: z.enum(['open', 'in_progress', 'done']).optional(),
  }),
  handler: async ({ workspaceId, params, body }) => {
    const updated = await db()
      .update(tasks)
      .set({ ...body, updatedAt: new Date() })
      .where(and(eq(tasks.id, params.id!), eq(tasks.workspaceId, workspaceId)))
      .returning({ id: tasks.id });
    if (!updated.length) throw notFound('Task');
  },
});

workspaceRoute('DELETE', '/tasks/:id', 'editor', {
  handler: async ({ workspaceId, params }) => {
    const deleted = await db()
      .delete(tasks)
      .where(and(eq(tasks.id, params.id!), eq(tasks.workspaceId, workspaceId)))
      .returning({ id: tasks.id });
    if (!deleted.length) throw notFound('Task');
  },
});

const membership = (workspaceId: string, userId: string) =>
  and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId));

workspaceRoute('GET', '/notifications', 'viewer', {
  handler: async ({ workspaceId, user }) => {
    const [member] = await db()
      .select({ readAt: workspaceMembers.notificationsReadAt })
      .from(workspaceMembers)
      .where(membership(workspaceId, user.id));
    const rows = await db()
      .select({
        id: notifications.id,
        title: notifications.title,
        body: notifications.body,
        level: notifications.level,
        executionId: notifications.executionId,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .where(eq(notifications.workspaceId, workspaceId))
      .orderBy(desc(notifications.createdAt))
      .limit(100);
    const readAt = member?.readAt ?? new Date(0);
    return {
      notifications: rows.map((n) => ({ ...n, unread: n.createdAt > readAt })),
      unread: rows.filter((n) => n.createdAt > readAt).length,
    };
  },
});

workspaceRoute('POST', '/notifications/read', 'viewer', {
  handler: async ({ workspaceId, user }) => {
    await db()
      .update(workspaceMembers)
      .set({ notificationsReadAt: sql`now()` })
      .where(membership(workspaceId, user.id));
  },
});

/** Liveness and database check for load balancers. Reveals no versions, hosts or errors. */
machineRoute('GET', '/health', async () => {
  try {
    await db().execute(sql`select 1`);
    return { status: 'ok', database: 'ok', worker: (await workerOnline()) ? 'ok' : 'offline' };
  } catch {
    return Response.json({ status: 'error', database: 'unreachable' }, { status: 503 });
  }
});
