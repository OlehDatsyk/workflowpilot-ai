const SENSITIVE_KEY =
  /^(.*[-_.])?(authorization|proxy-authorization|cookie|set-cookie|password|passwd|pwd|secret|client[-_]?secret|token|access[-_]?token|refresh[-_]?token|id[-_]?token|api[-_]?key|apikey|x-api-key|private[-_]?key|credentials?|session[-_]?id|signature)$/i;
const CAMEL_SENSITIVE = /(Password|Secret|Token|ApiKey|PrivateKey|Credential)$/;
// Lengths are bounded: these run on data from outside, which could be made to backtrack for minutes.
const PATTERNS: RegExp[] = [
  /\b(Bearer|Basic)\s+[A-Za-z0-9+/_.=~-]{8,}/gi,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bre_[A-Za-z0-9_]{16,}/g,
  /\bAIza[A-Za-z0-9_-]{30,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,500}\.[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{8,1000}/g,
  /(postgres(?:ql)?:\/\/[^:\s]{1,100}:)[^@\s]{1,200}(?=@)/gi,
];
export const REDACTED = '[redacted]';

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key) || CAMEL_SENSITIVE.test(key);
}

export function redactText(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) if (secret.length >= 4) out = out.replaceAll(secret, REDACTED);
  for (const pattern of PATTERNS)
    out = out.replace(pattern, (_m, prefix) =>
      typeof prefix === 'string' && prefix.startsWith('postgres') ? `${prefix}${REDACTED}` : REDACTED,
    );
  return out;
}

/** Deep copy with sensitive keys, known secret values and token-shaped strings removed. */
export function redact(value: unknown, secrets: readonly string[] = [], depth = 0): unknown {
  if (depth > 20) return '[too deep]';
  if (typeof value === 'string') return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((v) => redact(v, secrets, depth + 1));
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        isSensitiveKey(k) && v !== null && v !== undefined && v !== ''
          ? REDACTED
          : redact(v, secrets, depth + 1),
      ]),
    );
  return value;
}
