export const INTEGRATION_TYPES = ['smtp', 'resend', 'http', 'openai', 'anthropic', 'gemini'] as const;
export type IntegrationType = (typeof INTEGRATION_TYPES)[number];
export const EMAIL_TYPES: readonly IntegrationType[] = ['smtp', 'resend'];
export const AI_TYPES: readonly IntegrationType[] = ['openai', 'anthropic', 'gemini'];

export type Field = {
  name: string;
  label: string;
  secret?: boolean;
  kind?: 'text' | 'number' | 'list' | 'select';
  options?: { value: string; label: string }[];
  placeholder?: string;
  hint?: string;
  optional?: boolean;
  /** Show only while another field has this value. */
  when?: { field: string; equals: string };
};
export type IntegrationMeta = {
  name: string;
  category: 'Email' | 'HTTP' | 'AI';
  summary: string;
  needs: string;
  testable: boolean;
  fields: Field[];
};

const apiKey: Field = { name: 'apiKey', label: 'API key', secret: true };

export const INTEGRATION_META: Record<IntegrationType, IntegrationMeta> = {
  smtp: {
    name: 'SMTP',
    category: 'Email',
    summary: 'Send email through any mail server that supports TLS.',
    needs: 'Mail server host and login',
    testable: true,
    fields: [
      { name: 'host', label: 'Host', placeholder: 'smtp.example.com' },
      {
        name: 'port',
        label: 'Port',
        kind: 'number',
        placeholder: '587',
        hint: '465 for implicit TLS, 587 for STARTTLS.',
      },
      { name: 'username', label: 'User name', optional: true },
      { name: 'password', label: 'Password', secret: true, optional: true },
      { name: 'from', label: 'Sender', placeholder: 'Alerts <alerts@example.com>' },
    ],
  },
  resend: {
    name: 'Resend',
    category: 'Email',
    summary: 'Send email over HTTPS. Works where mail ports are blocked.',
    needs: 'Resend API key and a verified domain',
    testable: true,
    fields: [apiKey, { name: 'from', label: 'Sender', placeholder: 'Alerts <alerts@example.com>' }],
  },
  http: {
    name: 'HTTP credential',
    category: 'HTTP',
    summary: 'Sign requests to an API. The credential is only sent to the hosts you list.',
    needs: 'A token, password or API key',
    testable: false,
    fields: [
      {
        name: 'scheme',
        label: 'Type',
        kind: 'select',
        options: [
          { value: 'bearer', label: 'Bearer token' },
          { value: 'basic', label: 'User name and password' },
          { value: 'header', label: 'Custom header' },
        ],
      },
      { name: 'username', label: 'User name', when: { field: 'scheme', equals: 'basic' } },
      {
        name: 'headerName',
        label: 'Header name',
        placeholder: 'X-Api-Key',
        when: { field: 'scheme', equals: 'header' },
      },
      { name: 'value', label: 'Token, password or key', secret: true },
      {
        name: 'hosts',
        label: 'Allowed hosts',
        kind: 'list',
        placeholder: 'api.example.com',
        hint: 'Separate several with commas.',
      },
    ],
  },
  openai: {
    name: 'OpenAI',
    category: 'AI',
    summary: 'Powers the Ask AI step and the assistant.',
    needs: 'OpenAI API key',
    testable: true,
    fields: [apiKey, { name: 'model', label: 'Model', hint: 'Exact model ID from your OpenAI account.' }],
  },
  anthropic: {
    name: 'Anthropic',
    category: 'AI',
    summary: 'Powers the Ask AI step and the assistant.',
    needs: 'Anthropic API key',
    testable: true,
    fields: [
      apiKey,
      { name: 'model', label: 'Model', placeholder: 'claude-opus-5-6', hint: 'Exact model ID.' },
    ],
  },
  gemini: {
    name: 'Google Gemini',
    category: 'AI',
    summary: 'Powers the Ask AI step and the assistant.',
    needs: 'Gemini API key',
    testable: true,
    fields: [apiKey, { name: 'model', label: 'Model', hint: 'Exact model ID from Google AI Studio.' }],
  },
};
