import { describe, expect, it } from 'vitest';
import { TEMPLATES } from '@/lib/templates';
import { validateWorkflow } from '@/lib/workflow/validate';
import { chain, workflow } from '../helpers/app';

const messages = (def: Parameters<typeof validateWorkflow>[0]) =>
  validateWorkflow(def)
    .map((i) => i.message)
    .join('\n');
const note = { title: 'Hi' };

describe('workflow validation', () => {
  it('accepts a correct workflow and every template', () => {
    expect(messages(chain({ start: ['trigger.manual'], note: ['action.notification', note] }))).toBe('');
    for (const template of TEMPLATES) expect(messages(template.create()), template.name).toBe('');
  });
  it('needs exactly one trigger and a step', () => {
    expect(messages({ nodes: [], edges: [] })).toContain('Add a trigger');
    expect(messages(chain({ start: ['trigger.manual'] }))).toContain('at least one step');
    expect(messages(workflow({ a: ['trigger.manual'], b: ['trigger.schedule'] }, []))).toContain(
      'only one trigger',
    );
  });
  it('finds loops and unreachable steps', () => {
    const steps = {
      start: ['trigger.manual'],
      a: ['action.notification', note],
      b: ['action.notification', note],
    } as const;
    const def = workflow({ ...steps } as never, [
      ['start', 'a'],
      ['a', 'b'],
      ['b', 'a'],
    ]);
    expect(messages(def)).toContain('form a loop');
    expect(messages(workflow({ ...steps } as never, [['start', 'a']]))).toContain(
      'not connected to the trigger',
    );
  });
  it('rejects references to steps that do not run earlier', () => {
    const def = chain({
      start: ['trigger.manual'],
      a: ['action.notification', { title: '{{steps.b.id}}' }],
      b: ['action.notification', { title: '{{steps.ghost.id}} {{secrets.key}}' }],
    });
    const text = messages(def);
    expect(text).toContain('does not run before "a"');
    expect(text).toContain('refers to a step that does not exist');
    expect(text).toContain('must start with');
  });
  it('rejects connections from outputs that do not exist', () => {
    expect(
      messages(
        workflow(
          { start: ['trigger.manual'], a: ['action.notification', note], b: ['action.notification', note] },
          [
            ['start', 'a'],
            ['a', 'b', 'error'],
          ],
        ),
      ),
    ).toContain('output it does not have');
  });
  it('checks settings, including schedules, limits and unknown keys', () => {
    expect(
      messages(chain({ start: ['trigger.schedule', { cron: 'often' }], a: ['action.notification', note] })),
    ).toContain('Not a valid schedule');
    expect(
      messages(
        chain({ start: ['trigger.schedule', { timezone: 'Mars/Base' }], a: ['action.notification', note] }),
      ),
    ).toContain('Not a valid schedule');
    // Six fields would allow running every second.
    expect(
      messages(
        chain({ start: ['trigger.schedule', { cron: '* * * * * *' }], a: ['action.notification', note] }),
      ),
    ).toContain('Not a valid schedule');
    expect(
      validateWorkflow(
        chain({ start: ['trigger.manual'], a: ['action.notification', { ...note, retries: 99 }] }),
      ),
    ).toHaveLength(1);
    expect(
      messages(chain({ start: ['trigger.manual'], a: ['action.notification', { ...note, script: 'x' }] })),
    ).toContain('Unknown setting');
  });
  it('refuses credentials in headers', () => {
    expect(
      messages(
        chain({
          start: ['trigger.manual'],
          a: ['action.http', { url: 'https://example.com', headers: [{ key: 'Authorization', value: 'x' }] }],
        }),
      ),
    ).toContain('looks like a credential');
  });
});
