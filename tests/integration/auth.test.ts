import { describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { sessions, users } from '@/server/db/schema';
import { Client, join, PASSWORD, signUp } from '../helpers/app';

describe('accounts', () => {
  it('registers, signs out and signs in again', async () => {
    const user = await signUp();
    const set = (
      await user.call('POST', '/auth/login', { email: user.email.toUpperCase(), password: PASSWORD })
    ).headers.get('set-cookie')!;
    expect(set).toMatch(/HttpOnly; SameSite=Lax/);
    const old = user.cookie;
    await user.call('POST', '/auth/logout');
    user.cookie = old;
    expect((await user.call('GET', '/me')).status).toBe(401);
  });
  it('stores neither passwords nor session tokens', async () => {
    const user = await signUp();
    const dump = JSON.stringify([await db().select().from(users), await db().select().from(sessions)]);
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toContain(user.cookie.split('=')[1]);
  });
  it('gives the same answer for a wrong password and an unknown account', async () => {
    const user = await signUp();
    const wrong = await new Client().call('POST', '/auth/login', {
      email: user.email,
      password: 'wrong password',
    });
    const unknown = await new Client().call('POST', '/auth/login', {
      email: 'nobody@example.com',
      password: 'wrong password',
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });
  it('validates input and refuses duplicate accounts', async () => {
    const user = await signUp();
    const weak = await new Client().call('POST', '/auth/register', {
      name: 'A',
      email: 'x',
      password: 'short',
    });
    expect(weak.status).toBe(400);
    expect(Object.keys(weak.body.error.fields).sort()).toEqual(['email', 'password']);
    expect(
      (
        await new Client().call('POST', '/auth/register', {
          name: 'A',
          email: user.email,
          password: PASSWORD,
        })
      ).status,
    ).toBe(409);
  });
  it('limits password guessing per account', async () => {
    const user = await signUp();
    const statuses = [];
    for (let i = 0; i < 11; i++)
      statuses.push(
        (await new Client().call('POST', '/auth/login', { email: user.email, password: 'wrong' })).status,
      );
    expect(statuses.slice(0, 10)).not.toContain(429);
    const last = await new Client().call('POST', '/auth/login', { email: user.email, password: PASSWORD });
    expect(last.status).toBe(429);
    expect(Number(last.headers.get('retry-after'))).toBeGreaterThan(0);
  });
  it('signs other devices out when the password changes', async () => {
    const user = await signUp();
    const other = new Client();
    await other.call('POST', '/auth/login', { email: user.email, password: PASSWORD });
    expect(
      (await user.call('POST', '/me/password', { currentPassword: 'no', newPassword: 'another long secret' }))
        .status,
    ).toBe(400);
    expect(
      (
        await user.call('POST', '/me/password', {
          currentPassword: PASSWORD,
          newPassword: 'another long secret',
        })
      ).status,
    ).toBe(200);
    expect((await other.call('GET', '/me')).status).toBe(401);
    expect((await user.call('GET', '/me')).status).toBe(200);
  });
  it('blocks requests from other sites and non-JSON bodies', async () => {
    const user = await signUp();
    const forged = await user.call('PATCH', '/me', { name: 'x' }, { origin: 'https://evil.example' });
    expect(forged.body.error.code).toBe('BAD_ORIGIN');
    expect((await user.call('PATCH', '/me', '{"name":"x"}', { 'content-type': 'text/plain' })).status).toBe(
      415,
    );
    expect((await user.call('PATCH', '/me', '{broken')).status).toBe(400);
    expect((await user.call('PATCH', '/me', { name: 'x'.repeat(70_000) })).status).toBe(413);
  });
  it('keeps shared workspaces when their only owner wants to leave', async () => {
    const owner = await signUp();
    await join(owner, 'editor');
    expect((await owner.call('POST', '/me/delete', { currentPassword: PASSWORD })).body.error.code).toBe(
      'LAST_OWNER',
    );
    const alone = await signUp();
    expect((await alone.call('POST', '/me/delete', { currentPassword: PASSWORD })).status).toBe(200);
    expect(
      (await new Client().call('POST', '/auth/login', { email: alone.email, password: PASSWORD })).status,
    ).toBe(401);
  });
});
