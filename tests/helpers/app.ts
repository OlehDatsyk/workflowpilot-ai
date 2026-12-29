import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { eq } from 'drizzle-orm';
import { newNode } from '@/lib/workflow/validate';
import type { Handle, NodeType, WorkflowDefinition } from '@/lib/workflow/types';
import { handleApi } from '@/server/api';
import { db } from '@/server/db';
import { executions } from '@/server/db/schema';
import { runExecution } from '@/server/engine/run';
import { claimExecution } from '@/worker/worker';

export const PASSWORD = 'correct horse battery 9';
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Reply = { status: number; body: Json; headers: Headers };

export class Client {
  cookie = '';
  ws = '';
  userId = '';
  async call(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply> {
    const response = await handleApi(
      new Request(`http://localhost:3000/api${path}`, {
        method,
        headers: {
          origin: 'http://localhost:3000',
          ...(this.cookie ? { cookie: this.cookie } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      }),
    );
    const set = response.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    return { status: response.status, body: (await response.json()) as Json, headers: response.headers };
  }
  /** Path inside the client's own workspace. */
  w(method: string, path: string, body?: unknown) {
    return this.call(method, `/workspaces/${this.ws}${path}`, body);
  }
}

let counter = 0;
export async function signUp(name = 'Tester'): Promise<Client & { email: string }> {
  const email = `user${++counter}@example.com`;
  const client = Object.assign(new Client(), { email });
  const reply = await client.call('POST', '/auth/register', { name, email, password: PASSWORD });
  if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
  const me = await client.call('GET', '/me');
  client.ws = me.body.workspaces[0].id;
  client.userId = me.body.user.id;
  return client;
}
/** Adds a new user to the owner's workspace. */
export async function join(owner: Client, role: string) {
  const member = await signUp(role);
  const invite = await owner.w('POST', '/invitations', { email: member.email, role });
  const token = invite.body.link.split('#')[1];
  await member.call('POST', '/invitations/accept', { token });
  member.ws = owner.ws;
  return member;
}

type Steps = Record<string, [NodeType, Record<string, unknown>?]>;
export function workflow(steps: Steps, links: [string, string, Handle?][]): WorkflowDefinition {
  return {
    nodes: Object.entries(steps).map(([id, [type, config]], i) => {
      const node = newNode(type, []);
      return {
        ...node,
        id,
        label: id,
        config: { ...node.config, ...config },
        position: { x: i * 100, y: 0 },
      };
    }),
    edges: links.map(([source, target, sourceHandle = 'out'], i) => ({
      id: `e${i}`,
      source,
      sourceHandle,
      target,
    })),
  };
}
/** Steps connected one after the other. */
export const chain = (steps: Steps) => {
  const ids = Object.keys(steps);
  return workflow(
    steps,
    ids.slice(1).map((id, i) => [ids[i]!, id]),
  );
};

export async function create(client: Client, definition: WorkflowDefinition, name = 'Test'): Promise<string> {
  const reply = await client.w('POST', '/workflows', { name, definition });
  if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
  return reply.body.id;
}

/** Works through the queue like the worker does, without waiting for retry delays. */
export async function drain(max = 50) {
  for (let i = 0; i < max; i++) {
    const claimed = await claimExecution();
    if (claimed) await runExecution(claimed.id, claimed.lockToken, new AbortController().signal);
    else {
      const [waiting] = await db()
        .select({ id: executions.id })
        .from(executions)
        .where(eq(executions.status, 'queued'))
        .limit(1);
      if (!waiting) return;
      await makeDue();
    }
  }
  throw new Error('The queue did not become empty');
}
export async function makeDue() {
  const past = new Date(Date.now() - 1000);
  const { executionSteps } = await import('@/server/db/schema');
  await db().update(executions).set({ runAt: past }).where(eq(executions.status, 'queued'));
  await db().update(executionSteps).set({ nextAttemptAt: past }).where(eq(executionSteps.status, 'retrying'));
}

export async function run(client: Client, definition: WorkflowDefinition, input: unknown = {}) {
  const id = await create(client, definition);
  const started = await client.w('POST', `/workflows/${id}/run`, { input, requestId: randomUUID() });
  if (started.status !== 200) throw new Error(JSON.stringify(started.body));
  await drain();
  return result(client, started.body.id);
}
export async function result(client: Client, id: string) {
  const { body } = await client.w('GET', `/executions/${id}`);
  const steps = Object.fromEntries(body.steps.map((s: Json) => [s.nodeKey, s])) as Record<string, Json>;
  return { execution: body.execution as Json, steps, logs: body.logs as Json[] };
}

export type Seen = { method: string; url: string; headers: IncomingMessage['headers']; body: string };
/** Local stand-in for an external API. */
export async function mockServer(
  port: number,
  answer: (seen: Seen, response: ServerResponse, count: number) => void,
) {
  const requests: Seen[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const seen = { method: request.method!, url: request.url!, headers: request.headers, body };
      requests.push(seen);
      answer(seen, response, requests.length);
    });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
  };
}
export const sendJson = (response: ServerResponse, status: number, data: unknown, headers = {}) => {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(data));
};
