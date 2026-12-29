'use client';

import {
  addEdge,
  Background,
  Controls,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
} from '@xyflow/react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, CircleCheck, TriangleAlert, X } from 'lucide-react';
import { api, ApiFailure, errorText, useApi } from '@/lib/client';
import { formatDate } from '@/lib/format';
import { handlesFor, isTrigger, NODE_META } from '@/lib/workflow/nodes';
import { NODE_TYPES, type Handle, type NodeType, type WorkflowDefinition } from '@/lib/workflow/types';
import { newNode, validateWorkflow, type Issue } from '@/lib/workflow/validate';
import { Button, Dialog, ErrorNote, Field, Loaded, TextField } from '../ui';
import { useToast } from '../ui/toast';
import { useWorkspace } from '../workspace';
import { ConfigForm, type IntegrationOption } from './config-form';
import { HANDLE_LABEL, StepNode, type StepNodeType } from './step-node';
import { WebhookPanel, type WebhookInfo } from './webhook-panel';

type Loadout = {
  workflow: { id: string; name: string; description: string; enabled: boolean; version: number };
  definition: WorkflowDefinition;
  webhook: WebhookInfo;
};
type Draft = { baseVersion: number; definition: WorkflowDefinition };
const nodeTypes = { step: StepNode };
const FIT = { maxZoom: 1, padding: '12%' } as const;

const toFlow = (def: WorkflowDefinition) => ({
  nodes: def.nodes.map((n): StepNodeType => ({
    id: n.id,
    type: 'step',
    position: n.position,
    data: { type: n.type, label: n.label, config: n.config },
  })),
  edges: def.edges.map((e): Edge => ({
    id: e.id,
    source: e.source,
    sourceHandle: e.sourceHandle,
    target: e.target,
  })),
});
const toDefinition = (nodes: StepNodeType[], edges: Edge[]): WorkflowDefinition => ({
  nodes: nodes.map((n) => ({
    id: n.id,
    type: n.data.type,
    label: n.data.label,
    // JSON drops cleared number fields, so the server applies its defaults.
    config: JSON.parse(JSON.stringify(n.data.config)) as Record<string, unknown>,
    position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
  })),
  edges: edges.map((e) => ({
    id: e.id,
    source: e.source,
    sourceHandle: (e.sourceHandle ?? 'out') as Handle,
    target: e.target,
  })),
});
/** Order-independent, so that selecting a step does not count as a change. */
const fingerprint = (def: WorkflowDefinition) => {
  const sortKeys = (_: string, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v;
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  return JSON.stringify({ nodes: [...def.nodes].sort(byId), edges: [...def.edges].sort(byId) }, sortKeys);
};
const normalise = (def: WorkflowDefinition) => {
  const flow = toFlow(def);
  return toDefinition(flow.nodes, flow.edges);
};

const draftKeyFor = (id: string) => `wfp-draft:${id}`;
/** The canvas only mounts in the browser, after its data has loaded, so storage is available. */
function readDraft({ workflow, definition }: Loadout): Draft | null {
  try {
    const stored = JSON.parse(localStorage.getItem(draftKeyFor(workflow.id)) ?? 'null') as Draft | null;
    return stored && fingerprint(stored.definition) !== fingerprint(normalise(definition)) ? stored : null;
  } catch {
    return null;
  }
}

export function WorkflowEditor({ id }: { id: string }) {
  const { path } = useWorkspace();
  const state = useApi<Loadout>(`${path}/workflows/${id}`);
  if (!state.data)
    return (
      <div className="p-6">
        <Loaded state={state}>{() => null}</Loaded>
      </div>
    );
  return (
    <ReactFlowProvider>
      <Canvas key={id} initial={state.data} />
    </ReactFlowProvider>
  );
}

function Canvas({ initial }: { initial: Loadout }) {
  const { path, base, can } = useWorkspace();
  const router = useRouter();
  const toast = useToast();
  const flow = useReactFlow<StepNodeType, Edge>();
  const readOnly = !can('editor');
  const [workflow, setWorkflow] = useState(initial.workflow);
  const [webhook, setWebhook] = useState(initial.webhook);
  const [saved, setSaved] = useState(() => normalise(initial.definition));
  const [start] = useState(() => toFlow(initial.definition));
  const [nodes, setNodes, onNodesChange] = useNodesState<StepNodeType>(start.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(start.edges);
  const [selected, setSelected] = useState<string | null>(null);
  const [serverIssues, setServerIssues] = useState<{ for: string; issues: Issue[] }>({ for: '', issues: [] });
  const [busy, setBusy] = useState('');
  const [dialog, setDialog] = useState<'run' | 'details' | 'versions' | 'conflict' | 'ai' | null>(null);
  const [showIssues, setShowIssues] = useState(false);
  const [conflictVersion, setConflictVersion] = useState(0);
  // Offers changes that were left behind when the tab was closed or the page was left.
  const [draft, setDraft] = useState<Draft | null>(() => (readOnly ? null : readDraft(initial)));
  const integrations = useApi<{ integrations: IntegrationOption[] }>(`${path}/integrations`);
  const draftKey = draftKeyFor(workflow.id);

  const definition = useMemo(() => toDefinition(nodes, edges), [nodes, edges]);
  const print = useMemo(() => fingerprint(definition), [definition]);
  const dirty = useMemo(() => print !== fingerprint(saved), [print, saved]);
  const issues = useMemo(() => {
    const local = validateWorkflow(definition);
    // Results from the server only count while they describe what is on screen.
    const extra =
      serverIssues.for === print
        ? serverIssues.issues.filter(
            (s) => !local.some((l) => l.nodeId === s.nodeId && l.message === s.message),
          )
        : [];
    return [...local, ...extra];
  }, [definition, print, serverIssues]);
  const invalidIds = useMemo(() => new Set(issues.map((i) => i.nodeId)), [issues]);
  const shownNodes = useMemo(
    () => nodes.map((n) => ({ ...n, data: { ...n.data, invalid: invalidIds.has(n.id) } })),
    [nodes, invalidIds],
  );
  const node = nodes.find((n) => n.id === selected);

  useEffect(() => {
    if (readOnly || draft) return;
    const timer = setTimeout(() => {
      try {
        if (dirty)
          localStorage.setItem(draftKey, JSON.stringify({ baseVersion: workflow.version, definition }));
        else localStorage.removeItem(draftKey);
      } catch {
        // Storage is full or blocked; the leave-page warning below still applies.
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [definition, dirty, draft, draftKey, readOnly, workflow.version]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const show = useCallback(
    (def: WorkflowDefinition) => {
      const next = toFlow(def);
      setNodes(next.nodes);
      setEdges(next.edges);
      setSelected(null);
    },
    [setEdges, setNodes],
  );

  const connect = useCallback(
    (c: { source: string; sourceHandle?: string | null; target: string }) =>
      setEdges((all) => {
        const sourceHandle = c.sourceHandle ?? 'out';
        return addEdge(
          {
            id: `${c.source}:${sourceHandle}:${c.target}`,
            source: c.source,
            sourceHandle,
            target: c.target,
            targetHandle: null,
          },
          all,
        );
      }),
    [setEdges],
  );
  /** Refuses connections that would create a loop. */
  const isValidConnection = useCallback(
    (c: Connection | Edge) => {
      const queue = [c.target];
      const seen = new Set<string>();
      while (queue.length) {
        const current = queue.pop()!;
        if (current === c.source) return false;
        if (seen.has(current)) continue;
        seen.add(current);
        for (const e of edges) if (e.source === current) queue.push(e.target);
      }
      return true;
    },
    [edges],
  );

  function add(type: NodeType) {
    const from = node ?? (nodes.length === 1 ? nodes[0] : undefined);
    const free =
      from &&
      handlesFor(from.data.type, from.data.config).find(
        (h) => !edges.some((e) => e.source === from.id && (e.sourceHandle ?? 'out') === h),
      );
    const center = flow.screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    const position = from ? { x: from.position.x + 300, y: from.position.y } : center;
    while (
      nodes.some((n) => Math.abs(n.position.x - position.x) < 200 && Math.abs(n.position.y - position.y) < 90)
    )
      position.y += 120;
    const made = newNode(
      type,
      nodes.map((n) => n.id),
      position,
    );
    setNodes((all) => [
      ...all.map((n) => ({ ...n, selected: false })),
      {
        id: made.id,
        type: 'step',
        position,
        selected: true,
        data: { type, label: made.label, config: made.config },
      },
    ]);
    if (from && free && !isTrigger(type)) connect({ source: from.id, sourceHandle: free, target: made.id });
    setSelected(made.id);
    // Small workflows stay fully in view; in large ones the new step is centred.
    setTimeout(() => {
      if (nodes.length < 8) void flow.fitView({ ...FIT, duration: 250 });
      else
        void flow.setCenter(position.x + 112, position.y + 35, {
          zoom: Math.min(flow.getZoom(), 1),
          duration: 250,
        });
    }, 50);
  }
  const update = (nodeId: string, patch: Partial<StepNodeType['data']>) =>
    setNodes((all) => all.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n)));
  function remove(nodeId: string) {
    setNodes((all) => all.filter((n) => n.id !== nodeId));
    setEdges((all) => all.filter((e) => e.source !== nodeId && e.target !== nodeId));
    setSelected(null);
  }
  function focus(nodeId?: string) {
    if (!nodeId) return;
    setSelected(nodeId);
    setNodes((all) => all.map((n) => ({ ...n, selected: n.id === nodeId })));
    void flow.fitView({ nodes: [{ id: nodeId }], maxZoom: 1, duration: 250 });
  }

  async function refreshInfo() {
    const fresh = await api<Loadout>('GET', `${path}/workflows/${workflow.id}`);
    setWebhook(fresh.webhook);
    return fresh;
  }
  /** Returns true when the canvas is stored on the server. */
  async function save(baseVersion = workflow.version): Promise<boolean> {
    setBusy('save');
    const sent = { definition, print };
    try {
      const result = await api<{ version: number; issues: Issue[] }>(
        'PUT',
        `${path}/workflows/${workflow.id}/definition`,
        { baseVersion, definition },
      );
      setSaved(sent.definition);
      setWorkflow((w) => ({ ...w, version: result.version }));
      try {
        // Now, not with the usual delay: a quick reload would offer the changes that were just saved.
        localStorage.removeItem(draftKey);
      } catch {
        // Storage is blocked, so there is no draft either.
      }
      setServerIssues({ for: sent.print, issues: result.issues });
      toast(result.issues.length ? 'Saved. Some steps still need attention before it can run.' : 'Saved.');
      await refreshInfo().catch(() => {});
      return true;
    } catch (e) {
      if (e instanceof ApiFailure && e.code === 'VERSION_CONFLICT') {
        setConflictVersion(Number(e.extra.currentVersion));
        setDialog('conflict');
      } else {
        if (e instanceof ApiFailure && e.issues.length) {
          setServerIssues({ for: sent.print, issues: e.issues });
          setShowIssues(true);
        }
        toast(errorText(e), true);
      }
      return false;
    } finally {
      setBusy('');
    }
  }
  async function toggle() {
    if (dirty && !(await save())) return;
    setBusy('toggle');
    try {
      await api('POST', `${path}/workflows/${workflow.id}/enabled`, { enabled: !workflow.enabled });
      setWorkflow((w) => ({ ...w, enabled: !w.enabled }));
      toast(
        workflow.enabled
          ? 'Turned off. Its trigger no longer starts runs.'
          : 'Turned on. Its trigger now starts runs.',
      );
    } catch (e) {
      if (e instanceof ApiFailure && e.issues.length) {
        setServerIssues({ for: print, issues: e.issues });
        setShowIssues(true);
      }
      toast(errorText(e), true);
    } finally {
      setBusy('');
    }
  }

  const references = useMemo(() => {
    if (!node) return [];
    const before = new Set<string>();
    const queue = [node.id];
    while (queue.length) {
      const current = queue.pop()!;
      for (const e of edges)
        if (e.target === current && !before.has(e.source)) {
          before.add(e.source);
          queue.push(e.source);
        }
    }
    return nodes
      .filter((n) => before.has(n.id) && n.id !== node.id)
      .flatMap((n) => {
        const root = isTrigger(n.data.type) ? 'trigger' : `steps.${n.id}`;
        const fields =
          n.data.type === 'action.transform'
            ? ((n.data.config.fields as { key: string }[] | undefined) ?? [])
                .map((f) => f.key)
                .filter((k) => /^[\w-]+$/.test(k))
            : NODE_META[n.data.type].output;
        const failure =
          n.data.config.onError === 'continue' || n.data.config.onError === 'branch'
            ? [`${root}.error.message`]
            : [];
        return [...fields.map((f) => `${root}.${f}`), ...failure];
      });
  }, [node, nodes, edges]);

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-4 py-2.5">
        <div className="mr-auto min-w-0">
          <h1 className="truncate text-lg">{workflow.name}</h1>
          <p className="text-xs text-muted">
            Version {workflow.version} ·{' '}
            {readOnly ? 'View only' : dirty ? 'Unsaved changes' : 'All changes saved'}
          </p>
        </div>
        {!readOnly && (
          <>
            <label className="flex min-h-10 items-center gap-2 px-1">
              <input
                type="checkbox"
                role="switch"
                className="size-4 accent-(--accent)"
                checked={workflow.enabled}
                disabled={!!busy}
                onChange={toggle}
              />
              {workflow.enabled ? 'On' : 'Off'}
              <span className="sr-only"> workflow trigger</span>
            </label>
            <MoreMenu
              items={[
                ['Name and description', () => setDialog('details')],
                ['Version history', () => setDialog('versions')],
                ['Ask the assistant', () => setDialog('ai')],
                ['Runs of this workflow', () => router.push(`${base}/executions?workflow=${workflow.id}`)],
              ]}
            />
            <Button busy={busy === 'save'} disabled={!dirty} onClick={() => save()}>
              Save
            </Button>
            <Button
              variant="primary"
              onClick={() =>
                issues.length
                  ? (setShowIssues(true), toast('Fix the listed problems before running.', true))
                  : setDialog('run')
              }
            >
              Run
            </Button>
          </>
        )}
      </div>

      {draft && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 border-b border-line bg-warn-soft px-4 py-2.5"
        >
          <p className="min-w-0 flex-1 basis-60">
            You left unsaved changes here
            {draft.baseVersion !== workflow.version && ', made on an older version'}.
          </p>
          <Button
            small
            onClick={() => {
              show(draft.definition);
              setDraft(null);
            }}
          >
            Restore them
          </Button>
          <Button small variant="quiet" onClick={() => setDraft(null)}>
            Discard
          </Button>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {!readOnly && <Palette onAdd={add} hasTrigger={nodes.some((n) => isTrigger(n.data.type))} />}
        <div className="relative h-[55dvh] min-w-0 flex-none lg:h-auto lg:flex-1 lg:min-h-[calc(100dvh-4.5rem)]">
          <ReactFlow
            nodes={shownNodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={connect}
            isValidConnection={isValidConnection}
            onNodeClick={(_, n) => setSelected(n.id)}
            onPaneClick={() => setSelected(null)}
            onNodesDelete={(gone) => gone.some((n) => n.id === selected) && setSelected(null)}
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
            // Large workflows only render what is visible.
            onlyRenderVisibleElements={nodes.length > 40}
            minZoom={0.2}
            fitView
            fitViewOptions={FIT}
          >
            <Background gap={24} />
            <Controls showInteractive={false} />
          </ReactFlow>
          {!nodes.length && (
            <p className="pointer-events-none absolute inset-0 grid place-items-center text-muted">
              Add a trigger to begin.
            </p>
          )}
          <div className="absolute top-3 right-3 z-10 flex max-w-[min(26rem,calc(100%-1.5rem))] flex-col items-end gap-2">
            <Button small aria-expanded={showIssues} onClick={() => setShowIssues(!showIssues)}>
              {issues.length ? (
                <>
                  <TriangleAlert className="size-4 text-bad" aria-hidden /> {issues.length} to fix
                </>
              ) : (
                <>
                  <CircleCheck className="size-4 text-ok" aria-hidden /> Ready to run
                </>
              )}
            </Button>
            {showIssues && issues.length > 0 && (
              <ul className="panel max-h-72 overflow-y-auto shadow-lg">
                {issues.map((issue, i) => (
                  <li key={i} className="border-b border-line last:border-0">
                    <button
                      type="button"
                      onClick={() => focus(issue.nodeId)}
                      className="w-full px-3 py-2 text-left text-sm hover:bg-sunken"
                    >
                      {issue.nodeId && (
                        <span className="font-medium">
                          {nodes.find((n) => n.id === issue.nodeId)?.data.label ?? issue.nodeId}:{' '}
                        </span>
                      )}
                      {issue.message}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {node && (
          <aside
            aria-label="Step settings"
            className="w-full shrink-0 overflow-y-auto border-t border-line bg-surface p-4 lg:h-[calc(100dvh-4.5rem)] lg:w-88 lg:border-t-0 lg:border-l"
          >
            <div className="mb-3 flex items-start justify-between gap-2">
              <div>
                <h2>{NODE_META[node.data.type].label}</h2>
                <p className="text-sm text-muted">{NODE_META[node.data.type].summary}</p>
              </div>
              <button
                type="button"
                aria-label="Close settings"
                onClick={() => setSelected(null)}
                className="-m-1 rounded p-1 hover:bg-sunken"
              >
                <X className="size-5" />
              </button>
            </div>
            <div key={node.id} className="flex flex-col gap-4">
              <TextField
                label="Step name"
                value={node.data.label}
                maxLength={80}
                disabled={readOnly}
                onChange={(e) => update(node.id, { label: e.target.value })}
                error={node.data.label.trim() ? undefined : 'Enter a name.'}
              />
              <ConfigForm
                type={node.data.type}
                config={node.data.config}
                onChange={(patch) => update(node.id, { config: { ...node.data.config, ...patch } })}
                issues={issues.filter((i) => i.nodeId === node.id)}
                references={references}
                integrations={integrations.data?.integrations ?? []}
                readOnly={readOnly}
                webhook={
                  !readOnly && (
                    <WebhookPanel
                      workflowId={workflow.id}
                      webhook={webhook}
                      onChanged={() => void refreshInfo()}
                    />
                  )
                }
              />
              <Connections
                node={node}
                nodes={nodes}
                edges={edges}
                readOnly={readOnly}
                isValid={isValidConnection}
                onConnect={connect}
                onRemove={(edgeId) => setEdges((all) => all.filter((e) => e.id !== edgeId))}
              />
              {!readOnly && (
                <Button variant="danger" className="self-start" onClick={() => remove(node.id)}>
                  Remove step
                </Button>
              )}
            </div>
          </aside>
        )}
      </div>

      {dialog === 'run' && (
        <RunDialog
          definition={definition}
          onClose={() => setDialog(null)}
          onRun={async (input) => {
            if (dirty && !(await save())) return;
            const run = await api<{ id: string }>('POST', `${path}/workflows/${workflow.id}/run`, {
              input,
              requestId: crypto.randomUUID(),
            });
            router.push(`${base}/executions/${run.id}`);
          }}
        />
      )}
      {dialog === 'details' && (
        <DetailsDialog
          workflow={workflow}
          onClose={() => setDialog(null)}
          onSaved={(patch) => setWorkflow((w) => ({ ...w, ...patch }))}
        />
      )}
      {dialog === 'versions' && (
        <VersionsDialog
          workflowId={workflow.id}
          dirty={dirty}
          onClose={() => setDialog(null)}
          onRestore={async (version) => {
            await api('POST', `${path}/workflows/${workflow.id}/restore`, {
              version,
              baseVersion: workflow.version,
            });
            const fresh = await refreshInfo();
            setWorkflow(fresh.workflow);
            setSaved(normalise(fresh.definition));
            show(fresh.definition);
            setDialog(null);
            toast(`Version ${version} restored as version ${fresh.workflow.version}.`);
          }}
        />
      )}
      {dialog === 'ai' && <AssistantDialog definition={definition} onClose={() => setDialog(null)} />}
      {dialog === 'conflict' && (
        <Dialog title="Someone else saved this workflow" onClose={() => setDialog(null)}>
          <p className="text-muted">
            Version {conflictVersion} was saved after you opened the editor. Whichever you choose, the other
            version stays in the version history.
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button
              onClick={async () => {
                try {
                  // Their version replaces the canvas; ours is kept as an unsaved draft that can be restored.
                  const mine: Draft = { baseVersion: workflow.version, definition };
                  const fresh = await refreshInfo();
                  setWorkflow(fresh.workflow);
                  setSaved(normalise(fresh.definition));
                  show(fresh.definition);
                  setDraft(mine);
                  setDialog(null);
                } catch (e) {
                  toast(errorText(e), true);
                }
              }}
            >
              Load their version
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setDialog(null);
                void save(conflictVersion);
              }}
            >
              Save mine on top
            </Button>
          </div>
        </Dialog>
      )}
      {readOnly && (
        <p className="border-t border-line bg-surface px-4 py-2 text-sm text-muted">
          You can look at this workflow but not change it.{' '}
          <Link href={`${base}/executions?workflow=${workflow.id}`} className="text-accent underline">
            See its runs
          </Link>
        </p>
      )}
    </>
  );
}

function MoreMenu({ items }: { items: [string, () => void][] }) {
  const ref = useRef<HTMLDetailsElement>(null);
  return (
    <details
      ref={ref}
      className="relative"
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && (e.currentTarget.open = false)}
      onKeyDown={(e) => e.key === 'Escape' && (e.currentTarget.open = false)}
    >
      <summary className="flex min-h-10 list-none items-center gap-1.5 rounded-md border border-line-strong px-3 font-medium hover:bg-sunken">
        More <ChevronDown className="size-4" aria-hidden />
      </summary>
      <div className="panel absolute right-0 z-30 mt-1 flex w-60 flex-col p-1 shadow-lg">
        {items.map(([label, action]) => (
          <button
            key={label}
            type="button"
            className="rounded px-3 py-2 text-left hover:bg-sunken"
            onClick={() => {
              if (ref.current) ref.current.open = false;
              action();
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </details>
  );
}

function Palette({ onAdd, hasTrigger }: { onAdd: (type: NodeType) => void; hasTrigger: boolean }) {
  return (
    <nav
      aria-label="Add a step"
      className="flex shrink-0 gap-4 overflow-x-auto border-b border-line bg-surface p-3 lg:h-[calc(100dvh-4.5rem)] lg:w-52 lg:flex-col lg:overflow-y-auto lg:border-r lg:border-b-0"
    >
      {(['Triggers', 'Actions', 'Logic'] as const).map((group) => (
        <div key={group} className="shrink-0">
          <h2 className="mb-1.5 text-sm">{group}</h2>
          <div className="flex gap-1.5 lg:flex-col">
            {NODE_TYPES.filter((t) => NODE_META[t].group === group).map((type) => (
              <button
                key={type}
                type="button"
                title={
                  group === 'Triggers' && hasTrigger
                    ? 'Remove the current trigger first'
                    : NODE_META[type].summary
                }
                disabled={group === 'Triggers' && hasTrigger}
                onClick={() => onAdd(type)}
                className="strip text-left text-sm whitespace-nowrap hover:border-line-strong disabled:opacity-50"
              >
                <span className="bay" data-bay={type.split('.')[0]} />
                <span className="px-2.5 py-2">{NODE_META[type].label}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </nav>
  );
}

/** Keyboard and screen-reader route for what dragging between handles does on the canvas. */
function Connections({
  node,
  nodes,
  edges,
  readOnly,
  isValid,
  onConnect,
  onRemove,
}: {
  node: StepNodeType;
  nodes: StepNodeType[];
  edges: Edge[];
  readOnly: boolean;
  isValid: (c: Connection) => boolean;
  onConnect: (c: { source: string; sourceHandle: string; target: string }) => void;
  onRemove: (id: string) => void;
}) {
  const handles = handlesFor(node.data.type, node.data.config);
  const own = edges.filter((e) => e.source === node.id);
  // Changing a setting can remove an output; its connections are still listed so that they can be removed.
  const orphaned = own.filter((e) => !handles.includes((e.sourceHandle ?? 'out') as Handle));
  if (!handles.length && !orphaned.length) return null;
  return (
    <section className="border-t border-line pt-3">
      <h3 className="mb-2 text-sm">Connects to</h3>
      <div className="flex flex-col gap-3">
        {handles.map((handle) => {
          const used = own.filter((e) => (e.sourceHandle ?? 'out') === handle);
          const targets = nodes.filter(
            (n) =>
              !isTrigger(n.data.type) &&
              n.id !== node.id &&
              !used.some((e) => e.target === n.id) &&
              isValid({ source: node.id, target: n.id, sourceHandle: handle, targetHandle: null }),
          );
          return (
            <div key={handle} className="flex flex-col gap-1.5">
              {handles.length > 1 && <p className="text-sm text-muted">{HANDLE_LABEL[handle]}</p>}
              <EdgeRows edges={used} nodes={nodes} readOnly={readOnly} onRemove={onRemove} />
              {!readOnly && targets.length > 0 && (
                <select
                  className="control"
                  aria-label={`Connect ${HANDLE_LABEL[handle]} to`}
                  value=""
                  onChange={(e) =>
                    onConnect({ source: node.id, sourceHandle: handle, target: e.target.value })
                  }
                >
                  <option value="">Connect to…</option>
                  {targets.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.data.label} ({n.id})
                    </option>
                  ))}
                </select>
              )}
            </div>
          );
        })}
        <EdgeRows edges={orphaned} nodes={nodes} readOnly={readOnly} onRemove={onRemove} />
      </div>
    </section>
  );
}
function EdgeRows({
  edges,
  nodes,
  readOnly,
  onRemove,
}: {
  edges: Edge[];
  nodes: StepNodeType[];
  readOnly: boolean;
  onRemove: (id: string) => void;
}) {
  return edges.map((edge) => {
    const label = nodes.find((n) => n.id === edge.target)?.data.label ?? edge.target;
    return (
      <p
        key={edge.id}
        className="flex items-center justify-between gap-2 rounded bg-sunken px-2.5 py-1.5 text-sm"
      >
        <span className="truncate">{label}</span>
        {!readOnly && (
          <button
            type="button"
            aria-label={`Disconnect ${label}`}
            onClick={() => onRemove(edge.id)}
            className="p-0.5"
          >
            <X className="size-4" />
          </button>
        )}
      </p>
    );
  });
}

function RunDialog({
  definition,
  onClose,
  onRun,
}: {
  definition: WorkflowDefinition;
  onClose: () => void;
  onRun: (input: unknown) => Promise<void>;
}) {
  const trigger = definition.nodes.find((n) => isTrigger(n.type));
  const [text, setText] = useState(() => String(trigger?.config.sampleInput ?? '') || '{}');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const takesInput = trigger?.type !== 'trigger.schedule';
  return (
    <Dialog title="Run now" onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setError('');
          let input: unknown;
          try {
            input = JSON.parse(text || '{}');
          } catch {
            setError('This is not valid JSON.');
            return;
          }
          setBusy(true);
          try {
            await onRun(input);
          } catch (e) {
            setError(errorText(e));
          }
          setBusy(false);
        }}
      >
        <p className="text-muted">
          This is a real run: requests are made and emails are sent. Unsaved changes are saved first.
        </p>
        {takesInput ? (
          <Field
            label="Input"
            hint={
              trigger?.type === 'trigger.webhook'
                ? 'JSON, used as the body of the webhook.'
                : 'JSON, available as {{trigger.body}}.'
            }
            error={error}
          >
            {(field) => (
              <textarea
                {...field}
                className="control min-h-40 font-mono text-sm"
                value={text}
                onChange={(e) => setText(e.target.value)}
                spellCheck={false}
              />
            )}
          </Field>
        ) : (
          error && <ErrorNote>{error}</ErrorNote>
        )}
        <Button type="submit" variant="primary" busy={busy} className="self-end">
          Run workflow
        </Button>
      </form>
    </Dialog>
  );
}

function DetailsDialog({
  workflow,
  onClose,
  onSaved,
}: {
  workflow: Loadout['workflow'];
  onClose: () => void;
  onSaved: (patch: { name: string; description: string }) => void;
}) {
  const { path } = useWorkspace();
  const [name, setName] = useState(workflow.name);
  const [description, setDescription] = useState(workflow.description);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title="Name and description" onClose={onClose}>
      <form
        className="flex flex-col gap-4"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          try {
            await api('PATCH', `${path}/workflows/${workflow.id}`, { name, description });
            onSaved({ name: name.trim(), description: description.trim() });
            onClose();
          } catch (e) {
            setError(errorText(e));
            setBusy(false);
          }
        }}
      >
        <TextField
          label="Name"
          value={name}
          maxLength={120}
          onChange={(e) => setName(e.target.value)}
          error={error}
        />
        <Field label="Description" optional>
          {(field) => (
            <textarea
              {...field}
              className="control min-h-20"
              maxLength={1000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" variant="primary" busy={busy} className="self-end">
          Save details
        </Button>
      </form>
    </Dialog>
  );
}

function VersionsDialog({
  workflowId,
  dirty,
  onClose,
  onRestore,
}: {
  workflowId: string;
  dirty: boolean;
  onClose: () => void;
  onRestore: (version: number) => Promise<void>;
}) {
  const { path } = useWorkspace();
  const state = useApi<{
    versions: { version: number; createdAt: string; author: string | null }[];
    current: number;
  }>(`${path}/workflows/${workflowId}/versions`);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState('');
  return (
    <Dialog title="Version history" onClose={onClose}>
      {dirty && (
        <p className="mb-3 text-muted">
          Save your changes first if you want to keep them. Restoring replaces what is on the canvas.
        </p>
      )}
      {error && <ErrorNote>{error}</ErrorNote>}
      <Loaded state={state}>
        {({ versions, current }) => (
          <ul className="divide-y divide-line">
            {versions.map((v) => (
              <li key={v.version} className="flex items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">Version {v.version}</p>
                  <p className="text-sm text-muted">
                    {formatDate(v.createdAt)}, {v.author ?? 'deleted account'}
                  </p>
                </div>
                {v.version === current ? (
                  <span className="text-sm text-muted">Current</span>
                ) : (
                  <Button
                    small
                    busy={busy === v.version}
                    onClick={async () => {
                      setBusy(v.version);
                      setError('');
                      await onRestore(v.version).catch((e) => setError(errorText(e)));
                      setBusy(0);
                    }}
                  >
                    Restore
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </Dialog>
  );
}

function AssistantDialog({ definition, onClose }: { definition: WorkflowDefinition; onClose: () => void }) {
  const { path, base } = useWorkspace();
  const state = useApi<{ configured: boolean; provider: string | null }>(`${path}/ai`);
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  async function ask(mode: 'explain' | 'improve') {
    setBusy(mode);
    setError('');
    setAnswer('');
    try {
      setAnswer((await api<{ text: string }>('POST', `${path}/ai/workflow`, { mode, definition })).text);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy('');
    }
  }
  return (
    <Dialog title="Ask the assistant" onClose={onClose} wide>
      <Loaded state={state} rows={1}>
        {({ configured, provider }) =>
          !configured ? (
            <p className="text-muted">
              No AI provider is set up. An admin can add one under{' '}
              <Link href={`${base}/integrations`} className="text-accent underline">
                Integrations
              </Link>
              .
            </p>
          ) : (
            <div className="flex flex-col gap-4">
              <p className="text-muted">
                Sends the steps and settings of this workflow to {provider}. The assistant only answers; it
                cannot change the workflow.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button busy={busy === 'explain'} disabled={!!busy} onClick={() => ask('explain')}>
                  Explain this workflow
                </Button>
                <Button busy={busy === 'improve'} disabled={!!busy} onClick={() => ask('improve')}>
                  Suggest improvements
                </Button>
              </div>
              {error && <ErrorNote>{error}</ErrorNote>}
              {answer && (
                <>
                  <p className="break-words whitespace-pre-wrap">{answer}</p>
                  <p className="text-sm text-muted">Written by AI and possibly wrong.</p>
                </>
              )}
            </div>
          )
        }
      </Loaded>
    </Dialog>
  );
}
