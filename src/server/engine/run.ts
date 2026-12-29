import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { configSchemas, handlesFor, isTrigger } from '@/lib/workflow/nodes';
import type { Handle, NodeType, WorkflowDefinition, WorkflowNode } from '@/lib/workflow/types';
import { topologicalOrder, validateWorkflow } from '@/lib/workflow/validate';
import { db, type Tx } from '../db';
import { executionLogs, executions, executionSteps, workflows } from '../db/schema';
import { log } from '../log';
import { decryptJson, encryptJson } from '../security/crypto';
import { redact, redactText } from '../security/redact';
import { loadDefinition } from '../workflows/definition';
import { describeError, executeNode, isReplaySafe, StepError, type StepResult } from './actions';
import { executionPurpose } from './enqueue';

export const ENGINE = {
  maxStepOutputBytes: 1024 * 1024,
  maxTotalOutputBytes: 8 * 1024 * 1024,
  maxViewBytes: 64 * 1024,
  maxDurationMs: 30 * 60_000,
  maxRetryDelayMs: 5 * 60_000,
};

export type AbortReason = 'cancelled' | 'shutdown' | 'lease-lost';
export class RunAborted extends Error {
  constructor(public reason: AbortReason) {
    super(`Run aborted: ${reason}`);
    this.name = 'RunAborted';
  }
}

type StepRow = typeof executionSteps.$inferSelect;
type FinalStatus = 'succeeded' | 'completed_with_errors' | 'failed' | 'cancelled';
export type RunResult = FinalStatus | 'requeued' | 'released';

const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value ?? null));
function view(value: unknown, secrets: string[]): unknown {
  const clean = redact(value, secrets);
  const json = JSON.stringify(clean ?? null);
  if (Buffer.byteLength(json) <= ENGINE.maxViewBytes) return clean ?? null;
  return { truncated: true, preview: json.slice(0, 8000) };
}

/**
 * Runs one claimed execution until it ends or has to wait for a retry.
 *
 * Progress is saved after every step, so a run continues where it stopped after a
 * crash or restart. Every write checks the lock token: a worker that lost its
 * lease cannot change a run that another worker has taken over.
 */
export async function runExecution(
  executionId: string,
  lockToken: string,
  signal: AbortSignal,
): Promise<RunResult> {
  const [execution] = await db()
    .select()
    .from(executions)
    .where(and(eq(executions.id, executionId), eq(executions.lockToken, lockToken)));
  if (!execution) return 'released';
  const purpose = executionPurpose(execution.workspaceId);

  async function fenced<T>(write: (tx: Tx) => Promise<T>): Promise<T> {
    return db().transaction(async (tx) => {
      const held = await tx
        .select({ id: executions.id })
        .from(executions)
        .where(and(eq(executions.id, executionId), eq(executions.lockToken, lockToken)))
        .for('update');
      if (!held.length) throw new RunAborted('lease-lost');
      return write(tx);
    });
  }
  const addLog = (
    tx: Tx,
    level: 'info' | 'success' | 'warning' | 'error',
    message: string,
    nodeKey?: string,
  ) =>
    tx
      .insert(executionLogs)
      .values({ executionId, nodeKey, level, message: redactText(message).slice(0, 2000) });

  async function finish(
    status: FinalStatus,
    error?: { code: string; message: string },
  ): Promise<FinalStatus> {
    await fenced(async (tx) => {
      await tx
        .update(executionSteps)
        .set({ status: 'cancelled', finishedAt: new Date(), nextAttemptAt: null })
        .where(
          and(
            eq(executionSteps.executionId, executionId),
            inArray(executionSteps.status, ['running', 'retrying']),
          ),
        );
      // Full step data is only needed while the run is in progress.
      await tx
        .update(executionSteps)
        .set({ outputEnc: null })
        .where(eq(executionSteps.executionId, executionId));
      await tx
        .update(executions)
        .set({
          status,
          finishedAt: new Date(),
          lockToken: null,
          leaseExpiresAt: null,
          errorCode: error?.code ?? null,
          errorMessage: error ? redactText(error.message).slice(0, 2000) : null,
        })
        .where(eq(executions.id, executionId));
      const text = {
        succeeded: 'Run succeeded.',
        completed_with_errors: 'Run finished, but at least one step failed and was handled.',
        failed: `Run failed: ${error?.message ?? 'unknown reason'}`,
        cancelled: 'Run cancelled.',
      }[status];
      const level = (
        {
          succeeded: 'success',
          completed_with_errors: 'warning',
          failed: 'error',
          cancelled: 'warning',
        } as const
      )[status];
      await addLog(tx, level, text);
    });
    return status;
  }

  try {
    const [workflow] = await db()
      .select({ id: workflows.id, name: workflows.name })
      .from(workflows)
      .where(and(eq(workflows.id, execution.workflowId), eq(workflows.workspaceId, execution.workspaceId)));
    const definition: WorkflowDefinition = await loadDefinition(db(), execution.versionId);
    // Stored definitions are checked again: the rules may be stricter than when it was saved.
    const issues = validateWorkflow(definition);
    if (!workflow || issues.length)
      return await finish('failed', {
        code: 'INVALID_WORKFLOW',
        message: issues[0]?.message ?? 'The workflow no longer exists.',
      });

    const deadline = (execution.startedAt ?? new Date()).getTime() + ENGINE.maxDurationMs;
    const { order } = topologicalOrder(definition);
    const steps = new Map<string, StepRow>();
    const outputs: Record<string, unknown> = {};
    let totalBytes = 0;
    for (const row of await db()
      .select()
      .from(executionSteps)
      .where(eq(executionSteps.executionId, executionId))
      .orderBy(asc(executionSteps.position))) {
      steps.set(row.nodeKey, row);
      if (row.outputEnc) {
        outputs[row.nodeKey] = decryptJson(row.outputEnc, purpose);
        totalBytes += sizeOf(outputs[row.nodeKey]);
      }
    }
    const trigger = decryptJson<Record<string, unknown>>(execution.inputEnc, purpose);
    const scope = {
      trigger,
      steps: outputs,
      workflow: { id: workflow.id, name: workflow.name },
      execution: {
        id: executionId,
        trigger: execution.trigger,
        startedAt: (execution.startedAt ?? new Date()).toISOString(),
      },
    };

    const save = async (
      node: WorkflowNode,
      position: number,
      values: Partial<StepRow>,
      entry?: Parameters<typeof addLog>[1],
      message?: string,
    ) => {
      const base = { executionId, nodeKey: node.id, type: node.type, label: node.label, position };
      const [row] = await fenced(async (tx) => {
        const rows = await tx
          .insert(executionSteps)
          .values({ ...base, status: 'running', ...values })
          .onConflictDoUpdate({
            target: [executionSteps.executionId, executionSteps.nodeKey],
            set: { ...base, ...values },
          })
          .returning();
        if (entry && message) await addLog(tx, entry, message, node.id);
        return rows;
      });
      steps.set(node.id, row!);
      return row!;
    };

    for (const [position, node] of order.entries()) {
      if (signal.aborted) throw signal.reason;
      const existing = steps.get(node.id);
      if (existing && ['succeeded', 'failed', 'skipped', 'cancelled'].includes(existing.status)) continue;

      if (isTrigger(node.type)) {
        await save(
          node,
          position,
          {
            status: 'succeeded',
            attempts: 1,
            handles: ['out'],
            outputEnc: encryptJson(trigger, purpose),
            outputView: view(trigger, []),
            startedAt: new Date(),
            finishedAt: new Date(),
          },
          'info',
          `Started by ${execution.trigger} trigger.`,
        );
        outputs[node.id] = trigger;
        continue;
      }

      // Order is topological, so every step before this one is settled. It runs if any path reaches it.
      const reached = definition.edges.some(
        (edge) => edge.target === node.id && steps.get(edge.source)?.handles.includes(edge.sourceHandle),
      );
      if (!reached) {
        await save(
          node,
          position,
          { status: 'skipped', finishedAt: new Date() },
          'info',
          'Skipped: no path led here.',
        );
        continue;
      }

      const config = configSchemas[node.type].parse(node.config) as Record<string, unknown>;
      const maxAttempts = 1 + Number(config.retries ?? 0);
      const secrets: string[] = [];
      let inputView: unknown = null;
      let result: StepResult | undefined;
      let failure: ReturnType<typeof describeError> | undefined;
      let attempt = existing?.attempts ?? 0;
      const startedAt = existing?.startedAt ?? new Date();

      if (existing?.status === 'running' && !isReplaySafe(node.type, config)) {
        inputView = existing.inputView;
        failure = {
          code: 'INTERRUPTED',
          message:
            'The worker stopped during this step, so its outcome is unknown. It was not repeated, to avoid doing it twice.',
          retryable: false,
        };
      } else {
        if (existing?.nextAttemptAt && existing.nextAttemptAt > new Date())
          return await requeue(existing.nextAttemptAt);
        attempt++;
        await save(
          node,
          position,
          { status: 'running', attempts: attempt, startedAt, nextAttemptAt: null },
          'info',
          `Attempt ${attempt} of ${maxAttempts} started.`,
        );
        const timeoutMs = Math.min(
          Number(config.timeoutSeconds ?? 30) * 1000,
          Math.max(1, deadline - Date.now()),
        );
        const timer = new AbortController();
        const timeout = setTimeout(
          () =>
            timer.abort(
              node.type === 'action.email'
                ? new StepError(
                    'EMAIL_UNCERTAIN',
                    'Sending took too long. The message may have been delivered, so it was not sent again.',
                  )
                : new StepError(
                    'TIMEOUT',
                    `The step did not finish within ${Math.round(timeoutMs / 1000)} seconds.`,
                    true,
                  ),
            ),
          timeoutMs,
        );
        const stepSignal = AbortSignal.any([signal, timer.signal]);
        try {
          if (Date.now() >= deadline)
            throw new StepError('RUN_TIMEOUT', 'The run reached its 30 minute limit.');
          result = await raceAbort(
            executeNode(node.type as Exclude<NodeType, `trigger.${string}`>, config, {
              workspaceId: execution.workspaceId,
              executionId,
              nodeKey: node.id,
              depth: execution.depth,
              scope,
              signal: stepSignal,
              timeoutMs,
              setInput: (value) => (inputView = value),
              addSecret: (value) => value && secrets.push(value),
            }),
            stepSignal,
          );
          const bytes = sizeOf(result.output);
          if (bytes > ENGINE.maxStepOutputBytes)
            throw new StepError('OUTPUT_TOO_LARGE', 'This step produced more than 1 MB of data.');
          if (totalBytes + bytes > ENGINE.maxTotalOutputBytes)
            throw new StepError('RUN_TOO_LARGE', 'This run produced more than 8 MB of data.');
          totalBytes += bytes;
        } catch (error) {
          if (signal.aborted) throw signal.reason;
          result = undefined;
          failure = describeError(error);
          if (failure.code === 'INTERNAL')
            log.error('Step failed unexpectedly', error, { executionId, node: node.id });
        } finally {
          clearTimeout(timeout);
        }
      }

      if (result) {
        outputs[node.id] = result.output;
        await save(
          node,
          position,
          {
            status: 'succeeded',
            handles: result.handles ?? handlesFor(node.type, config).filter((h) => h !== 'error'),
            inputView: view(inputView, secrets),
            outputEnc: encryptJson(result.output, purpose),
            outputView: view(result.output, secrets),
            errorCode: null,
            errorMessage: null,
            finishedAt: new Date(),
          },
          'success',
          'Step succeeded.',
        );
        if (result.stop) {
          for (const [i, rest] of order.entries())
            if (!steps.has(rest.id)) await save(rest, i, { status: 'skipped', finishedAt: new Date() });
          if (result.stop.failed)
            return await finish('failed', {
              code: 'STOPPED',
              message: result.stop.message || 'The workflow ended itself as a failure.',
            });
          break;
        }
        continue;
      }

      const { code, retryable } = failure!;
      const message = redactText(failure!.message, secrets).slice(0, 2000);
      if (retryable && attempt < maxAttempts) {
        const delay = Math.min(
          Number(config.retryDelaySeconds) * 1000 * 2 ** (attempt - 1),
          ENGINE.maxRetryDelayMs,
        );
        const nextAttemptAt = new Date(Date.now() + delay);
        await save(
          node,
          position,
          {
            status: 'retrying',
            nextAttemptAt,
            inputView: view(inputView, secrets),
            errorCode: code,
            errorMessage: message,
          },
          'warning',
          `Attempt ${attempt} failed: ${message} Trying again in ${Math.ceil(delay / 1000)} s.`,
        );
        return await requeue(nextAttemptAt);
      }
      const onError = (config.onError as string | undefined) ?? 'fail';
      const handles: Handle[] = onError === 'continue' ? ['out'] : onError === 'branch' ? ['error'] : [];
      const output = { error: { code, message } };
      outputs[node.id] = output;
      await save(
        node,
        position,
        {
          status: 'failed',
          attempts: attempt,
          handles,
          inputView: view(inputView, secrets),
          outputEnc: encryptJson(output, purpose),
          outputView: output,
          errorCode: code,
          errorMessage: message,
          nextAttemptAt: null,
          startedAt,
          finishedAt: new Date(),
        },
        'error',
        message,
      );
      if (onError === 'fail') {
        for (const [i, rest] of order.entries())
          if (!steps.has(rest.id)) await save(rest, i, { status: 'skipped', finishedAt: new Date() });
        return await finish('failed', { code, message: `${node.label}: ${message}` });
      }
    }
    const handled = [...steps.values()].some((s) => s.status === 'failed');
    return await finish(handled ? 'completed_with_errors' : 'succeeded');
  } catch (error) {
    if (error instanceof RunAborted) {
      if (error.reason === 'cancelled') return finish('cancelled').catch(() => 'released' as const);
      if (error.reason === 'shutdown') {
        // Hand the run back. A step left as "running" is treated as interrupted by the next worker.
        await db()
          .update(executions)
          .set({ status: 'queued', lockToken: null, leaseExpiresAt: null, runAt: new Date() })
          .where(and(eq(executions.id, executionId), eq(executions.lockToken, lockToken)));
      }
      return 'released';
    }
    throw error;
  }

  async function requeue(at: Date): Promise<'requeued'> {
    await fenced((tx) =>
      tx
        .update(executions)
        .set({ status: 'queued', runAt: at, lockToken: null, leaseExpiresAt: null })
        .where(eq(executions.id, executionId)),
    );
    return 'requeued';
  }
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

/** Moves runs whose worker disappeared back to the queue, and gives up after three attempts. */
export async function recoverLostExecutions(): Promise<number> {
  const lost = await db().execute<{ id: string; status: string }>(sql`
    update executions set
      recoveries = recoveries + 1,
      lock_token = null,
      lease_expires_at = null,
      run_at = now(),
      status = (case when cancel_requested then 'cancelled' when recoveries >= 2 then 'failed' else 'queued' end)::execution_status,
      finished_at = case when cancel_requested or recoveries >= 2 then now() end,
      error_code = case when not cancel_requested and recoveries >= 2 then 'WORKER_LOST' end,
      error_message = case when not cancel_requested and recoveries >= 2
        then 'The worker stopped three times while processing this run.' end
    where id in (
      select id from executions where status = 'running' and lease_expires_at < now()
      limit 100 for update skip locked)
    returning id, status`);
  for (const { id, status } of lost.rows) {
    const ended = status !== 'queued';
    if (ended)
      await db()
        .update(executionSteps)
        .set({
          status: sql`(case when status = 'succeeded' or status = 'skipped' or status = 'failed' then status::text else ${status === 'failed' ? 'failed' : 'cancelled'} end)::step_status`,
          finishedAt: sql`coalesce(finished_at, now())`,
          outputEnc: null,
        })
        .where(eq(executionSteps.executionId, id));
    await db()
      .insert(executionLogs)
      .values({
        executionId: id,
        level: ended ? 'error' : 'warning',
        message: ended
          ? 'The worker stopped and the run was closed.'
          : 'The worker stopped. The run continues from its last saved step.',
      });
  }
  return lost.rows.length;
}
