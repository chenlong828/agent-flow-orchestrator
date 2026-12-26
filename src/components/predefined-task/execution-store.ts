import { toIso, toIsoOrNull } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import type { TriggerExecution, TriggerExecutionError } from "./types.ts";
import type { PredefinedTaskStore, TriggerExecutionRow, TriggerExecutionWrite } from "./store-types.ts";

const EXECUTION_COLUMNS = `id, trigger_task_id, trigger_id, predefined_task_id,
  trigger_occurrence_id, scheduled_for, workflow_id, harness_id, workspace_path,
  intent_markdown, state, attempts, run_id, error, created_at, updated_at, started_at`;
export function toTriggerExecution(row: TriggerExecutionRow): TriggerExecution {
  return {
    id: row.id,
    triggerTaskId: row.trigger_task_id,
    triggerId: row.trigger_id,
    predefinedTaskId: row.predefined_task_id,
    scheduledFor: toIso(row.scheduled_for),
    state: row.state,
    attempts: row.attempts,
    runId: row.run_id,
    error: row.error,
    createdAt: toIso(row.created_at),
    startedAt: toIsoOrNull(row.started_at),
  };
}

type ExecutionSeedStore = Pick<PredefinedTaskStore, "insertExecution" | "listExecutions">;

function createExecutionSeedStore(): ExecutionSeedStore {
  return {
    insertExecution: async (tx, input) => {
      await tx.query(
        `insert into trigger_execution
           (id, trigger_task_id, trigger_id, predefined_task_id, trigger_occurrence_id,
            scheduled_for, workflow_id, harness_id, workspace_path, intent_markdown,
            state, attempts, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending', 0, $11, $11)
         on conflict (trigger_task_id, trigger_occurrence_id) do nothing`,
        [
          input.id,
          input.triggerTaskId,
          input.triggerId,
          input.predefinedTaskId,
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
        "select count(*)::int as total from trigger_execution where trigger_task_id = $1",
        [input.triggerTaskId],
      );
      const rows = await tx.query<TriggerExecutionRow>(
        `select ${EXECUTION_COLUMNS} from trigger_execution
          where trigger_task_id = $1
          order by scheduled_for desc, id asc
          limit $2 offset $3`,
        [input.triggerTaskId, input.limit, input.offset],
      );
      return { rows, total: count?.total ?? 0 };
    },
  };
}

type ExecutionWorkerStore = Pick<
  PredefinedTaskStore,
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
      tx.query<TriggerExecutionRow>(
        `select ${EXECUTION_COLUMNS} from trigger_execution
          where state in ('pending', 'starting')
          order by created_at asc, id asc
          limit $1`,
        [limit],
      ),
    claimPending: (tx, id, now) =>
      tx.one<TriggerExecutionRow>(
        `update trigger_execution
            set state = 'starting', attempts = attempts + 1, updated_at = $2
          where id = $1 and state = 'pending' and attempts = 0
          returning ${EXECUTION_COLUMNS}`,
        [id, now],
      ),
    claimRetry: (tx, id, attempts, now) =>
      tx.one<TriggerExecutionRow>(
        `update trigger_execution
            set state = 'starting', attempts = attempts + 1, updated_at = $3
          where id = $1 and state = 'starting' and attempts = $2
          returning ${EXECUTION_COLUMNS}`,
        [id, attempts, now],
      ),
    failExhausted: async (tx, id, error, now) => {
      const rows = await tx.query<{ id: string }>(
        `update trigger_execution
            set state = 'failed', error = $2::text::jsonb, updated_at = $3
          where id = $1 and state = 'starting' and attempts >= 2
          returning id`,
        [id, JSON.stringify(error), now],
      );
      return rows.length;
    },
    markStarted: async (tx, id, runId, now) => {
      const rows = await tx.query<{ id: string }>(
        `update trigger_execution
            set state = 'started', run_id = $2, started_at = $3, updated_at = $3, error = null
          where id = $1 and state = 'starting'
          returning id`,
        [id, runId, now],
      );
      return rows.length;
    },
    markFailed: async (tx, id, error, now) => {
      const rows = await tx.query<{ id: string }>(
        `update trigger_execution
            set state = 'failed', error = $2::text::jsonb, updated_at = $3
          where id = $1 and state = 'starting'
          returning id`,
        [id, JSON.stringify(error), now],
      );
      return rows.length;
    },
  };
}

type ExecutionStore = Pick<PredefinedTaskStore, "insertExecution" | "listExecutions" | "listStartCandidates" | "claimPending" | "claimRetry" | "failExhausted" | "markStarted" | "markFailed">;

export function createExecutionStore(): ExecutionStore {
  return {
    ...createExecutionSeedStore(),
    ...createExecutionWorkerStore(),
  };
}
