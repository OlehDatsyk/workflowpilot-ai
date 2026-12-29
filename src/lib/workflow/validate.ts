import { configSchemas, handlesFor, isTrigger, NODE_META, SENSITIVE_HEADER } from './nodes';
import { expressionsIn, parseExpression } from './template';
import { LIMITS, type WorkflowDefinition, type WorkflowEdge, type WorkflowNode } from './types';

export type Issue = { nodeId?: string; field?: string; message: string };

/** Kahn's algorithm. `cyclic` lists the nodes left over when there is a loop. */
export function topologicalOrder(def: Pick<WorkflowDefinition, 'nodes' | 'edges'>) {
  const incoming = new Map(def.nodes.map((n) => [n.id, 0]));
  const outgoing = new Map<string, WorkflowEdge[]>();
  for (const edge of def.edges) {
    if (!incoming.has(edge.source) || !incoming.has(edge.target)) continue;
    incoming.set(edge.target, incoming.get(edge.target)! + 1);
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge]);
  }
  const ready = def.nodes.filter((n) => incoming.get(n.id) === 0);
  const byId = new Map(def.nodes.map((n) => [n.id, n]));
  const order: WorkflowNode[] = [];
  for (let node = ready.shift(); node; node = ready.shift()) {
    order.push(node);
    for (const edge of outgoing.get(node.id) ?? []) {
      const left = incoming.get(edge.target)! - 1;
      incoming.set(edge.target, left);
      if (left === 0) ready.push(byId.get(edge.target)!);
    }
  }
  const done = new Set(order.map((n) => n.id));
  return { order, cyclic: def.nodes.filter((n) => !done.has(n.id)) };
}

function ancestorsOf(def: WorkflowDefinition, order: WorkflowNode[]): Map<string, Set<string>> {
  const result = new Map(def.nodes.map((n) => [n.id, new Set<string>()]));
  for (const node of order)
    for (const edge of def.edges)
      if (edge.target === node.id) {
        const set = result.get(node.id)!;
        set.add(edge.source);
        for (const a of result.get(edge.source) ?? []) set.add(a);
      }
  return result;
}

/** Everything that would stop this workflow from running correctly. Empty means runnable. */
export function validateWorkflow(def: WorkflowDefinition): Issue[] {
  const issues: Issue[] = [];
  const ids = new Set<string>();
  for (const node of def.nodes) {
    if (ids.has(node.id)) issues.push({ nodeId: node.id, message: `Two steps share the ID "${node.id}".` });
    ids.add(node.id);
    if (JSON.stringify(node.config).length > LIMITS.configBytes)
      issues.push({ nodeId: node.id, message: 'This step’s settings are too large.' });
  }

  const triggers = def.nodes.filter((n) => isTrigger(n.type));
  if (triggers.length === 0) issues.push({ message: 'Add a trigger so the workflow has a starting point.' });
  if (triggers.length > 1)
    issues.push({
      nodeId: triggers[1]!.id,
      message: 'A workflow can have only one trigger. Remove the extra one.',
    });
  if (def.nodes.length > 0 && def.nodes.length === triggers.length)
    issues.push({ message: 'Add at least one step after the trigger.' });

  const byId = new Map(def.nodes.map((n) => [n.id, n]));
  const seenEdges = new Set<string>();
  const edgeIds = new Set<string>();
  for (const edge of def.edges) {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (!source || !target) {
      issues.push({ message: 'A connection points to a step that no longer exists. Remove it.' });
      continue;
    }
    if (edgeIds.has(edge.id))
      issues.push({ nodeId: source.id, message: 'Two connections share the same ID.' });
    edgeIds.add(edge.id);
    if (isTrigger(target.type))
      issues.push({ nodeId: target.id, message: 'Nothing can connect into a trigger.' });
    if (!handlesFor(source.type, source.config).includes(edge.sourceHandle))
      issues.push({
        nodeId: source.id,
        message: `"${source.label}" has a connection from an output it does not have. Remove the connection.`,
      });
    const signature = `${edge.source}:${edge.sourceHandle}:${edge.target}`;
    if (seenEdges.has(signature))
      issues.push({ nodeId: source.id, message: 'The same connection exists twice.' });
    seenEdges.add(signature);
  }

  const { order, cyclic } = topologicalOrder(def);
  if (cyclic.length)
    issues.push({
      nodeId: cyclic[0]!.id,
      message: `These steps form a loop, which could run forever: ${cyclic.map((n) => n.label).join(', ')}.`,
    });

  const ancestors = ancestorsOf(def, order);
  const trigger = triggers[0];
  for (const node of def.nodes) {
    if (
      trigger &&
      !isTrigger(node.type) &&
      !cyclic.includes(node) &&
      !ancestors.get(node.id)!.has(trigger.id)
    )
      issues.push({
        nodeId: node.id,
        message: `"${node.label}" is not connected to the trigger, so it would never run.`,
      });

    const parsed = configSchemas[node.type].safeParse(node.config);
    if (!parsed.success)
      for (const issue of parsed.error.issues)
        issues.push({
          nodeId: node.id,
          field: issue.path.join('.'),
          message:
            issue.code === 'unrecognized_keys' ? `Unknown setting: ${issue.keys.join(', ')}.` : issue.message,
        });

    // The default input of a manual trigger is plain JSON, not a template.
    if (isTrigger(node.type)) continue;
    for (const [field, value] of Object.entries(node.config))
      for (const source of expressionsIn(value)) {
        try {
          const [root, step] = parseExpression(source).path;
          const allowed = [
            'trigger',
            'steps',
            'execution',
            'workflow',
            ...(node.type === 'logic.filter' ? ['item'] : []),
          ];
          if (!allowed.includes(root!))
            issues.push({
              nodeId: node.id,
              field,
              message: `"{{${source}}}" must start with ${allowed.join(', ')}.`,
            });
          else if (root === 'steps' && !byId.has(step ?? ''))
            issues.push({
              nodeId: node.id,
              field,
              message: `"{{${source}}}" refers to a step that does not exist.`,
            });
          else if (root === 'steps' && !ancestors.get(node.id)!.has(step!))
            issues.push({
              nodeId: node.id,
              field,
              message: `"{{${source}}}" uses a step that does not run before "${node.label}". Connect them first.`,
            });
        } catch (error) {
          issues.push({ nodeId: node.id, field, message: (error as Error).message });
        }
      }
  }
  return issues;
}

/** Credentials typed into a step would be stored as plain text, so saving them is refused. */
export function findInlineSecrets(def: WorkflowDefinition): Issue[] {
  return def.nodes.flatMap((node) => {
    if (node.type !== 'action.http' || !Array.isArray(node.config.headers)) return [];
    return node.config.headers
      .filter(
        (h): h is { key: string; value: string } =>
          typeof h?.key === 'string' && !!h.value && SENSITIVE_HEADER.test(h.key),
      )
      .map((h) => ({
        nodeId: node.id,
        field: 'headers',
        message: `"${h.key}" looks like a credential and was not saved. Store it as an HTTP credential under Integrations, then select it in this step.`,
      }));
  });
}

export function makeNodeId(type: WorkflowNode['type'], taken: Iterable<string>): string {
  const base = type.split('.')[1]!;
  const used = new Set(taken);
  for (let i = 1; ; i++) if (!used.has(`${base}_${i}`)) return `${base}_${i}`;
}

export function newNode(
  type: WorkflowNode['type'],
  taken: Iterable<string>,
  position = { x: 0, y: 0 },
): WorkflowNode {
  return {
    id: makeNodeId(type, taken),
    type,
    label: NODE_META[type].label,
    config: structuredClone(NODE_META[type].defaults),
    position,
  };
}
