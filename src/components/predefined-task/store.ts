import { buildWhere, toIso } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import type {
  PredefinedTask,
  PredefinedTaskQuery,
  PredefinedTaskSummary,
  TriggerTask,
  TriggerTaskQuery,
} from "./types.ts";
import { createExecutionStore } from "./execution-store.ts";
import type {
  EnabledTriggerTaskRow,
  PredefinedTaskRow,
  PredefinedTaskStore,
  TriggerTaskRow,
} from "./store-types.ts";

export type {
  EnabledTriggerTaskRow,
  PredefinedTaskRow,
  PredefinedTaskStore,
  TriggerExecutionRow,
  TriggerExecutionWrite,
  TriggerTaskRow,
} from "./store-types.ts";
export { toTriggerExecution } from "./execution-store.ts";

const TASK_COLUMNS = `id, name, workflow_id, harness_id, workspace_path,
  intent_template, revision, created_at, updated_at, created_by, updated_by`;
const TRIGGER_TASK_COLUMNS = `id, trigger_id, predefined_task_id, enabled, revision,
  created_at, updated_at, created_by, updated_by`;
const ENABLED_TASK_COLUMNS = `t.id, t.name, t.workflow_id, t.harness_id, t.workspace_path,
  t.intent_template, t.revision, t.created_at, t.updated_at, t.created_by, t.updated_by`;

export function toPredefinedTask(row: PredefinedTaskRow): PredefinedTask {
  return {
    id: row.id,
    name: row.name,
    workflowId: row.workflow_id,
    harnessId: row.harness_id,
    workspacePath: row.workspace_path,
    intentTemplate: row.intent_template,
    revision: row.revision,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function toPredefinedTaskSummary(row: PredefinedTaskRow): PredefinedTaskSummary {
  const task = toPredefinedTask(row);
  const { intentTemplate: _intentTemplate, ...summary } = task;
  return summary;
}

export function toTriggerTask(row: TriggerTaskRow): TriggerTask {
  return {
    id: row.id,
    triggerId: row.trigger_id,
    predefinedTaskId: row.predefined_task_id,
    enabled: row.enabled,
    revision: row.revision,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

type TaskWriteStore = Pick<PredefinedTaskStore, "insertTask" | "updateTask" | "deleteTask">;

function createTaskWriteStore(): TaskWriteStore {
  return {
    insertTask: async (tx, input) => {
      await tx.query(
        `insert into predefined_task
           (id, name, workflow_id, harness_id, workspace_path, intent_template,
            revision, created_at, updated_at, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, 1, $7, $7, $8, $8)`,
        [
          input.id,
          input.name,
          input.workflowId,
          input.harnessId,
          input.workspacePath,
          input.intentTemplate,
          input.now,
          input.actor,
        ],
      );
    },
    updateTask: async (tx, input) => {
      const rows = await tx.query<{ id: string }>(
        `update predefined_task
            set name = $1, workflow_id = $2, harness_id = $3, workspace_path = $4,
                intent_template = $5, revision = revision + 1,
                updated_at = $6, updated_by = $7
          where id = $8 and revision = $9
          returning id`,
        [
          input.name,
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
    deleteTask: async (tx, id, revision) => {
      const rows = await tx.query<{ id: string }>(
        "delete from predefined_task where id = $1 and revision = $2 returning id",
        [id, revision],
      );
      return rows.length;
    },
  };
}

type TaskReadStore = Pick<
  PredefinedTaskStore,
  "findTask" | "listTasks" | "listTriggerTaskIdsByTask"
>;

function createTaskReadStore(): TaskReadStore {
  return {
    findTask: async (tx, id, forUpdate = false) =>
      tx.one<PredefinedTaskRow>(
        `select ${TASK_COLUMNS} from predefined_task where id = $1${forUpdate ? " for update" : ""}`,
        [id],
      ),
    listTasks: async (tx, query) => {
      const { where, params } = buildWhere(query, [
        { key: "workflowId", column: "workflow_id" },
        { key: "harnessId", column: "harness_id" },
      ]);
      const count = await tx.one<{ total: number }>(
        `select count(*)::int as total from predefined_task ${where}`,
        params,
      );
      const rows = await tx.query<PredefinedTaskRow>(
        `select ${TASK_COLUMNS} from predefined_task ${where}
          order by updated_at desc, id asc
          limit $${params.length + 1} offset $${params.length + 2}`,
        [...params, query.page.limit, query.page.offset],
      );
      return { rows, total: count?.total ?? 0 };
    },
    listTriggerTaskIdsByTask: async (tx, taskId) => {
      const rows = await tx.query<{ trigger_id: string }>(
        `select trigger_id from trigger_task
          where predefined_task_id = $1
          order by trigger_id asc`,
        [taskId],
      );
      return rows.map((row) => row.trigger_id);
    },
  };
}

type TriggerTaskWriteStore = Pick<
  PredefinedTaskStore,
  "insertTriggerTask" | "setTriggerTaskEnabled" | "deleteTriggerTask"
>;

function createTriggerTaskWriteStore(): TriggerTaskWriteStore {
  return {
    insertTriggerTask: async (tx, input) => {
      await tx.query(
        `insert into trigger_task
           (id, trigger_id, predefined_task_id, enabled, revision,
            created_at, updated_at, created_by, updated_by)
         values ($1, $2, $3, $4, 1, $5, $5, $6, $6)`,
        [
          input.id,
          input.triggerId,
          input.predefinedTaskId,
          input.enabled,
          input.now,
          input.actor,
        ],
      );
    },
    setTriggerTaskEnabled: async (tx, input) => {
      const rows = await tx.query<{ id: string }>(
        `update trigger_task
            set enabled = $1, revision = revision + 1, updated_at = $2, updated_by = $3
          where id = $4 and revision = $5
          returning id`,
        [input.enabled, input.now, input.actor, input.id, input.revision],
      );
      return rows.length;
    },
    deleteTriggerTask: async (tx, id, revision) => {
      const rows = await tx.query<{ id: string }>(
        "delete from trigger_task where id = $1 and revision = $2 returning id",
        [id, revision],
      );
      return rows.length;
    },
  };
}

type TriggerTaskReadStore = Pick<
  PredefinedTaskStore,
  "findTriggerTask" | "listTriggerTasks" | "listEnabledTriggerTasks"
>;

function createTriggerTaskReadStore(): TriggerTaskReadStore {
  return {
    findTriggerTask: async (tx, id, forUpdate = false) =>
      tx.one<TriggerTaskRow>(
        `select ${TRIGGER_TASK_COLUMNS} from trigger_task
          where id = $1${forUpdate ? " for update" : ""}`,
        [id],
      ),
    listTriggerTasks: async (tx, query) => {
      const count = await tx.one<{ total: number }>(
        "select count(*)::int as total from trigger_task where trigger_id = $1",
        [query.triggerId],
      );
      const rows = await tx.query<TriggerTaskRow>(
        `select ${TRIGGER_TASK_COLUMNS} from trigger_task
          where trigger_id = $1
          order by created_at asc, id asc
          limit $2 offset $3`,
        [query.triggerId, query.page.limit, query.page.offset],
      );
      return { rows, total: count?.total ?? 0 };
    },
    listEnabledTriggerTasks: (tx, triggerId) =>
      tx.query<EnabledTriggerTaskRow>(
        `select ${ENABLED_TASK_COLUMNS}, tt.id as trigger_task_id, tt.trigger_id as trigger_id
           from trigger_task tt
           join predefined_task t on t.id = tt.predefined_task_id
          where tt.trigger_id = $1 and tt.enabled
          order by tt.created_at asc, tt.id asc`,
        [triggerId],
      ),
  };
}

export function createPredefinedTaskStore(): PredefinedTaskStore {
  return {
    ...createTaskWriteStore(),
    ...createTaskReadStore(),
    ...createTriggerTaskWriteStore(),
    ...createTriggerTaskReadStore(),
    ...createExecutionStore(),
  };
}
