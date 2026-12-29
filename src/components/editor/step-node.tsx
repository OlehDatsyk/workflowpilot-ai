'use client';

import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { TriangleAlert } from 'lucide-react';
import { handlesFor, isTrigger, NODE_META } from '@/lib/workflow/nodes';
import type { NodeType } from '@/lib/workflow/types';

export type StepData = { type: NodeType; label: string; config: Record<string, unknown>; invalid?: boolean };
export type StepNodeType = Node<StepData, 'step'>;
export const HANDLE_LABEL = { out: 'Next', true: 'True', false: 'False', error: 'On error' } as const;

export function StepNode({ id, data, selected }: NodeProps<StepNodeType>) {
  const handles = handlesFor(data.type, data.config);
  return (
    <div
      className={`strip w-56 ${selected ? 'border-accent ring-2 ring-accent' : data.invalid ? 'border-bad' : 'border-line-strong'}`}
      style={{ overflow: 'visible' }}
    >
      <span className="bay rounded-l-[4px]" data-bay={data.type.split('.')[0]} />
      <div className="min-w-0 px-3 py-2">
        <p className="flex items-center gap-1.5 text-xs text-muted">
          {NODE_META[data.type].label}
          {data.invalid && (
            <span className="ml-auto text-bad" title="Needs attention">
              <TriangleAlert className="size-4" aria-label="Needs attention" />
            </span>
          )}
        </p>
        <p className="truncate font-semibold">{data.label}</p>
        <p className="truncate font-mono text-[11px] text-muted">{id}</p>
      </div>
      {!isTrigger(data.type) && <Handle type="target" position={Position.Left} />}
      {handles.map((handle, i) => {
        const top = `${((i + 1) / (handles.length + 1)) * 100}%`;
        return (
          <div key={handle}>
            <Handle
              type="source"
              id={handle}
              position={Position.Right}
              style={{ top }}
              title={HANDLE_LABEL[handle]}
            />
            {handles.length > 1 && (
              <span
                className="pointer-events-none absolute left-full ml-3 -translate-y-[1.15rem] text-xs whitespace-nowrap text-muted"
                style={{ top }}
              >
                {HANDLE_LABEL[handle]}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
