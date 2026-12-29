import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { executions, executionSteps, notifications } from '@/server/db/schema';
import { recoverLostExecutions, RunAborted, runExecution } from '@/server/engine/run';
import { claimExecution, cleanUp, Worker } from '@/worker/worker';
import {
  chain,
  create,
  drain,
  makeDue,
  mockServer,
  result,
  run,
  sendJson,
  signUp,
  workflow,
  type Client,
} from '../helpers/app';

let user: Client;
let api: Awaited<ReturnType<typeof mockServer>>;
beforeAll(async () => {
  user = await signUp();
  api = await mockServer(4871, (seen, response, count) => {
    const path = seen.url.split('?')[0]!;
    if (path === '/slow') return; // never answers
    if (path === '/flaky') return sendJson(response, count % 3 === 0 ? 200 : 503, { count });
    if (path === '/down') return sendJson(response, 500, { error: 'broken' });
    if (path === '/bad') return sendJson(response, 400, { error: 'bad input' });
    if (path === '/big') return response.end('x'.repeat(1_200_000));
    if (path === '/redirect-internal')
      return (
        response.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }),
        void response.end()
      );
    if (path === '/login') return sendJson(response, 200, { access_token: 'tok-123456', user: 'ada' });
    return sendJson(response, 200, {
      method: seen.method,
      auth: seen.headers.authorization ?? null,
      echo: seen.body,
    });
  });
});
afterAll(() => api.close());
const start = async (definition: Parameters<typeof create>[1], input: unknown = {}) => {
  const id = await create(user, definition);
  return (await user.w('POST', `/workflows/${id}/run`, { input, requestId: randomUUID() })).body.id as string;
};
const note = (title = 'x') =>
  ['action.notification', { title }] as ['action.notification', Record<string, unknown>];

describe('order, data and branches', () => {
  it('passes data between steps in order', async () => {
    const { execution, steps } = await run(
      user,
      chain({
        start: ['trigger.manual'],
        filter: [
          'logic.filter',
          {
            items: '{{trigger.body.orders}}',
            rules: [{ left: '{{item.total}}', operator: 'greater_than', right: '50' }],
          },
        ],
        shape: [
          'action.transform',
          {
            fields: [
              { key: 'first', value: '{{steps.filter.items[0].id}}' },
              { key: 'count', value: '{{steps.filter.count}}' },
            ],
          },
        ],
        task: ['action.task', { title: '{{steps.shape.count}} orders, first {{steps.shape.first}}' }],
      }),
      {
        orders: [
          { id: 'a', total: 10 },
          { id: 'b', total: 80 },
          { id: 'c', total: 90 },
        ],
      },
    );
    expect(execution.status).toBe('succeeded');
    expect(steps.shape!.output).toEqual({ first: 'b', count: 2 });
    expect(steps.task!.output.title).toBe('2 orders, first b');
  });
  it('runs only the chosen branch, and a joining step once', async () => {
    const def = workflow(
      {
        start: ['trigger.manual'],
        check: [
          'logic.condition',
          { rules: [{ left: '{{trigger.body.n}}', operator: 'greater_than', right: '5' }] },
        ],
        yes: note('yes'),
        no: note('no'),
        end: note('end'),
      },
      [
        ['start', 'check'],
        ['check', 'yes', 'true'],
        ['check', 'no', 'false'],
        ['yes', 'end'],
        ['no', 'end'],
      ],
    );
    const high = await run(user, def, { n: 9 });
    expect([high.steps.yes!.status, high.steps.no!.status, high.steps.end!.status]).toEqual([
      'succeeded',
      'skipped',
      'succeeded',
    ]);
    const low = await run(user, def, { n: 1 });
    expect([low.steps.yes!.status, low.steps.no!.status, low.steps.end!.attempts]).toEqual([
      'skipped',
      'succeeded',
      1,
    ]);
  });
  it('ends early with the chosen outcome', async () => {
    const { execution, steps } = await run(
      user,
      workflow(
        {
          start: ['trigger.manual'],
          stop: ['logic.stop', { outcome: 'failure', message: 'Not today' }],
          other: note(),
        },
        [
          ['start', 'stop'],
          ['start', 'other'],
        ],
      ),
    );
    expect(execution).toMatchObject({ status: 'failed', errorMessage: 'Not today' });
    expect(steps.other!.status).toBe('skipped');
  });
  it('updates the same task when the key is reused', async () => {
    const def = chain({
      start: ['trigger.manual'],
      task: ['action.task', { title: '{{trigger.body.t}}', externalKey: 'k1' }],
    });
    const first = await run(user, def, { t: 'one' });
    const second = await run(user, def, { t: 'two' });
    expect([first.steps.task!.output.created, second.steps.task!.output.created]).toEqual([true, false]);
    expect(second.steps.task!.output.id).toBe(first.steps.task!.output.id);
  });
});

describe('failures', () => {
  const call = (path: string, extra = {}) =>
    ['action.http', { url: `${api.url}${path}`, ...extra }] as ['action.http', Record<string, unknown>];

  it('never reports a failed request as success, and skips what follows', async () => {
    const { execution, steps } = await run(
      user,
      chain({ start: ['trigger.manual'], call: call('/bad', { retries: 3 }), after: note() }),
    );
    expect(execution.status).toBe('failed');
    expect(execution.errorMessage).toContain('status 400');
    expect(steps.call).toMatchObject({ status: 'failed', attempts: 1 }); // 400 is not temporary
    expect(steps.after!.status).toBe('skipped');
  });
  it('retries temporary problems and then succeeds', async () => {
    const before = api.requests.length;
    api.requests.length = 0;
    const { execution, steps } = await run(
      user,
      chain({ start: ['trigger.manual'], call: call('/flaky', { retries: 4 }) }),
    );
    expect(execution.status).toBe('succeeded');
    expect(steps.call!.attempts).toBe(3);
    expect(before).toBeGreaterThan(0);
  });
  it('stops after the configured attempts and waits longer each time', async () => {
    const id = await start(
      chain({ start: ['trigger.manual'], call: call('/down', { retries: 2, retryDelaySeconds: 10 }) }),
    );
    const delays: number[] = [];
    for (let i = 0; i < 2; i++) {
      const claimed = (await claimExecution())!;
      expect(await runExecution(claimed.id, claimed.lockToken, new AbortController().signal)).toBe(
        'requeued',
      );
      const [row] = await db().select().from(executions).where(eq(executions.id, id));
      delays.push(Math.round((row!.runAt.getTime() - Date.now()) / 1000));
      expect(await claimExecution()).toBeNull(); // not before the delay is over
      await makeDue();
    }
    await drain();
    expect(delays[0]).toBeGreaterThanOrEqual(9);
    expect(delays[1]).toBeGreaterThanOrEqual(19);
    const done = await result(user, id);
    expect(done.execution.status).toBe('failed');
    expect(done.steps.call!.attempts).toBe(3);
  });
  it('can continue or take the error path, and says so in the result', async () => {
    const branch = await run(
      user,
      workflow(
        {
          start: ['trigger.manual'],
          call: call('/bad', { onError: 'branch' }),
          ok: note(),
          bad: note('{{steps.call.error.message}}'),
        },
        [
          ['start', 'call'],
          ['call', 'ok'],
          ['call', 'bad', 'error'],
        ],
      ),
    );
    expect(branch.execution.status).toBe('completed_with_errors');
    expect([branch.steps.ok!.status, branch.steps.bad!.status]).toEqual(['skipped', 'succeeded']);
    const go = await run(
      user,
      chain({ start: ['trigger.manual'], call: call('/bad', { onError: 'continue' }), after: note() }),
    );
    expect(go.execution.status).toBe('completed_with_errors');
    expect(go.steps.after!.status).toBe('succeeded');
  });
  it('enforces time limits, response size and redirect rules', async () => {
    const slow = await run(
      user,
      chain({ start: ['trigger.manual'], call: call('/slow', { timeoutSeconds: 1 }) }),
    );
    expect(slow.steps.call!.errorCode ?? slow.steps.call!.errorMessage).toMatch(/within 1 seconds|TIMEOUT/);
    const big = await run(user, chain({ start: ['trigger.manual'], call: call('/big') }));
    expect(big.execution.errorMessage).toContain('larger than');
    const redirect = await run(user, chain({ start: ['trigger.manual'], call: call('/redirect-internal') }));
    expect(redirect.execution.errorMessage).toContain('not allowed');
  });
  it('applies the time limit to heavy list filters too', async () => {
    // Every rule turns a large value into text, for every item.
    const input = { list: Array.from({ length: 9000 }, (_, i) => i), big: { text: 'x'.repeat(150_000) } };
    const rule = { left: '{{trigger.body.big}}', operator: 'contains', right: 'nope' };
    const started = Date.now();
    const id = await start(
      chain({
        start: ['trigger.manual'],
        filter: [
          'logic.filter',
          { items: '{{trigger.body.list}}', match: 'any', rules: Array(20).fill(rule) },
        ],
      }),
      input,
    );
    const claimed = (await claimExecution())!;
    const abort = new AbortController();
    const running = runExecution(claimed.id, claimed.lockToken, abort.signal);
    setTimeout(() => abort.abort(new RunAborted('cancelled')), 500);
    expect(await running).toBe('cancelled');
    expect(Date.now() - started).toBeLessThan(8000);
    expect((await result(user, id)).execution.status).toBe('cancelled');
  });
  it('blocks internal addresses at run time, also when they come from data', async () => {
    for (const url of ['http://169.254.169.254/', 'http://127.0.0.1:5432/', 'http://localhost:3000/']) {
      const { execution } = await run(
        user,
        chain({ start: ['trigger.manual'], call: ['action.http', { url: '{{trigger.body.url}}' }] }),
        { url },
      );
      expect(execution.status, url).toBe('failed');
      expect(execution.errorMessage, url).toContain('not allowed');
    }
  });
});

describe('credentials and records', () => {
  it('sends a credential only to its hosts and hides it from the record', async () => {
    const make = async (host: string) =>
      (
        await user.w('POST', '/integrations', {
          type: 'http',
          name: host,
          config: { scheme: 'bearer', hosts: [host] },
          secret: { value: 'sup3r-s3cret' },
        })
      ).body.id;
    const def = (integrationId: string) =>
      chain({ start: ['trigger.manual'], call: ['action.http', { url: `${api.url}/echo`, integrationId }] });
    const allowed = await run(user, def(await make('127.0.0.1')));
    expect(api.requests.at(-1)!.headers.authorization).toBe('Bearer sup3r-s3cret');
    expect(allowed.execution.status).toBe('succeeded');
    expect(JSON.stringify(allowed)).not.toContain('sup3r-s3cret'); // the server echoed it back
    const count = api.requests.length;
    const refused = await run(user, def(await make('api.example.com')));
    expect(refused.execution.errorMessage).toContain('may not be sent');
    expect(api.requests).toHaveLength(count);
  });
  it('uses tokens from one step in the next, but shows and keeps them redacted', async () => {
    const done = await run(
      user,
      chain({
        start: ['trigger.manual'],
        login: ['action.http', { url: `${api.url}/login` }],
        use: ['action.http', { url: `${api.url}/echo?t={{steps.login.body.access_token}}` }],
      }),
    );
    expect(api.requests.at(-1)!.url).toBe('/echo?t=tok-123456');
    expect(done.steps.login!.output.body).toEqual({ access_token: '[redacted]', user: 'ada' });
    const rows = await db()
      .select()
      .from(executionSteps)
      .where(eq(executionSteps.executionId, done.execution.id));
    expect(rows.every((r) => r.outputEnc === null)).toBe(true);
  });
  it('sends JSON bodies with types intact and an idempotency key', async () => {
    const done = await run(
      user,
      chain({
        start: ['trigger.manual'],
        call: [
          'action.http',
          {
            method: 'POST',
            url: `${api.url}/echo`,
            bodyType: 'json',
            body: '{"n":"{{trigger.body.n}}","s":"{{trigger.body.s}}"}',
          },
        ],
      }),
      { n: 5, s: 'a "quoted" value' },
    );
    expect(JSON.parse(api.requests.at(-1)!.body)).toEqual({ n: 5, s: 'a "quoted" value' });
    expect(api.requests.at(-1)!.headers['idempotency-key']).toBe(`${done.execution.id}:call`);
    expect(api.requests.at(-1)!.headers['x-workflowpilot-depth']).toBe('1');
  });
});

describe('reliability', () => {
  const crash = (id: string) =>
    db()
      .update(executions)
      .set({ leaseExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(executions.id, id));

  it('starts one run for a repeated click', async () => {
    const id = await create(user, chain({ start: ['trigger.manual'], n: note() }));
    const requestId = randomUUID();
    const replies = await Promise.all(
      [1, 2, 3].map(() => user.w('POST', `/workflows/${id}/run`, { requestId })),
    );
    expect(new Set(replies.map((r) => r.body.id)).size).toBe(1);
    await drain();
  });
  it('gives a run to one worker and respects the workspace limit', async () => {
    const other = await signUp();
    const id = await create(other, chain({ start: ['trigger.manual'], n: note() }));
    for (let i = 0; i < 5; i++) await other.w('POST', `/workflows/${id}/run`, { requestId: randomUUID() });
    const claims = (await Promise.all(Array.from({ length: 6 }, claimExecution))).filter((c) => c !== null);
    expect(claims).toHaveLength(3);
    expect(new Set(claims.map((c) => c.id)).size).toBe(3);
    for (const c of claims) await runExecution(c.id, c.lockToken, new AbortController().signal);
    await drain();
  });
  it('continues after a crash without repeating finished steps', async () => {
    const id = await start(chain({ start: ['trigger.manual'], one: note('one'), two: note('two') }));
    const first = (await claimExecution())!;
    // Finished "one", then the worker died.
    await db()
      .insert(executionSteps)
      .values([
        {
          executionId: id,
          nodeKey: 'start',
          type: 'trigger.manual',
          label: 'start',
          position: 0,
          status: 'succeeded',
          handles: ['out'],
        },
        {
          executionId: id,
          nodeKey: 'one',
          type: 'action.notification',
          label: 'one',
          position: 1,
          status: 'succeeded',
          handles: ['out'],
          attempts: 1,
        },
      ]);
    await crash(id);
    expect(await recoverLostExecutions()).toBe(1);
    await drain();
    const done = await result(user, id);
    expect(done.execution.status).toBe('succeeded');
    const sent = await db().select().from(notifications).where(eq(notifications.executionId, id));
    expect(sent.map((n) => n.title)).toEqual(['two']);
    // The first worker comes back to life: its lock is no longer valid.
    expect(await runExecution(first.id, first.lockToken, new AbortController().signal)).toBe('released');
  });
  it('does not repeat an interrupted request that may have taken effect', async () => {
    const id = await start(
      chain({
        start: ['trigger.manual'],
        call: ['action.http', { method: 'POST', url: `${api.url}/echo`, retries: 3 }],
      }),
    );
    await claimExecution();
    await db()
      .insert(executionSteps)
      .values([
        {
          executionId: id,
          nodeKey: 'start',
          type: 'trigger.manual',
          label: 'start',
          position: 0,
          status: 'succeeded',
          handles: ['out'],
        },
        {
          executionId: id,
          nodeKey: 'call',
          type: 'action.http',
          label: 'call',
          position: 1,
          status: 'running',
          attempts: 1,
        },
      ]);
    await crash(id);
    await recoverLostExecutions();
    const count = api.requests.length;
    await drain();
    const done = await result(user, id);
    expect(done.execution.status).toBe('failed');
    expect(done.execution.errorMessage).toContain('outcome is unknown');
    expect(api.requests).toHaveLength(count);
  });
  it('gives up when workers keep dying on the same run', async () => {
    const id = await start(chain({ start: ['trigger.manual'], n: note() }));
    for (let i = 0; i < 3; i++) {
      await claimExecution();
      await crash(id);
      await recoverLostExecutions();
    }
    expect((await result(user, id)).execution).toMatchObject({ status: 'failed', errorCode: 'WORKER_LOST' });
  });
  it('cancels waiting runs at once and stops active ones', async () => {
    const waiting = await start(chain({ start: ['trigger.manual'], n: note() }));
    expect((await user.w('POST', `/executions/${waiting}/cancel`)).body.outcome).toBe('cancelled');
    expect((await user.w('POST', `/executions/${waiting}/cancel`)).status).toBe(409);

    const active = await start(
      chain({ start: ['trigger.manual'], call: ['action.http', { url: `${api.url}/slow` }], after: note() }),
    );
    const claimed = (await claimExecution())!;
    const abort = new AbortController();
    const running = runExecution(claimed.id, claimed.lockToken, abort.signal);
    setTimeout(() => abort.abort(new RunAborted('cancelled')), 300);
    expect(await running).toBe('cancelled');
    const done = await result(user, active);
    expect([done.execution.status, done.steps.call!.status, done.steps.after]).toEqual([
      'cancelled',
      'cancelled',
      undefined,
    ]);
  });
  it('processes, cancels and shuts down in the real worker loop', async () => {
    const worker = new Worker();
    worker.start();
    const until = async (id: string, status: string) => {
      for (let i = 0; i < 80; i++) {
        if ((await result(user, id)).execution.status === status) return true;
        await new Promise((r) => setTimeout(r, 100));
      }
      return false;
    };
    const quick = await start(chain({ start: ['trigger.manual'], n: note() }));
    expect(await until(quick, 'succeeded')).toBe(true);
    expect((await user.call('GET', '/health')).body.worker).toBe('ok');
    const stuck = await start(
      chain({ start: ['trigger.manual'], call: ['action.http', { url: `${api.url}/slow` }] }),
    );
    expect(await until(stuck, 'running')).toBe(true);
    await user.w('POST', `/executions/${stuck}/cancel`);
    expect(await until(stuck, 'cancelled')).toBe(true);
    const kept = await start(
      chain({ start: ['trigger.manual'], call: ['action.http', { url: `${api.url}/slow` }] }),
    );
    expect(await until(kept, 'running')).toBe(true);
    await worker.stop(100);
    expect((await result(user, kept)).execution.status).toBe('queued'); // handed back, not lost
    await user.w('POST', `/executions/${kept}/cancel`);
  });
  it('deletes old runs and keeps recent ones', async () => {
    const { execution } = await run(user, chain({ start: ['trigger.manual'], n: note() }));
    const old = await run(user, chain({ start: ['trigger.manual'], n: note() }));
    await db()
      .update(executions)
      .set({ finishedAt: new Date(Date.now() - 40 * 86_400_000) })
      .where(eq(executions.id, old.execution.id));
    await cleanUp();
    expect((await user.w('GET', `/executions/${old.execution.id}`)).status).toBe(404);
    expect((await user.w('GET', `/executions/${execution.id}`)).status).toBe(200);
  });
});
