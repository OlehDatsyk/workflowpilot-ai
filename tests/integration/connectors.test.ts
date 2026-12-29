import { createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as safeHttp from '@/server/security/safe-http';
import { chain, run, signUp, type Client } from '../helpers/app';

/** Minimal SMTP server that records messages. `mode` decides how it reacts. */
let mode: 'ok' | 'reject' | 'busy' | 'drop' = 'ok';
const messages: string[] = [];
let smtp: Server;
let user: Client;
let mail: string;
let ai: string;

function serve(socket: Socket) {
  let data = false;
  let text = '';
  socket.on('error', () => {});
  socket.write('220 test\r\n');
  socket.on('data', (chunk) => {
    if (data) {
      text += chunk.toString();
      if (!text.endsWith('\r\n.\r\n')) return;
      data = false;
      if (mode === 'drop') return socket.destroy();
      messages.push(text);
      text = '';
      return socket.write('250 queued\r\n');
    }
    for (const line of chunk.toString().split('\r\n').filter(Boolean)) {
      const verb = line.split(' ')[0]!.toUpperCase();
      if (verb === 'EHLO') socket.write('250-test\r\n250 AUTH PLAIN\r\n');
      else if (verb === 'AUTH') socket.write('235 ok\r\n');
      else if (verb === 'RCPT' && mode === 'reject') socket.write('550 no such user\r\n');
      else if (verb === 'MAIL' && mode === 'busy') socket.write('451 try later\r\n');
      else if (verb === 'DATA') {
        data = true;
        socket.write('354 go\r\n');
      } else socket.write('250 ok\r\n');
    }
  });
}

beforeAll(async () => {
  smtp = createServer(serve);
  await new Promise<void>((resolve) => smtp.listen(4872, '127.0.0.1', resolve));
  user = await signUp();
  mail = (
    await user.w('POST', '/integrations', {
      type: 'smtp',
      name: 'Mail',
      config: { host: '127.0.0.1', port: 4872, username: 'u', from: 'Bot <bot@example.com>' },
      secret: { password: 'p' },
    })
  ).body.id;
  ai = (
    await user.w('POST', '/integrations', {
      type: 'anthropic',
      name: 'AI',
      config: { model: 'claude-opus-5-6' },
      secret: { apiKey: 'sk-ant-test-0000000000000000' },
    })
  ).body.id;
});
afterAll(() => new Promise((resolve) => smtp.close(resolve)));

const sendMail = (extra = {}, input = {}) =>
  run(
    user,
    chain({
      start: ['trigger.manual'],
      mail: [
        'action.email',
        {
          integrationId: mail,
          to: 'ada@example.com',
          subject: 'Hello {{trigger.body.name | default: "you"}}',
          body: 'Text',
          ...extra,
        },
      ],
    }),
    input,
  );

describe('email', () => {
  it('sends through SMTP and records the confirmation', async () => {
    mode = 'ok';
    const { execution, steps } = await sendMail({}, { name: 'Ada\r\nBcc: spy@example.com' });
    expect(execution.status).toBe('succeeded');
    expect(steps.mail!.output.accepted).toEqual(['ada@example.com']);
    expect(messages.at(-1)).toContain('Subject: Hello Ada Bcc: spy@example.com'); // one line, not a new header
    expect((await user.w('POST', `/integrations/${mail}/test`)).body.ok).toBe(true);
  });
  it('fails when the server refuses, retries when it is busy', async () => {
    mode = 'reject';
    expect((await sendMail({ retries: 2 })).steps.mail).toMatchObject({ status: 'failed', attempts: 1 });
    mode = 'busy';
    expect((await sendMail({ retries: 2 })).steps.mail).toMatchObject({ status: 'failed', attempts: 3 });
  });
  it('does not send again when delivery is uncertain', async () => {
    mode = 'drop';
    const { steps } = await sendMail({ retries: 3 });
    expect(steps.mail).toMatchObject({ status: 'failed', attempts: 1 });
    expect(steps.mail!.errorMessage).toContain('may have been delivered');
  });
  it('rejects invalid recipients and internal mail servers', async () => {
    mode = 'ok';
    expect(
      (await sendMail({ to: '{{trigger.body.to}}' }, { to: 'not-an-address' })).execution.errorMessage,
    ).toContain('not an email address');
    const internal = await user.w('POST', '/integrations', {
      type: 'smtp',
      name: 'Internal',
      config: { host: '169.254.169.254', port: 587, from: 'a@example.com' },
      secret: {},
    });
    const test = await user.w('POST', `/integrations/${internal.body.id}/test`);
    expect(test.body).toMatchObject({ ok: false });
    expect(test.body.message).toContain('not allowed');
  });
});

describe('AI', () => {
  // Replaces the network call, so no provider is contacted.
  const answer = (status: number, body: unknown) =>
    vi
      .spyOn(safeHttp, 'safeRequest')
      .mockResolvedValue({ status, headers: {}, text: JSON.stringify(body), url: '' });
  const ask = () =>
    run(
      user,
      chain({
        start: ['trigger.manual'],
        ai: ['action.ai', { integrationId: ai, prompt: 'Summarise {{trigger.body.x}}' }],
      }),
      { x: 'this' },
    );

  it('returns text, and fails on errors and cut-off answers', async () => {
    let spy = answer(200, { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done' }] });
    const good = await ask();
    expect(good.steps.ai!.output).toEqual({ text: 'Done', model: 'claude-opus-5-6' });
    const request = spy.mock.calls[0]![0];
    expect(request.url).toBe('https://api.anthropic.com/v1/messages');
    expect(JSON.parse(request.body!).messages[0].content).toBe('Summarise this');
    expect(JSON.stringify(good)).not.toContain('sk-ant-test');
    spy.mockRestore();
    spy = answer(401, { error: 'key sk-ant-test-0000000000000000 invalid' });
    const denied = await ask();
    expect(denied.execution.errorMessage).toContain('rejected the API key');
    spy.mockRestore();
    spy = answer(200, { stop_reason: 'max_tokens', content: [{ type: 'text', text: 'Do' }] });
    expect((await ask()).execution.status).toBe('failed');
    spy.mockRestore();
  });
  it('proposes a workflow without saving or running anything', async () => {
    const proposal = {
      name: 'P',
      nodes: [
        { id: 'manual_1', type: 'trigger.manual', label: 'Start', config: {} },
        { id: 'notification_1', type: 'action.notification', label: 'Tell', config: { title: 'Hi' } },
      ],
      edges: [{ source: 'manual_1', target: 'notification_1' }],
    };
    const count = async () => (await user.w('GET', '/workflows')).body.workflows.length;
    const before = await count();
    const spy = answer(200, {
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(proposal) }],
    });
    const reply = await user.w('POST', '/ai/generate', { description: 'Tell the team hello' });
    spy.mockRestore();
    expect(reply.body.proposal.definition.nodes).toHaveLength(2);
    expect(await count()).toBe(before);
  });
  it('explains what is missing when no provider is set up', async () => {
    const fresh = await signUp();
    expect((await fresh.w('GET', '/ai')).body.configured).toBe(false);
    const reply = await fresh.w('POST', '/ai/generate', { description: 'Tell the team hello' });
    expect(reply.status).toBe(409);
    expect(reply.body.error.message).toContain('No AI provider');
  });
});
