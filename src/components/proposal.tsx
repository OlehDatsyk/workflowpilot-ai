'use client';

import { NODE_META } from '@/lib/workflow/nodes';
import type { WorkflowDefinition } from '@/lib/workflow/types';
import { topologicalOrder, type Issue } from '@/lib/workflow/validate';

export type Proposal = {
  name: string;
  description: string;
  notes: string[];
  definition: WorkflowDefinition;
  issues: Issue[];
};
const HANDLE = { out: 'then', true: 'if true', false: 'if false', error: 'on error' };

/** Shows every setting the AI chose, so that approval is an informed decision. */
export function ProposalPreview({ proposal }: { proposal: Proposal }) {
  const { order } = topologicalOrder(proposal.definition);
  const label = (id: string) => proposal.definition.nodes.find((n) => n.id === id)?.label ?? id;
  return (
    <>
      <h2 className="text-lg">{proposal.name}</h2>
      <p className="max-w-prose text-muted">{proposal.description}</p>
      <ol className="mt-4 flex flex-col gap-1.5">
        {order.map((node) => (
          <li key={node.id} className="strip">
            <span className="bay" data-bay={node.type.split('.')[0]} />
            <div className="px-4 py-2.5">
              <p>
                <span className="font-medium">{node.label}</span>{' '}
                <span className="text-sm text-muted">{NODE_META[node.type].label}</span>
              </p>
              {proposal.definition.edges
                .filter((e) => e.source === node.id)
                .map((e) => (
                  <p key={e.id} className="text-sm text-muted">
                    {HANDLE[e.sourceHandle]} → {label(e.target)}
                  </p>
                ))}
              <details className="mt-1 text-sm">
                <summary className="text-accent">Settings</summary>
                <pre className="mt-1 max-h-64 overflow-auto rounded bg-sunken p-3 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {JSON.stringify(node.config, null, 2)}
                </pre>
              </details>
            </div>
          </li>
        ))}
      </ol>
      {(proposal.notes.length > 0 || proposal.issues.length > 0) && (
        <div className="mt-4">
          <h3>Before you turn it on</h3>
          <ul className="mt-1 list-disc pl-5 text-muted">
            {proposal.issues.map((issue, i) => (
              <li key={`issue-${i}`}>
                {issue.nodeId && `${label(issue.nodeId)}: `}
                {issue.message}
              </li>
            ))}
            {proposal.notes.map((note, i) => (
              <li key={`note-${i}`}>{note}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
