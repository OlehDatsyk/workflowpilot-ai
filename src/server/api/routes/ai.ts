import { and, asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { AI_TYPES } from '@/lib/integrations';
import { definitionSchema, LIMITS } from '@/lib/workflow/types';
import { explainFailure, explainWorkflow, generateWorkflow, type Complete } from '../../ai/assistant';
import { callAi, type AiProvider } from '../../ai/providers';
import { db } from '../../db';
import { executions, executionSteps, integrations } from '../../db/schema';
import { describeError, integrationPurpose } from '../../engine/actions';
import { env } from '../../env';
import { decryptJson } from '../../security/crypto';
import { rateLimit } from '../../security/rate-limit';
import { ApiError, notFound } from '../errors';
import { workspaceRoute } from '../router';

/** A provider from the workspace wins over the one configured for the whole server. */
async function findProvider(workspaceId: string) {
  const [row] = await db()
    .select()
    .from(integrations)
    .where(and(eq(integrations.workspaceId, workspaceId), inArray(integrations.type, [...AI_TYPES])))
    .orderBy(asc(integrations.createdAt))
    .limit(1);
  if (row)
    return {
      provider: row.type as AiProvider,
      model: String(row.config.model),
      apiKey: () => decryptJson<{ apiKey: string }>(row.secretEnc, integrationPurpose(workspaceId)).apiKey,
    };
  const shared = env().assistant;
  return shared && { provider: shared.provider, model: shared.model, apiKey: () => shared.apiKey };
}

async function assistant(workspaceId: string): Promise<Complete> {
  const provider = await findProvider(workspaceId);
  if (!provider)
    throw new ApiError(
      409,
      'AI_NOT_CONFIGURED',
      'No AI provider is set up. An admin can add one under Integrations.',
    );
  await rateLimit(`ai:${workspaceId}`, 20, 10 * 60);
  return async (system, prompt) => {
    try {
      const { text } = await callAi({
        provider: provider.provider,
        model: provider.model,
        apiKey: provider.apiKey(),
        system,
        prompt,
        maxTokens: 16_000,
        timeoutMs: 120_000,
      });
      return text;
    } catch (error) {
      throw new ApiError(502, 'AI_FAILED', describeError(error).message);
    }
  };
}

workspaceRoute('GET', '/ai', 'viewer', {
  handler: async ({ workspaceId }) => {
    const provider = await findProvider(workspaceId);
    return { configured: !!provider, provider: provider?.provider ?? null, model: provider?.model ?? null };
  },
});

/** Returns a proposal only. Saving it is a separate call that the user makes after reviewing. */
workspaceRoute('POST', '/ai/generate', 'editor', {
  body: z.strictObject({
    description: z.string().trim().min(10, 'Describe the workflow in a sentence or two.').max(4000),
  }),
  handler: async ({ workspaceId, body }) => ({
    proposal: await generateWorkflow(await assistant(workspaceId), body.description),
  }),
});

workspaceRoute('POST', '/ai/workflow', 'editor', {
  maxBytes: LIMITS.definitionBytes,
  body: z.strictObject({ mode: z.enum(['explain', 'improve']), definition: definitionSchema }),
  handler: async ({ workspaceId, body }) => ({
    text: await explainWorkflow(await assistant(workspaceId), body.mode, body.definition),
  }),
});

workspaceRoute('POST', '/ai/execution/:id', 'editor', {
  handler: async ({ workspaceId, params }) => {
    const [run] = await db()
      .select({
        id: executions.id,
        status: executions.status,
        errorCode: executions.errorCode,
        errorMessage: executions.errorMessage,
      })
      .from(executions)
      .where(and(eq(executions.id, params.id!), eq(executions.workspaceId, workspaceId)));
    if (!run) throw notFound('Run');
    const complete = await assistant(workspaceId);
    const steps = await db()
      .select({
        id: executionSteps.nodeKey,
        type: executionSteps.type,
        label: executionSteps.label,
        status: executionSteps.status,
        attempts: executionSteps.attempts,
        input: executionSteps.inputView,
        errorCode: executionSteps.errorCode,
        errorMessage: executionSteps.errorMessage,
      })
      .from(executionSteps)
      .where(eq(executionSteps.executionId, run.id))
      .orderBy(asc(executionSteps.position));
    // Only failed steps carry their settings; data from successful steps stays here.
    const details = {
      run,
      steps: steps.map((s) => (s.status === 'failed' ? s : { ...s, input: undefined })),
    };
    return { text: await explainFailure(complete, details) };
  },
});
