import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { TEMPLATES } from '@/lib/templates';
import { db } from '@/server/db';
import { executions, workflowSchedules } from '@/server/db/schema';
import { runDueSchedules } from '@/server/engine/scheduler';
import { signWebhook } from '@/server/security/crypto';
import { chain, Client, create, drain, result, signUp } from '../helpers/app';

const note = (title: string) =>
  chain({ start: ['trigger.manual'], note: ['action.notification', { title }] });
let user: Client;
beforeAll(async () => {
  user = await signUp();
});
const load = async (id: string) => (await user.w('GET', `/workflows/${id}`)).body;
const save = (id: string, baseVersion: number, definition: unknown) =>
  user.w('PUT', `/workflows/${id}/definition`, { baseVersion, definition });

describe('editing', () => {
  it('stores and returns exactly what was saved', async () => {
    for (const template of TEMPLATES) {
      const definition = template.create();
      const id = await create(user, definition);
      const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
      expect((await load(id)).definition).toEqual({
        nodes: definition.nodes.sort(byId),
        edges: definition.edges.sort(byId),
      });
    }
  });
  it('adds versions, detects conflicting saves and restores old versions', async () => {
    const id = await create(user, note('one'));
    expect((await save(id, 1, note('two'))).body.version).toBe(2);
    const conflict = await save(id, 1, note('lost?'));
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.currentVersion).toBe(2);
    expect(
      (await user.w('POST', `/workflows/${id}/restore`, { version: 1, baseVersion: 2 })).body.version,
    ).toBe(3);
    expect((await load(id)).definition.nodes[0].config.title).toBe('one');
    expect((await user.w('GET', `/workflows/${id}/versions`)).body.versions).toHaveLength(3);
  });
  it('lets only one of two simultaneous saves through', async () => {
    const id = await create(user, note('one'));
    const statuses = await Promise.all([save(id, 1, note('a')), save(id, 1, note('b'))]).then((r) =>
      r.map((x) => x.status),
    );
    expect(statuses.sort()).toEqual([200, 409]);
  });
  it('saves unfinished drafts with their problems, but does not run or enable them', async () => {
    const id = await create(user, note('ok'));
    const saved = await save(id, 1, note(''));
    expect(saved.status).toBe(200);
    expect(saved.body.issues[0].message).toBe('Enter a title.');
    expect((await user.w('POST', `/workflows/${id}/run`, { requestId: randomUUID() })).status).toBe(422);
    expect((await user.w('POST', `/workflows/${id}/enabled`, { enabled: true })).status).toBe(422);
  });
  it('does not let an enabled workflow be saved with errors', async () => {
    const id = await create(user, note('ok'));
    await user.w('POST', `/workflows/${id}/enabled`, { enabled: true });
    expect((await save(id, 1, note(''))).status).toBe(422);
    expect((await load(id)).workflow.version).toBe(1);
  });
  it('refuses credentials in step settings, broken graphs and unknown shapes', async () => {
    const id = await create(user, note('ok'));
    const secret = chain({
      start: ['trigger.manual'],
      call: ['action.http', { url: 'https://example.com', headers: [{ key: 'X-Api-Key', value: 'abc' }] }],
    });
    expect((await save(id, 1, secret)).body.error.code).toBe('INLINE_SECRET');
    const broken = note('x');
    broken.edges.push({ id: 'e9', source: 'start', sourceHandle: 'out', target: 'ghost' });
    expect((await save(id, 1, broken)).status).toBe(422);
    expect((await save(id, 1, { nodes: [{ id: 'a', type: 'action.shell' }], edges: [] })).status).toBe(400);
  });
  it('duplicates into a disabled copy, renames and deletes', async () => {
    const id = await create(user, note('ok'), 'Original');
    await user.w('POST', `/workflows/${id}/enabled`, { enabled: true });
    const copy = await load((await user.w('POST', `/workflows/${id}/duplicate`)).body.id);
    expect(copy.workflow).toMatchObject({ name: 'Original (copy)', enabled: false, version: 1 });
    await user.w('PATCH', `/workflows/${id}`, { name: 'Renamed' });
    expect((await load(id)).workflow.name).toBe('Renamed');
    await user.w('DELETE', `/workflows/${id}`);
    expect((await user.w('GET', `/workflows/${id}`)).status).toBe(404);
  });
});

describe('webhooks', () => {
  async function webhook(config = {}) {
    const id = await create(
      user,
      chain({
        hook: ['trigger.webhook', config],
        task: ['action.task', { title: '{{trigger.body.name}} {{trigger.query.q | default: ""}}' }],
      }),
    );
    const path = new URL((await load(id)).webhook.url).pathname.replace('/api', '');
    return { id, path };
  }
  const post = (path: string, body: string, headers = {}) =>
    new Client().call('POST', path, body, {
      origin: 'https://other.example',
      'content-type': 'application/json',
      ...headers,
    });
  const sign = (secret: string, body: string, t = Math.floor(Date.now() / 1000)) => ({
    'x-workflowpilot-signature': `t=${t},v1=${signWebhook(secret, t, body)}`,
  });

  it('runs a signed request once, even when it is delivered twice', async () => {
    const { id, path } = await webhook();
    expect(
      (await user.w('POST', `/workflows/${id}/enabled`, { enabled: true })).body.error.message,
    ).toContain('signing secret');
    const { secret } = (await user.w('POST', `/workflows/${id}/webhook-secret`)).body;
    expect((await post(path, '{}', sign(secret, '{}'))).status).toBe(404); // not enabled yet
    await user.w('POST', `/workflows/${id}/enabled`, { enabled: true });
    const body = '{"name":"Ada"}';
    const headers = { ...sign(secret, body), 'idempotency-key': 'delivery-1' };
    const first = await post(`${path}?q=1`, body, headers);
    expect(first.status).toBe(202);
    const second = await post(`${path}?q=1`, body, headers);
    expect(second.body).toEqual({ executionId: first.body.executionId, duplicate: true });
    await drain();
    const done = await result(user, first.body.executionId);
    expect(done.execution.status).toBe('succeeded');
    expect(done.steps.task!.output.title).toBe('Ada 1');
  });
  it('refuses a captured request that is sent again with another key', async () => {
    const { id, path } = await webhook();
    const { secret } = (await user.w('POST', `/workflows/${id}/webhook-secret`)).body;
    await user.w('POST', `/workflows/${id}/enabled`, { enabled: true });
    const body = '{"name":"once"}';
    const headers = sign(secret, body);
    const first = await post(path, body, headers);
    expect(first.status).toBe(202);
    expect((await post(path, body, headers)).body).toEqual({
      executionId: first.body.executionId,
      duplicate: true,
    });
    expect((await post(path, body, { ...headers, 'idempotency-key': 'other' })).body.error.code).toBe(
      'REPLAYED',
    );
    await drain();
  });
  it('rejects missing, wrong and old signatures', async () => {
    const { id, path } = await webhook();
    const { secret } = (await user.w('POST', `/workflows/${id}/webhook-secret`)).body;
    await user.w('POST', `/workflows/${id}/enabled`, { enabled: true });
    const attempts = [
      {},
      sign('whsec_wrong', '{}'),
      sign(secret, '{"other":1}'),
      sign(secret, '{}', Math.floor(Date.now() / 1000) - 600),
    ];
    for (const headers of attempts) expect((await post(path, '{}', headers)).status).toBe(401);
    expect(JSON.stringify(await load(id))).not.toContain(secret);
  });
  it('stops chains of workflows that trigger each other, and oversized bodies', async () => {
    const { id, path } = await webhook({ requireSignature: false });
    await user.w('POST', `/workflows/${id}/enabled`, { enabled: true });
    expect((await post(path, '{"name":"x"}', { 'x-workflowpilot-depth': '5' })).status).toBe(202);
    expect((await post(path, '{"name":"x"}', { 'x-workflowpilot-depth': '6' })).status).toBe(508);
    expect((await post(path, JSON.stringify({ name: 'x'.repeat(300_000) }))).status).toBe(413);
    expect((await post(path, '{oops')).status).toBe(400);
    await drain();
  });
});

describe('schedules', () => {
  it('starts due workflows once and plans the next run', async () => {
    const id = await create(
      user,
      chain({
        clock: ['trigger.schedule', { cron: '*/5 * * * *' }],
        note: ['action.notification', { title: '{{trigger.scheduledFor}}' }],
      }),
    );
    await user.w('POST', `/workflows/${id}/enabled`, { enabled: true });
    const past = new Date(Date.now() - 60 * 60_000);
    await db().update(workflowSchedules).set({ nextRunAt: past }).where(eq(workflowSchedules.workflowId, id));
    // Two workers at once, after an hour of downtime.
    const started = await Promise.all([runDueSchedules(), runDueSchedules()]);
    expect(started[0]! + started[1]!).toBe(1);
    const [schedule] = await db()
      .select()
      .from(workflowSchedules)
      .where(eq(workflowSchedules.workflowId, id));
    expect(schedule!.nextRunAt.getTime()).toBeGreaterThan(Date.now());
    await drain();
    const runs = await db().select().from(executions).where(eq(executions.workflowId, id));
    expect(runs.map((r) => [r.trigger, r.status])).toEqual([['schedule', 'succeeded']]);

    await user.w('POST', `/workflows/${id}/enabled`, { enabled: false });
    expect(
      await db().select().from(workflowSchedules).where(eq(workflowSchedules.workflowId, id)),
    ).toHaveLength(0);
  });
});

describe('overview', () => {
  it('counts only real runs of this workspace', async () => {
    const fresh = await signUp();
    const id = await create(fresh, note('ok'));
    const bad = await create(
      fresh,
      chain({ start: ['trigger.manual'], stop: ['logic.stop', { outcome: 'failure', message: 'no' }] }),
    );
    for (const w of [id, id, bad]) await fresh.w('POST', `/workflows/${w}/run`, { requestId: randomUUID() });
    await drain();
    const { body } = await fresh.w('GET', '/stats?days=7');
    expect(body.totals).toMatchObject({ workflows: 2, active: 0, succeeded: 2, failed: 1 });
    expect(body.daily).toHaveLength(7);
    expect(body.daily.at(-1)).toMatchObject({ succeeded: 2, failed: 1 });
    expect(body.perWorkflow[0]).toMatchObject({ runs: 2, succeeded: 2 });
    expect((await fresh.w('GET', '/executions?status=failed')).body.executions).toHaveLength(1);
    expect((await fresh.w('GET', '/executions?status=nonsense')).status).toBe(400);
  });
  it('pages through runs started in the same millisecond without gaps', async () => {
    const fresh = await signUp();
    const id = await create(fresh, note('ok'));
    const [first] = [(await fresh.w('POST', `/workflows/${id}/run`, { requestId: randomUUID() })).body.id];
    const [row] = await db().select().from(executions).where(eq(executions.id, first));
    const { id: _id, ...values } = row!;
    await db()
      .insert(executions)
      .values(
        Array.from({ length: 70 }, (_, i) => ({
          ...values,
          dedupeKey: `copy${i}`,
          status: 'cancelled' as const,
          finishedAt: new Date(),
        })),
      );
    const page1 = (await fresh.w('GET', '/executions')).body;
    const last = page1.executions.at(-1);
    const page2 = (await fresh.w('GET', `/executions?before=${last.createdAt}&beforeId=${last.id}`)).body;
    const all = [...page1.executions, ...page2.executions].map((r: { id: string }) => r.id);
    expect(all).toHaveLength(71);
    expect(new Set(all).size).toBe(71);
    await drain();
  });
  it('reports health without details', async () => {
    const { status, body } = await new Client().call('GET', '/health');
    expect(status).toBe(200);
    expect(body).toEqual({ status: 'ok', database: 'ok', worker: 'offline' });
  });
});
