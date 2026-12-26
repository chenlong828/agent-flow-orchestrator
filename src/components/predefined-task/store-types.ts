import type { Db } from "../../core/platform/index.ts";
import type {
  PredefinedTaskQuery,
  TriggerExecutionError,
  TriggerExecutionState,
  TriggerTaskQuery,
} from "./types.ts";

export type PredefinedTaskRow = {
  id: string;
  name: string;
  workflow_id: string;
  harness_id: string;
  workspace_path: string;
  intent_template: string;
  revision: number;
  created_at: Date | string;
  updated_at: Date | string;
  created_by: string | null;
  updated_by: string | null;
};

export type TriggerTaskRow = {
  id: string;
  trigger_id: string;
  predefined_task_id: string;
  enabled: boolean;
  revision: number;
  created_at: Date | string;
  updated_at: Date | string;
  created_by: string | null;
  updated_by: string | null;
};

export type TriggerExecutionRow = {
  id: string;
  trigger_task_id: string;
  trigger_id: string;
  predefined_task_id: string;
  trigger_occurrence_id: string;
  scheduled_for: Date | string;
  workflow_id: string;
  harness_id: string;
  workspace_path: string;
  intent_markdown: string;
  state: TriggerExecutionState;
  attempts: number;
  run_id: string | null;
  error: TriggerExecutionError | null;
  created_at: Date | string;
  updated_at: Date | string;
  started_at: Date | string | null;
};

export type EnabledTriggerTaskRow = PredefinedTaskRow & {
  trigger_task_id: string;
  trigger_id: string;
};

type PredefinedTaskWrite = {
  id: string;
  name: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentTemplate: string;
  now: Date;
  actor: string | null;
};

type TriggerTaskWrite = {
  id: string;
  triggerId: string;
  predefinedTaskId: string;
  enabled: boolean;
  now: Date;
  actor: string | null;
};

export type TriggerExecutionWrite = {
  id: string;
  triggerTaskId: string;
  triggerId: string;
  predefinedTaskId: string;
  triggerOccurrenceId: string;
  scheduledFor: Date;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentMarkdown: string;
  now: Date;
};

export type PredefinedTaskStore = {
  insertTask(tx: Db, input: PredefinedTaskWrite): Promise<void>;
  updateTask(
    tx: Db,
    input: {
      id: string;
      revision: number;
      name: string;
      workflowId: string;
      harnessId: string;
      workspacePath: string;
      intentTemplate: string;
      now: Date;
      actor: string | null;
    },
  ): Promise<number>;
  deleteTask(tx: Db, id: string, revision: number): Promise<number>;
  findTask(tx: Db, id: string, forUpdate?: boolean): Promise<PredefinedTaskRow | null>;
  listTasks(
    tx: Db,
    query: PredefinedTaskQuery,
  ): Promise<{ rows: PredefinedTaskRow[]; total: number }>;
  listTriggerTaskIdsByTask(tx: Db, taskId: string): Promise<string[]>;
  insertTriggerTask(tx: Db, input: TriggerTaskWrite): Promise<void>;
  findTriggerTask(tx: Db, id: string, forUpdate?: boolean): Promise<TriggerTaskRow | null>;
  listTriggerTasks(
    tx: Db,
    query: TriggerTaskQuery,
  ): Promise<{ rows: TriggerTaskRow[]; total: number }>;
  setTriggerTaskEnabled(
    tx: Db,
    input: {
      id: string;
      revision: number;
      enabled: boolean;
      now: Date;
      actor: string | null;
    },
  ): Promise<number>;
  deleteTriggerTask(tx: Db, id: string, revision: number): Promise<number>;
  listEnabledTriggerTasks(tx: Db, triggerId: string): Promise<EnabledTriggerTaskRow[]>;
  insertExecution(tx: Db, input: TriggerExecutionWrite): Promise<void>;
  listExecutions(
    tx: Db,
    input: { triggerTaskId: string; limit: number; offset: number },
  ): Promise<{ rows: TriggerExecutionRow[]; total: number }>;
  listStartCandidates(tx: Db, limit: number): Promise<TriggerExecutionRow[]>;
  claimPending(tx: Db, id: string, now: Date): Promise<TriggerExecutionRow | null>;
  claimRetry(
    tx: Db,
    id: string,
    attempts: number,
    now: Date,
  ): Promise<TriggerExecutionRow | null>;
  failExhausted(
    tx: Db,
    id: string,
    error: TriggerExecutionError,
    now: Date,
  ): Promise<number>;
  markStarted(tx: Db, id: string, runId: string, now: Date): Promise<number>;
  markFailed(
    tx: Db,
    id: string,
    error: TriggerExecutionError,
    now: Date,
  ): Promise<number>;
};
