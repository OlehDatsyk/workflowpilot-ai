import { describe, expect, it } from 'vitest';
import { evaluateRules, type Rule } from '@/lib/workflow/conditions';
import { render, renderDeep, TemplateError } from '@/lib/workflow/template';

const scope = {
  trigger: { body: { name: 'Ada', n: 3, tags: ['a', 'b'], empty: '', evil: '{{trigger.body.name}}' } },
};

describe('templates', () => {
  it('keeps the type of a single expression and joins text otherwise', () => {
    expect(render('{{trigger.body.n}}', scope)).toBe(3);
    expect(render('{{ trigger.body.tags }}', scope)).toEqual(['a', 'b']);
    expect(render('Hi {{trigger.body.name}} ({{trigger.body.n}})', scope)).toBe('Hi Ada (3)');
    expect(render('{{trigger.body.tags[1]}}', scope)).toBe('b');
  });
  it('fails on missing values unless there is a default', () => {
    expect(() => render('{{trigger.body.nope}}', scope)).toThrow(TemplateError);
    expect(render('{{trigger.body.nope | default: "x"}}', scope)).toBe('x');
    expect(render('{{trigger.body.empty | default: "a | b"}}', scope)).toBe('a | b');
  });
  it('applies formats', () => {
    expect(render('{{trigger.body.name | upper}}', scope)).toBe('ADA');
    expect(render('{{trigger.body.tags | join: "-"}}', scope)).toBe('a-b');
    expect(render('{{trigger.body.tags | length}}', scope)).toBe(2);
    expect(() => render('{{trigger.body.name | number}}', scope)).toThrow('not a number');
    expect(() => render('{{trigger.body.name | exec}}', scope)).toThrow('Unknown format');
  });
  it('cannot reach prototypes, call functions or evaluate inserted text', () => {
    for (const path of [
      'constructor',
      'trigger.constructor.name',
      'trigger.__proto__',
      'trigger.body.tags.map',
    ])
      expect(() => render(`{{${path}}}`, scope)).toThrow(TemplateError);
    expect(() => render('{{1+1}}', scope)).toThrow('not a valid reference');
    expect(render('{{trigger.body.evil}}', scope)).toBe('{{trigger.body.name}}');
  });
  it('stops when repeated data would exhaust memory', () => {
    const big = { trigger: { body: 'x'.repeat(900_000) } };
    expect(render('{{trigger.body}}', big)).toHaveLength(900_000);
    expect(() => render('{{trigger.body}} '.repeat(1000), big)).toThrow('too large');
    expect(() => renderDeep(Array(1000).fill('{{trigger.body}}'), big)).toThrow('too large');
  });
  it('fills JSON without letting data change its structure', () => {
    const data = { trigger: { body: { name: '","admin":true,"x":"' } } };
    expect(renderDeep({ user: '{{trigger.body.name}}' }, data)).toEqual({ user: '","admin":true,"x":"' });
  });
});

describe('conditions', () => {
  const check = (left: string, operator: Rule['operator'], right = '') =>
    evaluateRules([{ left, operator, right }], 'all', scope);
  it('compares text, numbers, dates and lists', () => {
    expect(check('{{trigger.body.n}}', 'equals', '3')).toBe(true);
    expect(check('{{trigger.body.n}}', 'greater_than', '10')).toBe(false);
    expect(check('2026-01-02', 'greater_than', '2026-01-01')).toBe(true);
    expect(check('{{trigger.body.tags}}', 'contains', 'b')).toBe(true);
    expect(check('{{trigger.body.nope}}', 'is_empty')).toBe(true);
  });
  it('reports values that cannot be compared instead of guessing', () => {
    expect(() => check('{{trigger.body.name}}', 'less_than', '5')).toThrow('Cannot compare');
  });
  it('supports all and any', () => {
    const rules: Rule[] = [
      { left: '1', operator: 'equals', right: '1' },
      { left: '1', operator: 'equals', right: '2' },
    ];
    expect(evaluateRules(rules, 'all', scope)).toBe(false);
    expect(evaluateRules(rules, 'any', scope)).toBe(true);
  });
});
