'use client';

import { useRef } from 'react';
import { Plus, X } from 'lucide-react';
import { OPERATORS, UNARY, type Operator, type Rule } from '@/lib/workflow/conditions';
import { AI_TYPES, EMAIL_TYPES, type IntegrationType } from '@/lib/integrations';
import type { NodeType } from '@/lib/workflow/types';
import type { Issue } from '@/lib/workflow/validate';
import { Button, Field, SelectField, TextField } from '../ui';

export type IntegrationOption = { id: string; type: IntegrationType; name: string };
type Config = Record<string, unknown>;
export type FormProps = {
  type: NodeType;
  config: Config;
  onChange: (patch: Config) => void;
  issues: Issue[];
  /** References to earlier steps that can be inserted. */
  references: string[];
  integrations: IntegrationOption[];
  readOnly: boolean;
  webhook?: React.ReactNode;
};

/** Text input with a menu that inserts data from earlier steps at the cursor. */
function DataInput({
  label,
  value,
  onChange,
  references,
  error,
  hint,
  optional,
  multiline,
  placeholder,
  mono,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  references: string[];
  error?: string;
  hint?: string;
  optional?: boolean;
  multiline?: boolean;
  placeholder?: string;
  mono?: boolean;
}) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const Tag = multiline ? 'textarea' : 'input';
  return (
    <Field label={label} error={error} hint={hint} optional={optional}>
      {(field) => (
        <div>
          <Tag
            {...field}
            ref={ref}
            value={value}
            placeholder={placeholder}
            onChange={(e) => onChange(e.target.value)}
            className={`control ${multiline ? 'min-h-24' : ''} ${mono ? 'font-mono text-sm' : ''}`}
          />
          {references.length > 0 && (
            <select
              aria-label={`Insert data into ${label}`}
              className="mt-1 max-w-full rounded border border-line bg-sunken px-1.5 py-1 text-xs text-muted"
              value=""
              onChange={(e) => {
                const at = ref.current?.selectionStart ?? value.length;
                const end = ref.current?.selectionEnd ?? at;
                onChange(`${value.slice(0, at)}{{${e.target.value}}}${value.slice(end)}`);
              }}
            >
              <option value="">Insert data…</option>
              {references.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          )}
        </div>
      )}
    </Field>
  );
}

function Pairs({
  label,
  addLabel,
  keyLabel,
  value,
  onChange,
  references,
  issues,
  field,
}: {
  label: string;
  addLabel: string;
  keyLabel: string;
  value: { key: string; value: string }[];
  onChange: (value: { key: string; value: string }[]) => void;
  references: string[];
  issues: Issue[];
  field: string;
}) {
  const set = (i: number, patch: object) =>
    onChange(value.map((item, j) => (j === i ? { ...item, ...patch } : item)));
  const general = issues.find((issue) => issue.field === field);
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-sm font-medium">{label}</legend>
      {value.map((item, i) => (
        <div key={i} className="flex flex-col gap-2 border-l-2 border-line pl-3">
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <TextField
                label={keyLabel}
                value={item.key}
                onChange={(e) => set(i, { key: e.target.value })}
                error={issues.find((x) => x.field === `${field}.${i}.key`)?.message}
              />
            </div>
            <Button
              small
              variant="quiet"
              aria-label={`Remove ${item.key || keyLabel}`}
              onClick={() => onChange(value.filter((_, j) => j !== i))}
            >
              <X className="size-4" />
            </Button>
          </div>
          <DataInput
            label="Value"
            value={item.value}
            onChange={(v) => set(i, { value: v })}
            references={references}
          />
        </div>
      ))}
      {general && <p className="text-sm text-bad">{general.message}</p>}
      <Button small className="self-start" onClick={() => onChange([...value, { key: '', value: '' }])}>
        <Plus className="size-4" /> {addLabel}
      </Button>
    </fieldset>
  );
}

function Rules({
  config,
  onChange,
  references,
  issues,
}: Pick<FormProps, 'config' | 'onChange' | 'references' | 'issues'>) {
  const rules = (config.rules as Rule[] | undefined) ?? [];
  const set = (i: number, patch: Partial<Rule>) =>
    onChange({ rules: rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <>
      {rules.length > 1 && (
        <SelectField
          label="Match"
          value={String(config.match)}
          onChange={(e) => onChange({ match: e.target.value })}
          options={[
            { value: 'all', label: 'All rules are true' },
            { value: 'any', label: 'At least one rule is true' },
          ]}
        />
      )}
      {rules.map((rule, i) => (
        <fieldset key={i} className="flex flex-col gap-2 border-l-2 border-line pl-3">
          <legend className="sr-only">Rule {i + 1}</legend>
          <DataInput
            label="Value"
            value={rule.left}
            onChange={(left) => set(i, { left })}
            references={references}
            placeholder="{{trigger.body.amount}}"
            error={issues.find((x) => x.field === `rules.${i}.left`)?.message}
          />
          <SelectField
            label="Check"
            value={rule.operator}
            onChange={(e) => set(i, { operator: e.target.value as Operator })}
            options={Object.entries(OPERATORS).map(([value, label]) => ({ value, label }))}
          />
          {!UNARY.includes(rule.operator) && (
            <DataInput
              label="Compare with"
              value={rule.right}
              onChange={(right) => set(i, { right })}
              references={references}
            />
          )}
          {rules.length > 1 && (
            <Button
              small
              variant="quiet"
              className="self-start"
              onClick={() => onChange({ rules: rules.filter((_, j) => j !== i) })}
            >
              <X className="size-4" /> Remove rule
            </Button>
          )}
        </fieldset>
      ))}
      <Button
        small
        className="self-start"
        onClick={() => onChange({ rules: [...rules, { left: '', operator: 'equals', right: '' }] })}
      >
        <Plus className="size-4" /> Add rule
      </Button>
    </>
  );
}

const PRESETS = [
  { value: '*/15 * * * *', label: 'Every 15 minutes' },
  { value: '0 * * * *', label: 'Every hour' },
  { value: '0 9 * * *', label: 'Every day at 9:00' },
  { value: '0 9 * * 1-5', label: 'Weekdays at 9:00' },
  { value: '0 9 * * 1', label: 'Mondays at 9:00' },
  { value: '0 9 1 * *', label: 'First day of the month at 9:00' },
];

export function ConfigForm({
  type,
  config,
  onChange,
  issues,
  references,
  integrations,
  readOnly,
  webhook,
}: FormProps) {
  const text = (name: string) => String(config[name] ?? '');
  const error = (name: string) => issues.find((i) => i.field === name)?.message;
  const data = (name: string, label: string, extra: Partial<Parameters<typeof DataInput>[0]> = {}) => (
    <DataInput
      label={label}
      value={text(name)}
      onChange={(v) => onChange({ [name]: v })}
      references={references}
      error={error(name)}
      {...extra}
    />
  );
  const select = (name: string, label: string, options: [string, string][], hint?: string) => (
    <SelectField
      label={label}
      hint={hint}
      value={text(name)}
      onChange={(e) => onChange({ [name]: e.target.value })}
      error={error(name)}
      options={options.map(([value, l]) => ({ value, label: l }))}
    />
  );
  const number = (name: string, label: string, min: number, max: number) => (
    <TextField
      label={label}
      type="number"
      min={min}
      max={max}
      value={config[name] === undefined ? '' : String(config[name])}
      onChange={(e) => onChange({ [name]: e.target.value === '' ? undefined : Number(e.target.value) })}
      error={error(name)}
    />
  );
  const integration = (types: readonly IntegrationType[], label: string, none: string) => {
    const fitting = integrations.filter((i) => types.includes(i.type));
    return select(
      'integrationId',
      label,
      [['', none], ...fitting.map((i): [string, string] => [i.id, i.name])],
      fitting.length ? undefined : 'None set up yet. An admin can add one under Integrations.',
    );
  };

  return (
    <fieldset disabled={readOnly} className="flex min-w-0 flex-col gap-4">
      <legend className="sr-only">Settings</legend>
      {type === 'trigger.manual' && (
        <Field
          label="Default input"
          optional
          hint="JSON. Available to steps as {{trigger.body}}."
          error={error('sampleInput')}
        >
          {(field) => (
            <textarea
              {...field}
              className="control min-h-40 font-mono text-sm"
              value={text('sampleInput')}
              onChange={(e) => onChange({ sampleInput: e.target.value })}
              spellCheck={false}
            />
          )}
        </Field>
      )}
      {type === 'trigger.schedule' && (
        <>
          <SelectField
            label="Repeat"
            value={PRESETS.some((p) => p.value === config.cron) ? text('cron') : ''}
            onChange={(e) => e.target.value && onChange({ cron: e.target.value })}
            options={[...PRESETS, { value: '', label: 'Custom' }]}
          />
          <TextField
            label="Cron expression"
            className="font-mono"
            value={text('cron')}
            onChange={(e) => onChange({ cron: e.target.value })}
            error={error('cron')}
            hint="Minute, hour, day of month, month, day of week."
          />
          <TextField
            label="Time zone"
            list="time-zones"
            value={text('timezone')}
            onChange={(e) => onChange({ timezone: e.target.value })}
            error={error('timezone')}
          />
          <datalist id="time-zones">
            {['UTC', ...Intl.supportedValuesOf('timeZone')].map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
        </>
      )}
      {type === 'trigger.webhook' && (
        <>
          <label className="flex items-start gap-2.5">
            <input
              type="checkbox"
              className="mt-1 size-4 accent-(--accent)"
              checked={config.requireSignature !== false}
              onChange={(e) => onChange({ requireSignature: e.target.checked })}
            />
            <span>
              Require a signature
              <span className="block text-sm text-muted">
                Without it, anyone who learns the address can start this workflow.
              </span>
            </span>
          </label>
          {webhook}
        </>
      )}
      {type === 'action.http' && (
        <>
          {select(
            'method',
            'Method',
            ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].map((m) => [m, m]),
          )}
          {data('url', 'Address', { placeholder: 'https://api.example.com/items' })}
          {integration(['http'], 'Credential', 'No credential')}
          <Pairs
            label="Headers"
            addLabel="Add header"
            keyLabel="Header"
            value={(config.headers as []) ?? []}
            onChange={(headers) => onChange({ headers })}
            references={references}
            issues={issues}
            field="headers"
          />
          {!['GET', 'HEAD'].includes(text('method')) &&
            select('bodyType', 'Body', [
              ['none', 'None'],
              ['json', 'JSON'],
              ['text', 'Text'],
            ])}
          {config.bodyType !== 'none' &&
            !['GET', 'HEAD'].includes(text('method')) &&
            data('body', 'Body content', {
              multiline: true,
              mono: true,
              placeholder: '{ "name": "{{trigger.body.name}}" }',
              hint:
                config.bodyType === 'json'
                  ? 'Put quotes around each {{…}}. Numbers and lists keep their type.'
                  : undefined,
            })}
        </>
      )}
      {type === 'action.email' && (
        <>
          {integration(EMAIL_TYPES, 'Send with', 'Choose an email integration')}
          {data('to', 'To', { hint: 'Separate several addresses with commas.' })}
          {data('subject', 'Subject')}
          {data('body', 'Message', { multiline: true })}
        </>
      )}
      {type === 'action.task' && (
        <>
          {data('title', 'Title')}
          {data('description', 'Description', { multiline: true, optional: true })}
          {select('status', 'Status', [
            ['open', 'Open'],
            ['in_progress', 'In progress'],
            ['done', 'Done'],
          ])}
          {data('externalKey', 'Key', {
            optional: true,
            hint: 'A later run with the same key updates this task instead of adding one.',
          })}
        </>
      )}
      {type === 'action.transform' && (
        <Pairs
          label="Fields"
          addLabel="Add field"
          keyLabel="Field"
          value={(config.fields as []) ?? []}
          onChange={(fields) => onChange({ fields })}
          references={references}
          issues={issues}
          field="fields"
        />
      )}
      {type === 'action.notification' && (
        <>
          {data('title', 'Title')}
          {data('body', 'Message', { multiline: true, optional: true })}
          {select('level', 'Type', [
            ['info', 'Info'],
            ['success', 'Success'],
            ['warning', 'Warning'],
            ['error', 'Error'],
          ])}
        </>
      )}
      {type === 'action.ai' && (
        <>
          {integration(AI_TYPES, 'Provider', 'Choose an AI integration')}
          {data('instructions', 'Instructions', {
            multiline: true,
            optional: true,
            hint: 'How the AI should behave.',
          })}
          {data('prompt', 'Prompt', { multiline: true })}
          {number('maxTokens', 'Token limit', 16, 16000)}
          <p className="text-sm text-muted">
            Every run is billed by your provider. Treat the answer as unchecked text in later steps.
          </p>
        </>
      )}
      {type === 'logic.filter' && data('items', 'List', { placeholder: '{{steps.http_1.body.items}}' })}
      {(type === 'logic.condition' || type === 'logic.filter') && (
        <Rules
          config={config}
          onChange={onChange}
          references={type === 'logic.filter' ? ['item', ...references] : references}
          issues={issues}
        />
      )}
      {type === 'logic.stop' && (
        <>
          {select('outcome', 'End as', [
            ['success', 'Success'],
            ['failure', 'Failure'],
          ])}
          {data('message', 'Message', { optional: true })}
        </>
      )}
      {type.startsWith('action.') && (
        <details
          className="border-t border-line pt-3"
          open={issues.some((i) => /^(retries|retryDelay|timeout)/.test(i.field ?? '')) || undefined}
        >
          <summary className="text-sm font-medium">If something goes wrong</summary>
          <div className="mt-3 flex flex-col gap-3">
            {select('onError', 'When this step fails', [
              ['fail', 'Stop the run as failed'],
              ['continue', 'Carry on with the next step'],
              ['branch', 'Take the “On error” path'],
            ])}
            {type !== 'action.transform' && (
              <>
                {number('retries', 'Extra attempts', 0, 5)}
                {number('retryDelaySeconds', 'Wait before the first retry (seconds)', 1, 300)}
                {number('timeoutSeconds', 'Time limit per attempt (seconds)', 1, 120)}
                <p className="text-sm text-muted">
                  Only temporary problems are retried, and the wait doubles each time.
                  {type === 'action.http' &&
                    ' A repeated request can take effect twice unless the other system honours the Idempotency-Key header.'}
                </p>
              </>
            )}
          </div>
        </details>
      )}
    </fieldset>
  );
}
