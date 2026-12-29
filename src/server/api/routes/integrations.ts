import { and, asc, count, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { INTEGRATION_TYPES, type IntegrationType } from '@/lib/integrations';
import { audit } from '../../auth/access';
import { CONNECTORS } from '../../connectors/registry';
import { db } from '../../db';
import { integrations } from '../../db/schema';
import { describeError, integrationPurpose } from '../../engine/actions';
import { decryptJson, encryptJson } from '../../security/crypto';
import { rateLimit } from '../../security/rate-limit';
import { ApiError, notFound } from '../errors';
import { workspaceRoute } from '../router';

const name = z.string().trim().min(1, 'Enter a name.').max(100);
const record = z.record(z.string(), z.unknown());

function parse(schema: z.ZodType<Record<string, unknown>>, value: unknown): Record<string, unknown> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const fields: Record<string, string> = {};
  for (const issue of result.error.issues) fields[String(issue.path[0] ?? '_')] ??= issue.message;
  throw new ApiError(400, 'INVALID_INPUT', Object.values(fields)[0]!, { fields });
}

/** Never selects the secret column, so it cannot end up in a response. */
const publicColumns = {
  id: integrations.id,
  type: integrations.type,
  name: integrations.name,
  config: integrations.config,
  lastTestAt: integrations.lastTestAt,
  lastTestOk: integrations.lastTestOk,
};

const scoped = (workspaceId: string, id: string) =>
  and(eq(integrations.id, id), eq(integrations.workspaceId, workspaceId));

const uniqueName = (error: unknown): never => {
  const code = (error as { code?: string }).code ?? (error as { cause?: { code?: string } }).cause?.code;
  if (code === '23505')
    throw new ApiError(409, 'NAME_TAKEN', 'An integration with this name already exists.', {
      fields: { name: 'An integration with this name already exists.' },
    });
  throw error;
};

workspaceRoute('GET', '/integrations', 'viewer', {
  handler: async ({ workspaceId }) => ({
    integrations: await db()
      .select(publicColumns)
      .from(integrations)
      .where(eq(integrations.workspaceId, workspaceId))
      .orderBy(asc(integrations.name)),
  }),
});

workspaceRoute('POST', '/integrations', 'admin', {
  body: z.strictObject({ type: z.enum(INTEGRATION_TYPES), name, config: record, secret: record }),
  handler: async ({ workspaceId, user, body }) => {
    const connector = CONNECTORS[body.type];
    const config = parse(connector.configSchema, body.config);
    const secret = parse(connector.secretSchema, body.secret);
    const [{ n } = { n: 0 }] = await db()
      .select({ n: count() })
      .from(integrations)
      .where(eq(integrations.workspaceId, workspaceId));
    if (n >= 100) throw new ApiError(409, 'LIMIT', 'A workspace can hold at most 100 integrations.');
    const [row] = await db()
      .insert(integrations)
      .values({
        workspaceId,
        type: body.type,
        name: body.name,
        config,
        secretEnc: encryptJson(secret, integrationPurpose(workspaceId)),
        createdBy: user.id,
      })
      .returning(publicColumns)
      .catch(uniqueName);
    await audit(db(), {
      workspaceId,
      actorId: user.id,
      action: 'integration.created',
      targetId: row!.id,
      detail: `${body.name} (${body.type})`,
    });
    return row!;
  },
});

workspaceRoute('PATCH', '/integrations/:id', 'admin', {
  body: z.strictObject({ name, config: record, secret: record.optional() }),
  handler: async ({ workspaceId, user, params, body }) => {
    const [existing] = await db().select().from(integrations).where(scoped(workspaceId, params.id!));
    if (!existing) throw notFound('Integration');
    const connector = CONNECTORS[existing.type as IntegrationType];
    const config = parse(connector.configSchema, body.config);
    // Pointing a stored credential at another server would hand it over, so it has to be entered again.
    const destination = (c: Record<string, unknown>) => JSON.stringify([c.host, c.port, c.hosts]);
    if (!body.secret && destination(config) !== destination(existing.config))
      throw new ApiError(
        400,
        'SECRET_REQUIRED',
        'Enter the password or key again, because the destination changed.',
      );
    await db()
      .update(integrations)
      .set({
        name: body.name,
        config,
        ...(body.secret
          ? {
              secretEnc: encryptJson(
                parse(connector.secretSchema, body.secret),
                integrationPurpose(workspaceId),
              ),
            }
          : {}),
        lastTestAt: null,
        lastTestOk: null,
        updatedAt: new Date(),
      })
      .where(scoped(workspaceId, params.id!))
      .catch(uniqueName);
    await audit(db(), {
      workspaceId,
      actorId: user.id,
      action: 'integration.updated',
      targetId: existing.id,
      detail: `${body.name}${body.secret ? ' (new credential)' : ''}`,
    });
  },
});

workspaceRoute('DELETE', '/integrations/:id', 'admin', {
  handler: async ({ workspaceId, user, params }) => {
    const users = await db().execute<{ name: string }>(sql`
      select distinct w.name from workflows w
      join workflow_versions v on v.workflow_id = w.id and v.version = w.version
      join workflow_nodes n on n.version_id = v.id
      where w.workspace_id = ${workspaceId} and n.config->>'integrationId' = ${params.id!} limit 5`);
    if (users.rows.length)
      throw new ApiError(
        409,
        'IN_USE',
        `Still used by: ${users.rows.map((w) => w.name).join(', ')}. Change those workflows first.`,
      );
    const [deleted] = await db()
      .delete(integrations)
      .where(scoped(workspaceId, params.id!))
      .returning({ name: integrations.name });
    if (!deleted) throw notFound('Integration');
    await audit(db(), {
      workspaceId,
      actorId: user.id,
      action: 'integration.deleted',
      targetId: params.id,
      detail: deleted.name,
    });
  },
});

workspaceRoute('POST', '/integrations/:id/test', 'admin', {
  handler: async ({ workspaceId, params }) => {
    await rateLimit(`integration-test:${workspaceId}`, 20, 60);
    const [row] = await db().select().from(integrations).where(scoped(workspaceId, params.id!));
    if (!row) throw notFound('Integration');
    const connector = CONNECTORS[row.type as IntegrationType];
    if (!connector.test)
      throw new ApiError(400, 'NOT_TESTABLE', 'This integration is checked when a workflow uses it.');
    const secret = decryptJson<Record<string, string>>(row.secretEnc, integrationPurpose(workspaceId));
    let result: { ok: boolean; message: string };
    try {
      result = { ok: true, message: await connector.test(row.config, secret, AbortSignal.timeout(20_000)) };
    } catch (error) {
      const timedOut = (error as Error)?.name === 'TimeoutError';
      result = {
        ok: false,
        message: timedOut ? 'No answer within 20 seconds.' : describeError(error).message,
      };
    }
    await db()
      .update(integrations)
      .set({ lastTestAt: new Date(), lastTestOk: result.ok })
      .where(eq(integrations.id, row.id));
    return result;
  },
});
