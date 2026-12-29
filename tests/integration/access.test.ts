import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { chain, create, join, signUp, type Client } from '../helpers/app';

const def = chain({ start: ['trigger.manual'], note: ['action.notification', { title: 'Hi' }] });
let owner: Client;
let stranger: Client;
const ids: Record<string, string> = {};

beforeAll(async () => {
  owner = await signUp('Owner');
  stranger = await signUp('Stranger');
  ids.workflow = await create(owner, def);
  ids.run = (await owner.w('POST', `/workflows/${ids.workflow}/run`, { requestId: randomUUID() })).body.id;
  ids.integration = (
    await owner.w('POST', '/integrations', {
      type: 'resend',
      name: 'Mail',
      config: { from: 'a@example.com' },
      secret: { apiKey: 'very-secret-key' },
    })
  ).body.id;
  ids.task = (await owner.w('POST', '/tasks', { title: 'T' })).body.id;
});

/** Every endpoint below /workspaces that takes an ID. */
const targeted = (): [string, string, unknown?][] => [
  ['GET', `/workflows/${ids.workflow}`],
  ['PATCH', `/workflows/${ids.workflow}`, { name: 'stolen' }],
  ['PUT', `/workflows/${ids.workflow}/definition`, { baseVersion: 1, definition: def }],
  ['DELETE', `/workflows/${ids.workflow}`],
  ['POST', `/workflows/${ids.workflow}/duplicate`],
  ['POST', `/workflows/${ids.workflow}/enabled`, { enabled: true }],
  ['POST', `/workflows/${ids.workflow}/run`, { requestId: randomUUID() }],
  ['GET', `/workflows/${ids.workflow}/versions`],
  ['POST', `/workflows/${ids.workflow}/restore`, { version: 1, baseVersion: 1 }],
  ['POST', `/workflows/${ids.workflow}/webhook-secret`],
  ['GET', `/executions/${ids.run}`],
  ['POST', `/executions/${ids.run}/cancel`],
  ['POST', `/executions/${ids.run}/rerun`, { requestId: randomUUID() }],
  ['POST', `/ai/execution/${ids.run}`],
  ['PATCH', `/integrations/${ids.integration}`, { name: 'x', config: { from: 'b@example.com' } }],
  ['DELETE', `/integrations/${ids.integration}`],
  ['POST', `/integrations/${ids.integration}/test`],
  ['PATCH', `/tasks/${ids.task}`, { status: 'done' }],
  ['DELETE', `/tasks/${ids.task}`],
];

describe('workspace isolation', () => {
  it('hides a workspace from people who are not members', async () => {
    for (const [method, path, body] of [
      ...targeted(),
      ['GET', '/workflows'],
      ['GET', '/stats'],
      ['GET', '/members'],
      ['GET', '/audit'],
      ['GET', '/integrations'],
    ] as [string, string, unknown?][]) {
      const reply = await stranger.call(method, `/workspaces/${owner.ws}${path}`, body);
      expect(reply.status, `${method} ${path}`).toBe(404);
    }
  });
  it('does not find foreign IDs through the caller’s own workspace', async () => {
    for (const [method, path, body] of targeted()) {
      const reply = await stranger.w(method, path, body);
      expect(reply.status, `${method} ${path}`).toBe(404);
    }
    expect((await owner.w('GET', `/workflows/${ids.workflow}`)).body.workflow.name).toBe('Test');
    expect((await owner.w('GET', '/tasks')).body.tasks).toHaveLength(1);
  });
  it('refuses foreign integrations in workflows', async () => {
    const mail = chain({
      start: ['trigger.manual'],
      mail: [
        'action.email',
        { integrationId: ids.integration, to: 'a@example.com', subject: 's', body: 'b' },
      ],
    });
    const id = await create(stranger, mail);
    const run = await stranger.w('POST', `/workflows/${id}/run`, { requestId: randomUUID() });
    expect(run.status).toBe(422);
    expect(run.body.error.message).toContain('does not exist in this workspace');
  });
  it('requires a session everywhere', async () => {
    const cookie = owner.cookie;
    owner.cookie = '';
    for (const [method, path, body] of targeted())
      expect((await owner.w(method, path, body)).status).toBe(401);
    owner.cookie = cookie;
  });
});

describe('roles', () => {
  it('limits what viewers and editors can change', async () => {
    const viewer = await join(owner, 'viewer');
    const editor = await join(owner, 'editor');
    expect((await viewer.w('GET', `/workflows/${ids.workflow}`)).status).toBe(200);
    expect(
      (await viewer.w('POST', `/workflows/${ids.workflow}/run`, { requestId: randomUUID() })).status,
    ).toBe(403);
    expect((await viewer.w('POST', '/workflows', { name: 'x', definition: def })).status).toBe(403);
    expect((await editor.w('POST', '/workflows', { name: 'x', definition: def })).status).toBe(200);
    expect(
      (await editor.w('POST', '/integrations', { type: 'resend', name: 'x', config: {}, secret: {} })).status,
    ).toBe(403);
    expect((await editor.w('GET', '/audit')).status).toBe(403);
    expect((await viewer.w('DELETE', `/members/${editor.userId}`)).status).toBe(403);
    expect((await viewer.w('DELETE', `/members/${viewer.userId}`)).status).toBe(200);
  });
  it('stops admins from making themselves owners and keeps one owner', async () => {
    const admin = await join(owner, 'admin');
    expect((await admin.w('PATCH', `/members/${admin.userId}`, { role: 'owner' })).status).toBe(403);
    expect((await admin.w('PATCH', `/members/${owner.userId}`, { role: 'viewer' })).status).toBe(403);
    expect((await admin.w('DELETE', `/members/${owner.userId}`)).status).toBe(403);
    expect((await owner.w('PATCH', `/members/${owner.userId}`, { role: 'editor' })).body.error.code).toBe(
      'LAST_OWNER',
    );
    expect((await admin.w('POST', '/delete', { confirmName: 'x' })).status).toBe(403);
  });
  it('binds invitations to one email address and one use', async () => {
    const guest = await signUp();
    const other = await signUp();
    const token = (
      await owner.w('POST', '/invitations', { email: guest.email, role: 'viewer' })
    ).body.link.split('#')[1];
    expect((await other.call('POST', '/invitations/accept', { token })).status).toBe(403);
    expect((await guest.call('POST', '/invitations/accept', { token })).status).toBe(200);
    expect((await guest.call('POST', '/invitations/accept', { token })).status).toBe(404);
  });
});

describe('integration secrets', () => {
  it('are encrypted in the database and never returned', async () => {
    const list = await owner.w('GET', '/integrations');
    expect(JSON.stringify(list.body)).not.toContain('very-secret-key');
    const { db } = await import('@/server/db');
    const { integrations } = await import('@/server/db/schema');
    const rows = JSON.stringify(await db().select().from(integrations));
    expect(rows).not.toContain('very-secret-key');
    expect(rows).toContain('v1.');
  });
  it('have to be entered again when the destination changes', async () => {
    const made = await owner.w('POST', '/integrations', {
      type: 'http',
      name: 'API',
      config: { scheme: 'bearer', hosts: ['api.example.com'] },
      secret: { value: 'k' },
    });
    const change = (hosts: string[], secret?: object) =>
      owner.w('PATCH', `/integrations/${made.body.id}`, {
        name: 'API',
        config: { scheme: 'bearer', hosts },
        secret,
      });
    expect((await change(['evil.example'])).body.error.code).toBe('SECRET_REQUIRED');
    expect((await change(['api.example.com'])).status).toBe(200);
    expect((await change(['new.example.com'], { value: 'k2' })).status).toBe(200);
  });
  it('cannot be removed while a workflow uses them, and names are unique', async () => {
    await create(
      owner,
      chain({ start: ['trigger.manual'], mail: ['action.email', { integrationId: ids.integration }] }),
      'Uses mail',
    );
    expect((await owner.w('DELETE', `/integrations/${ids.integration}`)).body.error.message).toContain(
      'Uses mail',
    );
    expect(
      (
        await owner.w('POST', '/integrations', {
          type: 'resend',
          name: 'Mail',
          config: { from: 'a@example.com' },
          secret: { apiKey: 'k' },
        })
      ).status,
    ).toBe(409);
  });
});
