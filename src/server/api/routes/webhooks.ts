import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db';
import { rateLimits, webhookEndpoints, workflows } from '../../db/schema';
import { enqueueExecution } from '../../engine/enqueue';
import { decrypt, sha256, verifyWebhookSignature } from '../../security/crypto';
import { rateLimit } from '../../security/rate-limit';
import { getVersion } from '../../workflows/service';
import { ApiError, notFound } from '../errors';
import { machineRoute, readText } from '../router';
import { webhookPurpose } from './workflows';

const MAX_DEPTH = 5;
const KEPT_HEADERS = ['content-type', 'user-agent', 'x-github-event', 'x-event-type', 'x-request-id'];

machineRoute('POST', '/webhooks/:key_', async ({ request, url, params, ip }) => {
  await rateLimit(`webhook:ip:${ip}`, ip === 'direct' ? 3000 : 300, 60);
  const [row] = await db()
    .select({ endpoint: webhookEndpoints, workflow: workflows })
    .from(webhookEndpoints)
    .innerJoin(workflows, eq(workflows.id, webhookEndpoints.workflowId))
    .where(and(eq(webhookEndpoints.publicId, params.key_!), eq(workflows.enabled, true)));
  // The same answer for unknown and disabled endpoints.
  if (!row) throw notFound('Webhook');
  await rateLimit(`webhook:${row.workflow.id}`, 120, 60);

  const { definition } = await getVersion(db(), row.workflow.id, row.workflow.version);
  const trigger = definition.nodes.find((n) => n.type === 'trigger.webhook');
  if (!trigger) throw notFound('Webhook');
  const text = await readText(request, 256 * 1024);
  const signature =
    trigger.config.requireSignature === false ? null : request.headers.get('x-workflowpilot-signature');
  if (trigger.config.requireSignature !== false) {
    const secret = row.endpoint.secretEnc && decrypt(row.endpoint.secretEnc, webhookPurpose(row.workflow.id));
    if (!secret || !verifyWebhookSignature(secret, request.headers.get('x-workflowpilot-signature'), text))
      throw new ApiError(
        401,
        'BAD_SIGNATURE',
        'The X-WorkflowPilot-Signature header is missing, expired or wrong.',
      );
  }
  const depth = Math.min(
    Math.max(Number.parseInt(request.headers.get('x-workflowpilot-depth') ?? '0', 10) || 0, 0),
    1000,
  );
  if (depth > MAX_DEPTH)
    throw new ApiError(
      508,
      'LOOP_DETECTED',
      `Stopped: workflows have triggered each other more than ${MAX_DEPTH} times in a row.`,
    );

  let body: unknown = text;
  const type = request.headers.get('content-type') ?? '';
  if (/\bjson\b/i.test(type) && text) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new ApiError(400, 'INVALID_JSON', 'The body is not valid JSON.');
    }
  } else if (/^application\/x-www-form-urlencoded/i.test(type))
    body = Object.fromEntries(new URLSearchParams(text));

  const key = request.headers.get('idempotency-key');
  const run = {
    workspaceId: row.workflow.workspaceId,
    workflowId: row.workflow.id,
    version: row.workflow.version,
    trigger: 'webhook' as const,
    payload: {
      body,
      query: Object.fromEntries(url.searchParams),
      headers: Object.fromEntries(
        KEPT_HEADERS.flatMap((h) => (request.headers.get(h) ? [[h, request.headers.get(h)]] : [])),
      ),
    },
    dedupeKey: key ? `webhook:${sha256(key)}` : signature ? `signature:${sha256(signature)}` : undefined,
    depth,
  };
  // The Idempotency-Key is not covered by the signature. Without this check, a captured request
  // could be sent again with another key while its timestamp is still valid.
  const result = await db().transaction(async (tx) => {
    const fresh =
      !signature ||
      (
        await tx
          .insert(rateLimits)
          .values({
            key: `signature:${row.workflow.id}:${sha256(signature)}`,
            count: 1,
            expiresAt: sql`now() + interval '15 minutes'`,
          })
          .onConflictDoNothing()
          .returning({ key: rateLimits.key })
      ).length > 0;
    const enqueued = await enqueueExecution(tx, run);
    if (!fresh && !enqueued.duplicate)
      throw new ApiError(
        409,
        'REPLAYED',
        'This signed request was already used. Sign every request with the current time.',
      );
    return enqueued;
  });
  return Response.json({ executionId: result.id, duplicate: result.duplicate }, { status: 202 });
});
