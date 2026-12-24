import { buildWhere, toIso, toIsoOrNull } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import type {
  ScheduledExecution,
  ScheduledExecutionError,
  ScheduledExecutionState,
  ScheduledTask,
  ScheduledTaskQuery,
  ScheduledTaskSummary,
} from "./types.ts";

export type ScheduledTaskRow = {
  id: string;
  name: string;
  trigger_id: string;
  workflow_id: string;
  harness_id: string;
  workspace_path: string;
  intent_template: string;
  enabled: boolean;
  revision: number;
  created_at: Date | string;
  updated_at: Date | string;
  created_by: string | null;
  updated_by: string | null;
};

export type ScheduledExecutionRow = {
  id: string;
  task_id: string;
  trigger_id: string;
  trigger_occurrence_id: string;
  scheduled_for: Date | string;
  workflow_id: string;
  harness_id: string;
  workspace_path: string;
  intent_markdown: string;
  state: ScheduledExecutionState;
  attempts: number;
  run_id: string | null;
  error: ScheduledExecutionError | null;
  created_at: Date | string;
  updated_at: Date | string;
  started_at: Date | string | null;
};

type ScheduledTaskWrite = {
  id: string;
  name: string;
  triggerId: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentTemplate: string;
  enabled: boolean;
  now: Date;
  actor: string | null;
};

type ScheduledExecutionWrite = {
  id: string;
  taskId: string;
  triggerId: string;
  triggerOccurrenceId: string;
  scheduledFor: Date;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentMarkdown: string;
  now: Date;
};

const TASK_COLUMNS = `id, name, trigger_id, workflow_id, harness_id, workspace_path,
  intent_template, enabled, revision, created_at, updated_at, created_by, updated_by`;
const EXECUTION_COLUMNS = `id, task_id, trigger_id, trigger_occurrence_id, scheduled_for,
  workflow_id, harness_id, workspace_path, intent_markdown, state, attempts,
  run_id, error, created_at, updated_at, started_at`;

export function toScheduledTask(row: ScheduledTaskRow): ScheduledTask {
  return {
    id: row.id,
    name: row.name,
    triggerId: row.trigger_id,
    workflowId: row.workflow_id,
    harnessId: row.harness_id,
    workspacePath: row.workspace_path,
    intentTemplate: row.intent_template,
    enabled: row.enabled,
    revision: row.revision,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function toScheduledTaskSummary(row: ScheduledTaskRow): ScheduledTaskSummary {
  const task = toScheduledTask(row);
  const { intentTemplate: _intentTemplate, ...summary } = task;
  return summary;
}

export function toScheduledExecution(row: ScheduledExecutionRow): ScheduledExecution {
  return {
    id: row.id,
    taskId: row.task_id,
    triggerId: row.trigger_id,
    scheduledFor: toIso(row.scheduled_for),
    state: row.state,
    attempts: row.attempts,
    runId: row.run_id,
    error: row.error,
    createdAt: toIso(row.created_at),
    startedAt: toIsoOrNull(row.started_at),
  };
}

export type ScheduledTaskStore = {
  insertTask(tx: Db, input: ScheduledTaskWrite): Promise<void>;
  updateTask(
    tx: Db,
    input: {
      id: string;
      revision: number;
      name: string;
      triggerId: string;
      workflowId: string;
      harnessId: string;
      workspacePath: string;
      intentTemplate: string;
      now: Date;
      actor: string | null;
    },
  ): Promise<number>;
  setEnabled(
    tx: Db,
    input: {
      id: string;
      revision: number;
      enabled: boolean;
      now: Date;
      actor: string | null;
    },
  ): Promise<number>;
  deleteTask(tx: Db, id: string, revision: number): Promise<number>;
  findTask(tx: Db, id: string, forUpdate?: boolean): Promise<ScheduledTaskRow | null>;
  listTasks(
    tx: Db,
    query: ScheduledTaskQuery,
  ): Promise<{ rows: ScheduledTaskRow[]; total: number }>;
  listEnabledTasksByTrigger(tx: Db, triggerId: string): Promise<ScheduledTaskRow[]>;
  insertExecution(tx: Db, input: ScheduledExecutionWrite): Promise<void>;
  listExecutions(
    tx: Db,
    input: { taskId: string; limit: number; offset: number },
  ): Promise<{ rows: ScheduledExecutionRow[]; total: number }>;
  listStartCandidates(tx: Db, limit: number): Promise<ScheduledExecutionRow[]>;
  claimPending(tx: Db, id: string, now: Date): Promise<ScheduledExecutionRow | null>;
  claimRetry(
    tx: Db,
    id: string,
    attempts: number,
    now: Date,
  ): Promise<ScheduledExecutionRow | null>;
  failExhausted(
    tx: Db,
    id: string,
    error: ScheduledExecutionError,
    now: Date,
  ): Promise<number>;
  markStarted(tx: Db, id: string, runId: string, now: Date): Promise<number>;
  markFailed(
    tx: Db,
    id: string,
    error: ScheduledExecutionError,
    now: Date,
  ): Promise<number>;
};

type TaskWriteStore = Pick<
  ScheduledTaskStore,
  "insertTask" | "updateTask" | "setEnabled" | "deleteTask"
>;

function createTaskWriteStore(): TaskWriteStore {
  return {
    insertTask: async (tx, input) => {
      await tx.query(
        `insert into scheduled_task
           (id, name, trigger_id, workflow_id, harness_id, workspace_path, intent_template,
            enabled, revision, created_at, updated_at, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 1, $9, $9, $10, $10)`,
        [
          input.id,
          input.name,
          input.triggerId,
          input.workflowId,
          input.harnessId,
          input.workspacePath,
          input.intentTemplate,
          input.enabled,
          input.now,
          input.actor,
        ],
      );
    },
    updateTask: async (tx, input) => {
      const rows = await tx.query<{ id: string }>(
        `update scheduled_task
            set name = $1, trigger_id = $2, workflow_id = $3, harness_id = $4,
                workspace_path = $5, intent_template = $6, revision = revision + 1,
                updated_at = $7, updated_by = $8
          where id = $9 and revision = $10
          returning id`,
        [
          input.name,
          input.triggerId,
          input.workflowId,
          input.harnessId,
          input.workspacePath,
          input.intentTemplate,
          input.now,
          input.actor,
          input.id,
          input.revision,
        ],
      );
      return rows.length;
    },
    setEnabled: async (tx, input) => {
      const rows = await tx.query<{ id: string }>(
        `update scheduled_task
            set enabled = $1, revision = revision + 1, updated_at = $2, updated_by = $3
          where id = $4 and revision = $5
          returning id`,
        [input.enabled, input.now, input.actor, input.id, input.revision],
      );
      return rows.length;
    },
    deleteTask: async (tx, id, revision) => {
      const rows = await tx.query<{ id: string }>(
        "delete from scheduled_task where id = $1 and revision = $2 returning id",
        [id, revision],
      );
      return rows.length;
    },
  };
}

type TaskReadStore = Pick<
  ScheduledTaskStore,
  "findTask" | "listTasks" | "listEnabledTasksByTrigger"
>;

function createTaskReadStore(): TaskReadStore {
  return {
    findTask: async (tx, id, forUpdate = false) =>
      tx.one<ScheduledTaskRow>(
        `select ${TASK_COLUMNS} from scheduled_task where id = $1${forUpdate ? " for update" : ""}`,
        [id],
      ),
    listTasks: async (tx, query) => {
      const { where, params } = buildWhere(query, [
        { key: "triggerId", column: "trigger_id" },
        { key: "workflowId", column: "workflow_id" },
        { key: "enabled", column: "enabled" },
      ]);
      const count = await tx.one<{ total: number }>(
        `select count(*)::int as total from scheduled_task ${where}`,
        params,
      );
      const rows = await tx.query<ScheduledTaskRow>(
        `select ${TASK_COLUMNS} from scheduled_task ${where}
          order by updated_at desc, id asc
          limit $${params.length + 1} offset $${params.length + 2}`,
        [...params, query.page.limit, query.page.offset],
      );
      return { rows, total: count?.total ?? 0 };
    },
    listEnabledTasksByTrigger: (tx, triggerId) =>
      tx.query<ScheduledTaskRow>(
        `select ${TASK_COLUMNS} from scheduled_task
          where trigger_id = $1 and enabled
          order by created_at asc, id asc`,
        [triggerId],
      ),
  };
}

type ExecutionSeedStore = Pick<ScheduledTaskStore, "insertExecution" | "listExecutions">;

function createExecutionSeedStore(): ExecutionSeedStore {
  return {
    insertExecution: async (tx, input) => {
      await tx.query(
        `insert into scheduled_execution
           (id, task_id, trigger_id, trigger_occurrence_id, scheduled_for,
            workflow_id, harness_id, workspace_path, intent_markdown,
            state, attempts, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'pending', 0, $10, $10)
         on conflict (task_id, trigger_occurrence_id) do nothing`,
        [
          input.id,
          input.taskId,
          input.triggerId,
          input.triggerOccurrenceId,
          input.scheduledFor,
          input.workflowId,
          input.harnessId,
          input.workspacePath,
          input.intentMarkdown,
          input.now,
        ],
      );
    },
    listExecutions: async (tx, input) => {
      const count = await tx.one<{ total: number }>(
        "select count(*)::int as total from scheduled_execution where task_id = $1",
        [input.taskId],
      );
      const rows = await tx.query<ScheduledExecutionRow>(
        `select ${EXECUTION_COLUMNS} from scheduled_execution
          where task_id = $1
          order by scheduled_for desc, id asc
          limit $2 offset $3`,
        [input.taskId, input.limit, input.offset],
      );
      return { rows, total: count?.total ?? 0 };
    },
  };
}

type ExecutionWorkerStore = Pick<
  ScheduledTaskStore,
  | "listStartCandidates"
  | "claimPending"
  | "claimRetry"
  | "failExhausted"
  | "markStarted"
  | "markFailed"
>;

function createExecutionWorkerStore(): ExecutionWorkerStore {
  return {
    listStartCandidates: (tx, limit) =>
      tx.query<ScheduledExecutionRow>(
        `select ${EXECUTION_COLUMNS} from scheduled_execution
          where state in ('pending', 'starting')
          order by created_at asc, id asc
          limit $1`,
        [limit],
      ),
    claimPending: (tx, id, now) =>
      tx.one<ScheduledExecutionRow>(
        `update scheduled_execution
            set state = 'starting', attempts = attempts + 1, updated_at = $2
          where id = $1 and state = 'pending' and attempts = 0
          returning ${EXECUTION_COLUMNS}`,
        [id, now],
      ),
    claimRetry: (tx, id, attempts, now) =>
      tx.one<ScheduledExecutionRow>(
        `update scheduled_execution
            set state = 'starting', attempts = attempts + 1, updated_at = $3
          where id = $1 and state = 'starting' and attempts = $2
          returning ${EXECUTION_COLUMNS}`,
        [id, attempts, now],
      ),
    failExhausted: async (tx, id, error, now) => {
      const rows = await tx.query<{ id: string }>(
        `update scheduled_execution
            set state = 'failed', error = $2::text::jsonb, updated_at = $3
          where id = $1 and state = 'starting' and attempts >= 2
          returning id`,
        [id, JSON.stringify(error), now],
      );
      return rows.length;
    },
    markStarted: async (tx, id, runId, now) => {
      const rows = await tx.query<{ id: string }>(
        `update scheduled_execution
            set state = 'started', run_id = $2, started_at = $3, updated_at = $3, error = null
          where id = $1 and state = 'starting'
          returning id`,
        [id, runId, now],
      );
      return rows.length;
    },
    markFailed: async (tx, id, error, now) => {
      const rows = await tx.query<{ id: string }>(
        `update scheduled_execution
            set state = 'failed', error = $2::text::jsonb, updated_at = $3
          where id = $1 and state = 'starting'
          returning id`,
        [id, JSON.stringify(error), now],
      );
      return rows.length;
    },
  };
}

export function createScheduledTaskStore(): ScheduledTaskStore {
  return {
    ...createTaskWriteStore(),
    ...createTaskReadStore(),
    ...createExecutionSeedStore(),
    ...createExecutionWorkerStore(),
  };
}
