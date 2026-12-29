import { asc, eq } from 'drizzle-orm';
import type { NodeType, WorkflowDefinition } from '@/lib/workflow/types';
import type { Conn } from '../db';
import { workflowEdges, workflowNodes } from '../db/schema';

export async function loadDefinition(conn: Conn, versionId: string): Promise<WorkflowDefinition> {
  const nodes = await conn
    .select()
    .from(workflowNodes)
    .where(eq(workflowNodes.versionId, versionId))
    .orderBy(asc(workflowNodes.nodeKey));
  const edges = await conn
    .select()
    .from(workflowEdges)
    .where(eq(workflowEdges.versionId, versionId))
    .orderBy(asc(workflowEdges.edgeKey));
  return {
    nodes: nodes.map((n) => ({
      id: n.nodeKey,
      type: n.type as NodeType,
      label: n.label,
      config: n.config,
      position: { x: n.x, y: n.y },
    })),
    edges: edges.map((e) => ({
      id: e.edgeKey,
      source: e.source,
      sourceHandle: e.sourceHandle as 'out',
      target: e.target,
    })),
  };
}

export async function insertDefinition(conn: Conn, versionId: string, def: WorkflowDefinition) {
  if (def.nodes.length)
    await conn.insert(workflowNodes).values(
      def.nodes.map((n) => ({
        versionId,
        nodeKey: n.id,
        type: n.type,
        label: n.label,
        config: n.config,
        x: n.position.x,
        y: n.position.y,
      })),
    );
  if (def.edges.length)
    await conn.insert(workflowEdges).values(
      def.edges.map((e) => ({
        versionId,
        edgeKey: e.id,
        source: e.source,
        sourceHandle: e.sourceHandle,
        target: e.target,
      })),
    );
}
