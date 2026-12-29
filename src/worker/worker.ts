import { randomUUID } from 'node:crypto';
import { lt, sql } from 'drizzle-orm';
import { db } from '@/server/db';
import {
  auditEvents,
  executions,
  notifications,
  rateLimits,
  sessions,
  workerHeartbeats,
  workspaceInvitations,
} from '@/server/db/schema';
import { runDueSchedules } from '@/server/engine/scheduler';
import { recoverLostExecutions, RunAborted, runExecution } from '@/server/engine/run';
import { env } from '@/server/env';
import { log } from '@/server/log';

const LEASE_SECONDS = 30;

/** Takes the next due run, respecting the per-workspace limit. */
export async function claimExecution(): Promise<{ id: string; lockToken: string } | null> {
  const lockToken = randomUUID();
  return db().transaction(async (tx) => {
    // One claim at a time, so that the running count below is exact across workers.
    await tx.execute(sql`select pg_advisory_xact_lock(727274002)`);
    const claimed = await tx.execute<{ id: string }>(sql`
      update executions set
        status = 'running',
        lock_token = ${lockToken},
        lease_expires_at = now() + make_interval(secs => ${LEASE_SECONDS}),
        started_at = coalesce(started_at, now())
      where id = (
        select e.id from executions e
        where e.status = 'queued' and e.run_at <= now()
          and (select count(*) from executions r where r.workspace_id = e.workspace_id and r.status = 'running')
            < ${env().workspaceConcurrency}
        order by e.run_at limit 1 for update skip locked)
      returning id`);
    const row = claimed.rows[0];
    return row ? { id: row.id, lockToken } : null;
  });
}

export async function cleanUp() {
  await db()
    .delete(executions)
    .where(sql`finished_at < now() - make_interval(days => ${env().retentionDays})`);
  await db()
    .delete(notifications)
    .where(sql`created_at < now() - interval '90 days'`);
  await db()
    .delete(auditEvents)
    .where(sql`created_at < now() - interval '365 days'`);
  await db().delete(sessions).where(lt(sessions.expiresAt, new Date()));
  await db().delete(rateLimits).where(lt(rateLimits.expiresAt, new Date()));
  await db().delete(workspaceInvitations).where(lt(workspaceInvitations.expiresAt, new Date()));
  await db()
    .delete(workerHeartbeats)
    .where(sql`last_seen_at < now() - interval '1 day'`);
}

export class Worker {
  readonly id = `worker-${randomUUID().slice(0, 8)}`;
  private running = new Map<string, { lockToken: string; abort: AbortController; done: Promise<void> }>();
  private stopping = false;
  private timers: NodeJS.Timeout[] = [];
  private wake?: () => void;
  private loop?: Promise<void>;

  start() {
    this.every(2_000, () => this.renewLeases());
    this.every(5_000, () => this.maintain());
    this.every(60 * 60_000, () => cleanUp());
    this.loop = this.claimLoop();
    log.info('Worker started', { workerId: this.id, concurrency: env().workerConcurrency });
  }

  /** Stops claiming, gives active runs time to finish, then hands the rest back to the queue. */
  async stop(graceMs = 15_000) {
    this.stopping = true;
    this.wake?.();
    await this.loop;
    const active = [...this.running.values()];
    await Promise.race([
      Promise.all(active.map((r) => r.done)),
      new Promise((r) => setTimeout(r, graceMs).unref()),
    ]);
    for (const run of this.running.values()) run.abort.abort(new RunAborted('shutdown'));
    await Promise.all([...this.running.values()].map((r) => r.done));
    for (const timer of this.timers) clearInterval(timer);
    await db()
      .delete(workerHeartbeats)
      .where(sql`worker_id = ${this.id}`);
    log.info('Worker stopped', { workerId: this.id });
  }

  private every(ms: number, job: () => Promise<unknown>) {
    let busy = false;
    const run = async () => {
      if (busy) return;
      busy = true;
      try {
        await job();
      } catch (error) {
        log.error('Background job failed', error);
      } finally {
        busy = false;
      }
    };
    void run();
    this.timers.push(setInterval(run, ms));
  }

  private async claimLoop() {
    while (!this.stopping) {
      let claimed = null;
      try {
        if (this.running.size < env().workerConcurrency) claimed = await claimExecution();
      } catch (error) {
        log.error('Could not read the queue', error);
      }
      if (claimed) this.launch(claimed);
      else
        await new Promise<void>((resolve) => {
          this.wake = resolve;
          setTimeout(resolve, 1_000);
        });
    }
  }

  private launch({ id, lockToken }: { id: string; lockToken: string }) {
    const abort = new AbortController();
    const done = runExecution(id, lockToken, abort.signal)
      .then((result) => log.info('Run processed', { executionId: id, result }))
      // The lease runs out and the run is recovered by any worker.
      .catch((error) => log.error('Run crashed', error, { executionId: id }))
      .finally(() => {
        this.running.delete(id);
        this.wake?.();
      });
    this.running.set(id, { lockToken, abort, done });
  }

  private async renewLeases() {
    await db().execute(sql`
      insert into worker_heartbeats (worker_id) values (${this.id})
      on conflict (worker_id) do update set last_seen_at = now()`);
    for (const [id, run] of this.running) {
      const result = await db().execute<{ cancel_requested: boolean }>(sql`
        update executions set lease_expires_at = now() + make_interval(secs => ${LEASE_SECONDS})
        where id = ${id} and lock_token = ${run.lockToken} returning cancel_requested`);
      const row = result.rows[0];
      if (row?.cancel_requested) run.abort.abort(new RunAborted('cancelled'));
      else if (!row && this.running.has(id)) run.abort.abort(new RunAborted('lease-lost'));
    }
  }

  private async maintain() {
    await recoverLostExecutions();
    if (!this.stopping) await runDueSchedules();
  }
}
