import { describe, expect, it } from 'vitest';
import { safeNext } from '@/lib/client';
import { parseEnv } from '@/server/env';
import {
  decrypt,
  encrypt,
  hashPassword,
  signWebhook,
  verifyPassword,
  verifyWebhookSignature,
} from '@/server/security/crypto';
import { redact } from '@/server/security/redact';
import { assertAllowedUrl, isPublicAddress, safeRequest } from '@/server/security/safe-http';

describe('outbound requests', () => {
  it('allows only public addresses', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'])
      expect(isPublicAddress(ip), ip).toBe(true);
    for (const ip of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '198.18.0.1',
      '192.0.2.1',
      '::1',
      '::',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
      'fd00:ec2::254',
      'not-an-ip',
    ])
      expect(isPublicAddress(ip), ip).toBe(false);
  });
  it('refuses unsafe URLs, including disguised loopback addresses', () => {
    for (const url of [
      'http://localhost/',
      'http://LOCALHOST:8080/',
      'http://localhost./',
      'http://app.localhost/',
      'http://127.0.0.1/',
      'http://2130706433/',
      'http://0x7f.1/',
      'http://0177.0.0.1/',
      'http://127.1/',
      'http://[::1]/',
      'http://[::ffff:7f00:1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://metadata.google.internal/',
      'file:///etc/passwd',
      'gopher://example.com/',
      'http://user:pass@example.com/',
      'http://example.com:22/',
      'http://example.com:25/',
      'nonsense',
    ])
      expect(() => assertAllowedUrl(url), url).toThrow();
    expect(assertAllowedUrl('https://api.example.com/v1?x=1').hostname).toBe('api.example.com');
  });
  it('checks the address that a public name resolves to', async () => {
    // localtest.me style names point at 127.0.0.1. The lookup is replaced, so no DNS query leaves this machine.
    const dns = await import('node:dns');
    const original = dns.default.promises.lookup;
    dns.default.promises.lookup = (async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ]) as unknown as typeof original;
    try {
      await expect(
        safeRequest({ url: 'http://rebind.example.com/', method: 'GET', timeoutMs: 3000 }),
      ).rejects.toMatchObject({ code: 'BLOCKED_DESTINATION' });
    } finally {
      dns.default.promises.lookup = original;
    }
  });
  it('protects platform headers and refuses header injection', async () => {
    for (const headers of [
      { Host: 'x' },
      { 'X-WorkflowPilot-Depth': '0' },
      { 'Transfer-Encoding': 'chunked' },
      { ok: 'a\r\nb: c' },
    ])
      await expect(
        safeRequest({
          url: 'https://example.com',
          method: 'GET',
          timeoutMs: 1000,
          headers: headers as never,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });
});

describe('secrets', () => {
  it('encrypts with a fresh nonce and detects tampering or a wrong purpose', () => {
    const a = encrypt('hello', 'integration:1');
    expect(a).not.toContain('hello');
    expect(encrypt('hello', 'integration:1')).not.toBe(a);
    expect(decrypt(a, 'integration:1')).toBe('hello');
    expect(() => decrypt(a, 'integration:2')).toThrow();
    expect(() => decrypt(`${a.slice(0, -2)}${a.endsWith('AA') ? 'BB' : 'AA'}`, 'integration:1')).toThrow();
  });
  it('hashes and checks passwords', async () => {
    const hash = await hashPassword('a long password');
    expect(hash).not.toContain('a long password');
    expect(await verifyPassword('a long password', hash)).toBe(true);
    expect(await verifyPassword('another password', hash)).toBe(false);
    expect(await verifyPassword('anything', null)).toBe(false);
  });
  it('checks webhook signatures and their age', () => {
    const now = 1_800_000_000_000;
    const header = (t: number, body = '{}') => `t=${t},v1=${signWebhook('s', t, body)}`;
    expect(verifyWebhookSignature('s', header(now / 1000), '{}', now)).toBe(true);
    expect(verifyWebhookSignature('s', header(now / 1000), '{"a":1}', now)).toBe(false);
    expect(verifyWebhookSignature('other', header(now / 1000), '{}', now)).toBe(false);
    expect(verifyWebhookSignature('s', header(now / 1000 - 301), '{}', now)).toBe(false);
    expect(verifyWebhookSignature('s', null, '{}', now)).toBe(false);
  });
  it('removes secrets from records', () => {
    const text = JSON.stringify(
      redact(
        {
          authorization: 'x1',
          nested: [{ apiKey: 'x2', access_token: 'x3', name: 'keep' }],
          note: 'uses Bearer abcdefgh12345 and hunter22',
          url: 'postgres://u:pw@h/db',
        },
        ['hunter22'],
      ),
    );
    for (const secret of ['x1', 'x2', 'x3', 'abcdefgh12345', 'hunter22', 'pw@'])
      expect(text).not.toContain(secret);
    expect(text).toContain('keep');
  });
});

describe('hostile text', () => {
  it('is redacted in reasonable time', () => {
    const started = performance.now();
    for (const piece of ['eyJ-', 'postgres://a:', 'Bearer ', 'sk-', 'x-api-key.'])
      redact(piece.repeat(1_000_000 / piece.length));
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

describe('configuration', () => {
  const base = {
    DATABASE_URL: 'postgres://x',
    ENCRYPTION_KEY: 'x'.repeat(40),
    NODE_ENV: 'production',
    APP_URL: 'https://app.example.com',
  };
  it('refuses unsafe production settings', () => {
    expect(parseEnv(base).secureCookies).toBe(true);
    expect(() => parseEnv({ ...base, APP_URL: 'http://app.example.com' })).toThrow('https');
    expect(() => parseEnv({ ...base, HTTP_ALLOWED_PRIVATE_HOSTS: '127.0.0.1:1' })).toThrow(
      'development setting',
    );
    expect(() => parseEnv({ ...base, ENCRYPTION_KEY: 'short' })).toThrow('ENCRYPTION_KEY');
    expect(() => parseEnv({ ...base, ENCRYPTION_KEY: 'replace-with-a-long-random-value' })).toThrow(
      'placeholder',
    );
  });
  it('only redirects to paths inside the app after signing in', () => {
    expect(safeNext('/w/abc/workflows')).toBe('/w/abc/workflows');
    for (const bad of [
      '//evil.example',
      '/\\evil.example',
      'https://evil.example',
      'javascript:alert(1)',
      null,
    ])
      expect(safeNext(bad)).toBe('/w');
  });
});
