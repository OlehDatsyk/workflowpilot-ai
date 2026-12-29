import { z } from 'zod';
import { asText, render, type Scope } from './template';

export const OPERATORS = {
  equals: 'equals',
  not_equals: 'does not equal',
  contains: 'contains',
  not_contains: 'does not contain',
  starts_with: 'starts with',
  ends_with: 'ends with',
  greater_than: 'is greater than',
  greater_or_equal: 'is at least',
  less_than: 'is less than',
  less_or_equal: 'is at most',
  is_empty: 'is empty',
  is_not_empty: 'is not empty',
  is_true: 'is true',
  is_false: 'is false',
} as const;
export type Operator = keyof typeof OPERATORS;
export const UNARY: readonly Operator[] = ['is_empty', 'is_not_empty', 'is_true', 'is_false'];

export const ruleSchema = z.strictObject({
  left: z.string().min(1, 'Choose the value to check.').max(2000),
  operator: z.enum(Object.keys(OPERATORS) as [Operator, ...Operator[]]),
  right: z.string().max(2000).default(''),
});
export type Rule = z.infer<typeof ruleSchema>;

const isEmpty = (v: unknown) =>
  v === undefined ||
  v === null ||
  v === '' ||
  (Array.isArray(v) && v.length === 0) ||
  (typeof v === 'object' && v !== null && Object.keys(v).length === 0);

const toNumber = (v: unknown) => (typeof v === 'number' ? v : Number(asText(v).trim() || NaN));

function compareNumbers(left: unknown, right: unknown, test: (a: number, b: number) => boolean) {
  let a = toNumber(left);
  let b = toNumber(right);
  if (Number.isNaN(a) && Number.isNaN(b)) {
    a = Date.parse(asText(left));
    b = Date.parse(asText(right));
  }
  if (Number.isNaN(a) || Number.isNaN(b))
    throw new Error(
      `Cannot compare "${asText(left).slice(0, 60)}" and "${asText(right).slice(0, 60)}" as numbers or dates.`,
    );
  return test(a, b);
}

/** Missing values are treated as empty here, so "is empty" works on absent fields. */
export function evaluateRule(rule: Rule, scope: Scope): boolean {
  const left = render(rule.left, scope, false);
  const right = UNARY.includes(rule.operator) ? undefined : render(rule.right, scope, false);
  const includes = () =>
    Array.isArray(left)
      ? left.some((v) => asText(v) === asText(right))
      : asText(left).includes(asText(right));
  switch (rule.operator) {
    case 'equals':
      return asText(left) === asText(right);
    case 'not_equals':
      return asText(left) !== asText(right);
    case 'contains':
      return includes();
    case 'not_contains':
      return !includes();
    case 'starts_with':
      return asText(left).startsWith(asText(right));
    case 'ends_with':
      return asText(left).endsWith(asText(right));
    case 'greater_than':
      return compareNumbers(left, right, (a, b) => a > b);
    case 'greater_or_equal':
      return compareNumbers(left, right, (a, b) => a >= b);
    case 'less_than':
      return compareNumbers(left, right, (a, b) => a < b);
    case 'less_or_equal':
      return compareNumbers(left, right, (a, b) => a <= b);
    case 'is_empty':
      return isEmpty(left);
    case 'is_not_empty':
      return !isEmpty(left);
    case 'is_true':
      return left === true || left === 'true';
    case 'is_false':
      return left === false || left === 'false';
  }
}

export const evaluateRules = (rules: Rule[], match: 'all' | 'any', scope: Scope) =>
  match === 'all' ? rules.every((r) => evaluateRule(r, scope)) : rules.some((r) => evaluateRule(r, scope));
