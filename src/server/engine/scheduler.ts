import { asc, eq, lte } from 'drizzle-orm';
import { nextCronRun } from '@/lib/workflow/nodes';
import { db } from '../db';
import { workflows, workflowSchedules } from '../db/schema';
import { log } from '../log';
import { enqueueExecution } from './enqueue';

/**
 * Starts every workflow that is due. Each schedule is handled in its own transaction:
 * the run and the next date are saved together, so a tick is neither lost nor doubled.
 * After downtime a workflow runs once, not once per missed tick.
 */
export async function runDueSchedules(now = new Date()): Promise<number> {
  let started = 0;
  for (let i = 0; i < 100; i++) {
    const handled = await db().transaction(async (tx) => {
      const [due] = await tx
        .select()
        .from(workflowSchedules)
        .where(lte(workflowSchedules.nextRunAt, now))
        .orderBy(asc(workflowSchedules.nextRunAt))
        .limit(1)
        .for('update', { skipLocked: true });
      if (!due) return false;
      const [workflow] = await tx.select().from(workflows).where(eq(workflows.id, due.workflowId));
      const next = workflow?.enabled ? nextCronRun(due.cron, due.timezone, now) : null;
      if (next)
        await tx
          .update(workflowSchedules)
          .set({ nextRunAt: next })
          .where(eq(workflowSchedules.workflowId, due.workflowId));
      else await tx.delete(workflowSchedules).where(eq(workflowSchedules.workflowId, due.workflowId));
      if (workflow?.enabled) {
        const scheduledFor = due.nextRunAt.toISOString();
        try {
          await enqueueExecution(tx, {
            workspaceId: workflow.workspaceId,
            workflowId: workflow.id,
            version: workflow.version,
            trigger: 'schedule',
            payload: { scheduledFor },
            dedupeKey: `schedule:${scheduledFor}`,
          });
          started++;
        } catch (error) {
          // A full queue skips this tick. The check runs before any write, so the transaction stays valid.
          log.warn('Scheduled run skipped', { workflowId: workflow.id, reason: (error as Error).message });
        }
      }
      return true;
    });
    if (!handled) break;
  }
  return started;
}
