import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from 'node:crypto';
import { env } from '../env';

// --- Encryption at rest ----------------------------------------------------
// AES-256-GCM. Format: v1.<key id>.<iv>.<tag>.<ciphertext>. The purpose string is
// authenticated, so a value copied to another workspace or column does not decrypt.

type Key = { id: string; key: Buffer };
const keyCache = new Map<string, Key>();

function deriveKey(material: string): Key {
  let entry = keyCache.get(material);
  if (!entry) {
    const key = Buffer.from(hkdfSync('sha256', material, 'workflowpilot', 'secrets-at-rest', 32));
    entry = { id: createHash('sha256').update(key).digest('hex').slice(0, 8), key };
    keyCache.set(material, entry);
  }
  return entry;
}

export function encrypt(plain: string, purpose: string): string {
  const { id, key } = deriveKey(env().encryptionKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(purpose));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', id, ...[iv, cipher.getAuthTag(), data].map((b) => b.toString('base64url'))].join('.');
}

export function decrypt(value: string, purpose: string): string {
  const [version, id, iv, tag, data] = value.split('.');
  if (version !== 'v1' || !iv || !tag || data === undefined) throw new Error('Unknown secret format');
  const e = env();
  const key = [e.encryptionKey, e.encryptionKeyPrevious]
    .filter((k): k is string => !!k)
    .map(deriveKey)
    .find((k) => k.id === id);
  if (!key) throw new Error('No encryption key matches this secret');
  const decipher = createDecipheriv('aes-256-gcm', key.key, Buffer.from(iv, 'base64url'), {
    authTagLength: 16,
  });
  decipher.setAAD(Buffer.from(purpose));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

export const encryptJson = (value: unknown, purpose: string) =>
  encrypt(JSON.stringify(value ?? null), purpose);
export const decryptJson = <T = unknown>(value: string, purpose: string) =>
  JSON.parse(decrypt(value, purpose)) as T;

// --- Tokens and signatures -------------------------------------------------

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

export function signWebhook(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

/** Header format: `t=<unix seconds>,v1=<hex hmac of "t.body">`. */
export function verifyWebhookSignature(
  secret: string,
  header: string | null,
  body: string,
  now = Date.now(),
): boolean {
  const match = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(header?.trim() ?? '');
  if (!match) return false;
  const timestamp = Number(match[1]);
  if (Math.abs(now / 1000 - timestamp) > 300) return false;
  return safeEqual(signWebhook(secret, timestamp, body), match[2]!);
}

// --- Passwords -------------------------------------------------------------

const SCRYPT = { N: 2 ** 16, r: 8, p: 2 };
// Each hash needs 64 MB, so only two run at once.
let active = 0;
const waiting: (() => void)[] = [];

async function derive(password: string, salt: Buffer, params: { N: number; r: number; p: number }) {
  if (active >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
  else active++;
  try {
    return await new Promise<Buffer>((resolve, reject) =>
      scrypt(
        password.normalize('NFKC'),
        salt,
        32,
        { ...params, maxmem: 256 * params.N * params.r },
        (err, key) => (err ? reject(err) : resolve(key)),
      ),
    );
  } finally {
    // Hand the slot to the next caller, or free it.
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

let dummyHash: Promise<string> | undefined;
/** Pass `null` for an unknown account: the same work is done, so timing does not reveal it. */
export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  const hash = stored ?? (await (dummyHash ??= hashPassword(randomToken())));
  const [scheme, N, r, p, salt, key] = hash.split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const derived = await derive(password, Buffer.from(salt, 'base64url'), {
    N: Number(N),
    r: Number(r),
    p: Number(p),
  });
  const expected = Buffer.from(key, 'base64url');
  return expected.length === derived.length && timingSafeEqual(expected, derived) && stored !== null;
}
