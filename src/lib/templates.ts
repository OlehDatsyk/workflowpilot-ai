import { newNode } from './workflow/validate';
import type { Handle, NodeType, WorkflowDefinition } from './workflow/types';

type Step = [type: NodeType, label: string, config: Record<string, unknown>];

function build(
  steps: Record<string, Step>,
  links: [source: string, target: string, handle?: Handle][],
  at: Record<string, [number, number]>,
) {
  const definition: WorkflowDefinition = {
    nodes: Object.entries(steps).map(([id, [type, label, config]]) => {
      const node = newNode(type, []);
      return {
        ...node,
        id,
        label,
        config: { ...node.config, ...config },
        position: { x: at[id]![0] * 280, y: at[id]![1] * 150 },
      };
    }),
    edges: links.map(([source, target, sourceHandle = 'out'], i) => ({
      id: `e${i + 1}`,
      source,
      sourceHandle,
      target,
    })),
  };
  return definition;
}

export const blankDefinition = (): WorkflowDefinition => ({
  nodes: [newNode('trigger.manual', [])],
  edges: [],
});

/** Starting points. Every one of them runs as it is, without an integration. */
export const TEMPLATES: {
  id: string;
  name: string;
  description: string;
  create: () => WorkflowDefinition;
}[] = [
  {
    id: 'lead',
    name: 'Sort incoming leads',
    description: 'A webhook receives a lead. Large companies become a task, the rest a notification.',
    create: () =>
      build(
        {
          webhook_1: ['trigger.webhook', 'New lead', {}],
          condition_1: [
            'logic.condition',
            'More than 50 people?',
            { rules: [{ left: '{{trigger.body.employees}}', operator: 'greater_than', right: '50' }] },
          ],
          task_1: [
            'action.task',
            'Create follow-up task',
            {
              title: 'Call {{trigger.body.company}}',
              description: 'Contact: {{trigger.body.email | default: "unknown"}}',
              externalKey: 'lead-{{trigger.body.email}}',
            },
          ],
          notification_1: [
            'action.notification',
            'Tell the team',
            {
              title: 'Small lead: {{trigger.body.company}}',
              body: '{{trigger.body.email | default: "no email"}}',
            },
          ],
        },
        [
          ['webhook_1', 'condition_1'],
          ['condition_1', 'task_1', 'true'],
          ['condition_1', 'notification_1', 'false'],
        ],
        { webhook_1: [0, 0], condition_1: [1, 0], task_1: [2, -0.5], notification_1: [2, 0.7] },
      ),
  },
  {
    id: 'uptime',
    name: 'Check a website',
    description: 'Calls an address every 15 minutes, tries again twice, and warns you if it stays down.',
    create: () =>
      build(
        {
          schedule_1: ['trigger.schedule', 'Every 15 minutes', { cron: '*/15 * * * *' }],
          http_1: [
            'action.http',
            'Call the website',
            {
              url: 'https://example.com/',
              retries: 2,
              retryDelaySeconds: 10,
              timeoutSeconds: 15,
              onError: 'branch',
            },
          ],
          stop_1: [
            'logic.stop',
            'All good',
            { message: 'The website answered with {{steps.http_1.status}}.' },
          ],
          notification_1: [
            'action.notification',
            'Warn the team',
            { title: 'Website is down', body: '{{steps.http_1.error.message}}', level: 'error' },
          ],
        },
        [
          ['schedule_1', 'http_1'],
          ['http_1', 'stop_1'],
          ['http_1', 'notification_1', 'error'],
        ],
        { schedule_1: [0, 0], http_1: [1, 0], stop_1: [2, -0.5], notification_1: [2, 0.7] },
      ),
  },
  {
    id: 'orders',
    name: 'Filter a list of orders',
    description: 'Starts by hand with sample orders, keeps the unpaid ones and writes a summary.',
    create: () =>
      build(
        {
          manual_1: [
            'trigger.manual',
            'Start with orders',
            {
              sampleInput: JSON.stringify(
                {
                  orders: [
                    { id: 'SAMPLE-1', total: 120, paid: true },
                    { id: 'SAMPLE-2', total: 80, paid: false },
                    { id: 'SAMPLE-3', total: 45, paid: false },
                  ],
                },
                null,
                2,
              ),
            },
          ],
          filter_1: [
            'logic.filter',
            'Keep unpaid orders',
            {
              items: '{{trigger.body.orders}}',
              rules: [{ left: '{{item.paid}}', operator: 'is_false', right: '' }],
            },
          ],
          transform_1: [
            'action.transform',
            'Write summary',
            {
              fields: [
                {
                  key: 'summary',
                  value:
                    '{{steps.filter_1.count}} unpaid orders, first one: {{steps.filter_1.items[0].id | default: "none"}}',
                },
              ],
            },
          ],
          notification_1: [
            'action.notification',
            'Share summary',
            { title: 'Unpaid orders', body: '{{steps.transform_1.summary}}' },
          ],
        },
        [
          ['manual_1', 'filter_1'],
          ['filter_1', 'transform_1'],
          ['transform_1', 'notification_1'],
        ],
        { manual_1: [0, 0], filter_1: [1, 0], transform_1: [2, 0], notification_1: [3, 0] },
      ),
  },
];
