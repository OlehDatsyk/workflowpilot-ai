/**
 * `{{ path | filter: "arg" }}` templates. Paths only read own properties of plain
 * data; there is no expression evaluation, so a template cannot run code.
 */
export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateError';
  }
}

export type Scope = Record<string, unknown>;
const EXPRESSION = /\{\{([^{}]*)\}\}/g;
const PATH = /^[A-Za-z_][\w-]*(\.[\w-]+|\[\d+\])*$/;
export const FILTERS = [
  'default',
  'upper',
  'lower',
  'trim',
  'json',
  'number',
  'date',
  'length',
  'join',
  'first',
  'last',
];

type Parsed = { path: string[]; filters: { name: string; arg?: string }[] };

export function parseExpression(source: string): Parsed {
  // Split on pipes that are outside double quotes.
  const parts = source.match(/(?:"[^"]*"|[^|"])+/g)?.map((s) => s.trim()) ?? [];
  const rawPath = parts[0] ?? '';
  if (!PATH.test(rawPath))
    throw new TemplateError(
      `"{{${source}}}" is not a valid reference. Use a path such as {{trigger.body.email}}.`,
    );
  const filters = parts.slice(1).map((part) => {
    const match = /^([a-z]+)(?:\s*:\s*"([^"]*)")?$/.exec(part);
    if (!match || !FILTERS.includes(match[1]!))
      throw new TemplateError(
        `Unknown format "${part}" in "{{${source}}}". Available: ${FILTERS.join(', ')}.`,
      );
    return { name: match[1]!, arg: match[2] };
  });
  return { path: rawPath.split(/[.[\]]+/).filter(Boolean), filters };
}

export function lookup(scope: unknown, path: string[]): unknown {
  let current = scope;
  for (const part of path) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part)) return undefined;
    current = (current as Scope)[part];
  }
  return current;
}

export const asText = (value: unknown): string =>
  value === null || value === undefined
    ? ''
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);

function applyFilter(value: unknown, name: string, arg: string | undefined): unknown {
  switch (name) {
    case 'default':
      return value === undefined || value === null || value === '' ? (arg ?? '') : value;
    case 'upper':
      return asText(value).toUpperCase();
    case 'lower':
      return asText(value).toLowerCase();
    case 'trim':
      return asText(value).trim();
    case 'json':
      return JSON.stringify(value ?? null);
    case 'number': {
      const number = typeof value === 'number' ? value : Number(asText(value).trim() || NaN);
      if (!Number.isFinite(number))
        throw new TemplateError(`"${asText(value).slice(0, 60)}" is not a number.`);
      return number;
    }
    case 'date': {
      const date = new Date(typeof value === 'number' ? value : asText(value));
      if (Number.isNaN(date.getTime()))
        throw new TemplateError(`"${asText(value).slice(0, 60)}" is not a date.`);
      return arg === 'date' ? date.toISOString().slice(0, 10) : date.toISOString();
    }
    case 'length':
      return Array.isArray(value) ? value.length : asText(value).length;
    case 'join':
      return Array.isArray(value) ? value.map(asText).join(arg ?? ', ') : asText(value);
    case 'first':
      return Array.isArray(value) ? value[0] : value;
    case 'last':
      return Array.isArray(value) ? value.at(-1) : value;
  }
  return value;
}

export function evaluate(source: string, scope: Scope, strict = true): unknown {
  const { path, filters } = parseExpression(source);
  let value = lookup(scope, path);
  if (value === undefined && strict && filters[0]?.name !== 'default')
    throw new TemplateError(
      `"{{${source.trim()}}}" has no value in this run. Check the path, or add | default: "…".`,
    );
  for (const filter of filters) value = applyFilter(value, filter.name, filter.arg);
  return value;
}

/** Limits what one setting can grow to, so that repeating a large value cannot exhaust memory. */
const MAX_RENDERED = 2_000_000;
class Budget {
  private left = MAX_RENDERED;
  spend(value: unknown) {
    this.left -= asText(value).length;
    if (this.left < 0) throw new TemplateError('The inserted data is too large (over 2 MB in one step).');
  }
}

function renderWith(template: string, scope: Scope, strict: boolean, budget: Budget): unknown {
  const whole = /^\s*\{\{([^{}]*)\}\}\s*$/.exec(template);
  if (whole) {
    const value = evaluate(whole[1]!, scope, strict);
    budget.spend(value);
    return value;
  }
  return template.replace(EXPRESSION, (_m, source: string) => {
    const text = asText(evaluate(source, scope, strict));
    budget.spend(text);
    return text;
  });
}

/** A string that is a single expression keeps its data type; otherwise the result is text. */
export const render = (template: string, scope: Scope, strict = true): unknown =>
  renderWith(template, scope, strict, new Budget());
export const renderText = (template: string, scope: Scope, strict = true) =>
  asText(render(template, scope, strict));

/** Renders every string inside a JSON value. Rendered data is never parsed as a template again. */
export function renderDeep(value: unknown, scope: Scope, budget = new Budget()): unknown {
  if (typeof value === 'string') return renderWith(value, scope, true, budget);
  if (Array.isArray(value)) return value.map((v) => renderDeep(v, scope, budget));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renderDeep(v, scope, budget)]));
  return value;
}

/** Every expression found in a config value, for validation. */
export function expressionsIn(value: unknown): string[] {
  if (typeof value === 'string') return [...value.matchAll(EXPRESSION)].map((m) => m[1]!);
  if (Array.isArray(value)) return value.flatMap(expressionsIn);
  if (value && typeof value === 'object') return Object.values(value).flatMap(expressionsIn);
  return [];
}
