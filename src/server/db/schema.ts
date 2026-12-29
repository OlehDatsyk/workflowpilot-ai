import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

// Milliseconds, like JavaScript dates, so that a value read by the app compares equal in the database.
const ts = (name: string) => timestamp(name, { withTimezone: true, precision: 3 });
const createdAt = () => ts('created_at').notNull().defaultNow();
const updatedAt = () => ts('updated_at').notNull().defaultNow();
const id = () => uuid('id').primaryKey().defaultRandom();

export const memberRole = pgEnum('member_role', ['viewer', 'editor', 'admin', 'owner']);
export const executionStatus = pgEnum('execution_status', [
  'queued',
  'running',
  'succeeded',
  'completed_with_errors',
  'failed',
  'cancelled',
]);
export const stepStatus = pgEnum('step_status', [
  'running',
  'retrying',
  'succeeded',
  'failed',
  'skipped',
  'cancelled',
]);
export const triggerType = pgEnum('trigger_type', ['manual', 'schedule', 'webhook']);
export const taskStatus = pgEnum('task_status', ['open', 'in_progress', 'done']);
export const noticeLevel = pgEnum('notice_level', ['info', 'success', 'warning', 'error']);

export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId), index('sessions_expires_idx').on(t.expiresAt)],
);

export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text('name').notNull(),
  createdAt: createdAt(),
});

const workspaceId = () =>
  uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' });

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: workspaceId(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: memberRole('role').notNull(),
    notificationsReadAt: ts('notifications_read_at').notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] }), index('members_user_idx').on(t.userId)],
);

export const workspaceInvitations = pgTable(
  'workspace_invitations',
  {
    id: id(),
    workspaceId: workspaceId(),
    email: text('email').notNull(),
    role: memberRole('role').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [unique('invitations_workspace_email').on(t.workspaceId, t.email)],
);

export const workflows = pgTable(
  'workflows',
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    enabled: boolean('enabled').notNull().default(false),
    /** Number of the live version in workflow_versions. */
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Target of composite foreign keys: a child row cannot point into another workspace.
    unique('workflows_id_workspace').on(t.id, t.workspaceId),
    index('workflows_workspace_idx').on(t.workspaceId, t.updatedAt),
  ],
);

export const workflowVersions = pgTable(
  'workflow_versions',
  {
    id: id(),
    workflowId: uuid('workflow_id')
      .notNull()
      .references(() => workflows.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    unique('versions_workflow_version').on(t.workflowId, t.version),
    unique('versions_id_workflow').on(t.id, t.workflowId),
  ],
);

export const workflowNodes = pgTable(
  'workflow_nodes',
  {
    versionId: uuid('version_id')
      .notNull()
      .references(() => workflowVersions.id, { onDelete: 'cascade' }),
    nodeKey: text('node_key').notNull(),
    type: text('type').notNull(),
    label: text('label').notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull(),
    x: doublePrecision('x').notNull(),
    y: doublePrecision('y').notNull(),
  },
  (t) => [primaryKey({ columns: [t.versionId, t.nodeKey] })],
);

export const workflowEdges = pgTable(
  'workflow_edges',
  {
    versionId: uuid('version_id').notNull(),
    edgeKey: text('edge_key').notNull(),
    source: text('source').notNull(),
    sourceHandle: text('source_handle').notNull(),
    target: text('target').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.versionId, t.edgeKey] }),
    foreignKey({
      name: 'edges_source_fk',
      columns: [t.versionId, t.source],
      foreignColumns: [workflowNodes.versionId, workflowNodes.nodeKey],
    }).onDelete('cascade'),
    foreignKey({
      name: 'edges_target_fk',
      columns: [t.versionId, t.target],
      foreignColumns: [workflowNodes.versionId, workflowNodes.nodeKey],
    }).onDelete('cascade'),
  ],
);

/** Exists only while an enabled workflow starts with a schedule trigger. */
export const workflowSchedules = pgTable(
  'workflow_schedules',
  {
    workflowId: uuid('workflow_id')
      .primaryKey()
      .references(() => workflows.id, { onDelete: 'cascade' }),
    cron: text('cron').notNull(),
    timezone: text('timezone').notNull(),
    nextRunAt: ts('next_run_at').notNull(),
  },
  (t) => [index('schedules_next_idx').on(t.nextRunAt)],
);

export const webhookEndpoints = pgTable('webhook_endpoints', {
  workflowId: uuid('workflow_id')
    .primaryKey()
    .references(() => workflows.id, { onDelete: 'cascade' }),
  publicId: text('public_id').notNull().unique(),
  secretEnc: text('secret_enc'),
  createdAt: createdAt(),
  rotatedAt: ts('rotated_at'),
});

/** Doubles as the job queue: workers claim `queued` rows with SKIP LOCKED. */
export const executions = pgTable(
  'executions',
  {
    id: id(),
    workspaceId: workspaceId(),
    workflowId: uuid('workflow_id').notNull(),
    versionId: uuid('version_id').notNull(),
    trigger: triggerType('trigger').notNull(),
    status: executionStatus('status').notNull().default('queued'),
    /** Unique per workflow. Stops duplicate webhook deliveries and schedule ticks. */
    dedupeKey: text('dedupe_key'),
    inputEnc: text('input_enc').notNull(),
    inputView: jsonb('input_view'),
    /** How many webhook-to-webhook hops led here; bounds self-triggering loops. */
    depth: integer('depth').notNull().default(0),
    runAt: ts('run_at').notNull().defaultNow(),
    lockToken: uuid('lock_token'),
    leaseExpiresAt: ts('lease_expires_at'),
    recoveries: integer('recoveries').notNull().default(0),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [
    foreignKey({
      name: 'executions_workflow_fk',
      columns: [t.workflowId, t.workspaceId],
      foreignColumns: [workflows.id, workflows.workspaceId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'executions_version_fk',
      columns: [t.versionId, t.workflowId],
      foreignColumns: [workflowVersions.id, workflowVersions.workflowId],
    }).onDelete('cascade'),
    uniqueIndex('executions_dedupe').on(t.workflowId, t.dedupeKey),
    index('executions_queue_idx')
      .on(t.runAt)
      .where(sql`status = 'queued'`),
    index('executions_running_idx')
      .on(t.workspaceId)
      .where(sql`status = 'running'`),
    index('executions_workspace_idx').on(t.workspaceId, t.createdAt, t.id),
    index('executions_workflow_idx').on(t.workflowId, t.createdAt),
    index('executions_version_idx').on(t.versionId),
    check('executions_finished', sql`(status in ('queued', 'running')) = (finished_at is null)`),
  ],
);

export const executionSteps = pgTable(
  'execution_steps',
  {
    executionId: uuid('execution_id')
      .notNull()
      .references(() => executions.id, { onDelete: 'cascade' }),
    nodeKey: text('node_key').notNull(),
    type: text('type').notNull(),
    label: text('label').notNull(),
    position: integer('position').notNull(),
    status: stepStatus('status').notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: ts('next_attempt_at'),
    /** Output handles that were activated; decides which branches run. */
    handles: jsonb('handles').$type<string[]>().notNull().default([]),
    /** Full output for later steps, encrypted, removed when the execution ends. */
    outputEnc: text('output_enc'),
    /** Redacted copies for display. */
    inputView: jsonb('input_view'),
    outputView: jsonb('output_view'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    startedAt: ts('started_at'),
    finishedAt: ts('finished_at'),
  },
  (t) => [primaryKey({ columns: [t.executionId, t.nodeKey] })],
);

export const executionLogs = pgTable(
  'execution_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    executionId: uuid('execution_id')
      .notNull()
      .references(() => executions.id, { onDelete: 'cascade' }),
    nodeKey: text('node_key'),
    level: noticeLevel('level').notNull(),
    message: text('message').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('logs_execution_idx').on(t.executionId, t.id)],
);

export const integrations = pgTable(
  'integrations',
  {
    id: id(),
    workspaceId: workspaceId(),
    type: text('type').notNull(),
    name: text('name').notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull(),
    secretEnc: text('secret_enc').notNull(),
    lastTestAt: ts('last_test_at'),
    lastTestOk: boolean('last_test_ok'),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [unique('integrations_workspace_name').on(t.workspaceId, t.name)],
);

export const tasks = pgTable(
  'tasks',
  {
    id: id(),
    workspaceId: workspaceId(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    status: taskStatus('status').notNull().default('open'),
    /** Lets a workflow update the task it created earlier. */
    externalKey: text('external_key'),
    executionId: uuid('execution_id').references(() => executions.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('tasks_workspace_key').on(t.workspaceId, t.externalKey),
    index('tasks_workspace_idx').on(t.workspaceId, t.createdAt),
    index('tasks_execution_idx').on(t.executionId),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    workspaceId: workspaceId(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    level: noticeLevel('level').notNull().default('info'),
    dedupeKey: text('dedupe_key').unique(),
    executionId: uuid('execution_id').references(() => executions.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
  },
  (t) => [
    index('notifications_workspace_idx').on(t.workspaceId, t.createdAt),
    index('notifications_execution_idx').on(t.executionId),
  ],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    id: id(),
    workspaceId: workspaceId(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    targetId: text('target_id'),
    detail: text('detail').notNull().default(''),
    createdAt: createdAt(),
  },
  (t) => [index('audit_workspace_idx').on(t.workspaceId, t.createdAt)],
);

export const rateLimits = pgTable(
  'rate_limits',
  {
    key: text('key').primaryKey(),
    count: integer('count').notNull(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [index('rate_limits_expires_idx').on(t.expiresAt)],
);

export const workerHeartbeats = pgTable('worker_heartbeats', {
  workerId: text('worker_id').primaryKey(),
  startedAt: ts('started_at').notNull().defaultNow(),
  lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
});
