import { OutboundError, safeRequest, type SafeResponse } from '../security/safe-http';

export type AiProvider = 'openai' | 'anthropic' | 'gemini';
export type AiRequest = {
  provider: AiProvider;
  apiKey: string;
  model: string;
  system: string;
  prompt: string;
  maxTokens: number;
  timeoutMs: number;
  signal?: AbortSignal;
};
export type AiResponse = { text: string; model: string };

export class AiError extends Error {
  constructor(
    message: string,
    public retryable: boolean,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

type Json = Record<string, unknown>;
type Adapter = {
  label: string;
  headers: (apiKey: string) => Record<string, string>;
  modelUrl: (model: string) => string;
  request: (r: AiRequest) => { url: string; body: Json };
  /** Returns the text, or throws when the answer is incomplete or refused. */
  read: (data: Json) => string;
  checkModel: (apiKey: string, model: string, signal: AbortSignal) => Promise<void>;
};

const TRUNCATED =
  'The AI answer was cut off because it reached the token limit. Raise the limit or shorten the prompt.';
const REFUSED = 'The AI provider declined to answer this request.';

function adapter(def: Omit<Adapter, 'checkModel'>): Adapter {
  return {
    ...def,
    checkModel: async (apiKey, model, signal) => {
      const response = await safeRequest({
        url: def.modelUrl(model),
        method: 'GET',
        privateHeaders: def.headers(apiKey),
        timeoutMs: 15_000,
        signal,
      });
      ensureOk(def.label, response);
    },
  };
}

function ensureOk(label: string, response: SafeResponse) {
  const { status } = response;
  if (status >= 200 && status < 300) return;
  if (status === 401 || status === 403) throw new AiError(`${label} rejected the API key.`, false);
  if (status === 404)
    throw new AiError(`${label} does not know this model, or your key cannot use it.`, false);
  if (status === 429)
    throw new AiError(`${label} is limiting requests, or the account has no credit left.`, true);
  throw new AiError(`${label} returned an error (${status}).`, status >= 500);
}

export const AI_PROVIDERS: Record<AiProvider, Adapter> = {
  openai: adapter({
    label: 'OpenAI',
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    modelUrl: (model) => `https://api.openai.com/v1/models/${encodeURIComponent(model)}`,
    request: (r) => ({
      url: 'https://api.openai.com/v1/chat/completions',
      body: {
        model: r.model,
        max_completion_tokens: r.maxTokens,
        messages: [
          ...(r.system ? [{ role: 'system', content: r.system }] : []),
          { role: 'user', content: r.prompt },
        ],
      },
    }),
    read: (data) => {
      const choice = (data.choices as Json[] | undefined)?.[0];
      const message = choice?.message as Json | undefined;
      if (choice?.finish_reason === 'length') throw new AiError(TRUNCATED, false);
      if (choice?.finish_reason === 'content_filter' || message?.refusal) throw new AiError(REFUSED, false);
      return typeof message?.content === 'string' ? message.content : '';
    },
  }),
  anthropic: adapter({
    label: 'Anthropic',
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2026-10-21' }),
    modelUrl: (model) => `https://api.anthropic.com/v1/models/${encodeURIComponent(model)}`,
    request: (r) => ({
      url: 'https://api.anthropic.com/v1/messages',
      body: {
        model: r.model,
        max_tokens: r.maxTokens,
        ...(r.system ? { system: r.system } : {}),
        messages: [{ role: 'user', content: r.prompt }],
      },
    }),
    read: (data) => {
      if (data.stop_reason === 'max_tokens') throw new AiError(TRUNCATED, false);
      if (data.stop_reason === 'refusal') throw new AiError(REFUSED, false);
      // Thinking blocks can come first, so pick text blocks by type.
      return ((data.content as Json[] | undefined) ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => String(block.text ?? ''))
        .join('');
    },
  }),
  gemini: adapter({
    label: 'Google Gemini',
    headers: (key) => ({ 'x-goog-api-key': key }),
    modelUrl: (model) =>
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`,
    request: (r) => ({
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(r.model)}:generateContent`,
      body: {
        ...(r.system ? { systemInstruction: { parts: [{ text: r.system }] } } : {}),
        contents: [{ role: 'user', parts: [{ text: r.prompt }] }],
        generationConfig: { maxOutputTokens: r.maxTokens },
      },
    }),
    read: (data) => {
      const candidate = (data.candidates as Json[] | undefined)?.[0];
      if (candidate?.finishReason === 'MAX_TOKENS') throw new AiError(TRUNCATED, false);
      if (!candidate || (candidate.finishReason && candidate.finishReason !== 'STOP'))
        throw new AiError(REFUSED, false);
      const parts = ((candidate.content as Json | undefined)?.parts as Json[] | undefined) ?? [];
      return parts
        .filter((part) => !part.thought)
        .map((part) => String(part.text ?? ''))
        .join('');
    },
  }),
};

export async function callAi(request: AiRequest): Promise<AiResponse> {
  const provider = AI_PROVIDERS[request.provider];
  const { url, body } = provider.request(request);
  const response = await safeRequest({
    url,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    privateHeaders: provider.headers(request.apiKey),
    body: JSON.stringify(body),
    timeoutMs: request.timeoutMs,
    signal: request.signal,
  });
  ensureOk(provider.label, response);
  let data: Json;
  try {
    data = JSON.parse(response.text) as Json;
  } catch {
    throw new OutboundError('NETWORK', `${provider.label} sent an answer that could not be read.`, true);
  }
  const text = provider.read(data).trim();
  if (!text) throw new AiError(`${provider.label} returned an empty answer.`, true);
  return { text, model: request.model };
}
