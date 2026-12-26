import type { Page, PageQuery } from "../../core/kernel/index.ts";

export type PredefinedTask = {
  id: string;
  name: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentTemplate: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type PredefinedTaskSummary = Omit<PredefinedTask, "intentTemplate">;

export type CreatePredefinedTask = {
  name: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentTemplate: string;
};

export type UpdatePredefinedTask = {
  name?: string;
  workflowId?: string;
  harnessId?: string;
  workspacePath?: string;
  intentTemplate?: string;
};

export type PredefinedTaskQuery = {
  workflowId?: string;
  harnessId?: string;
  page: PageQuery;
};

export type TriggerTask = {
  id: string;
  triggerId: string;
  predefinedTaskId: string;
  enabled: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type CreateTriggerTask = {
  predefinedTaskId: string;
  enabled?: boolean;
};

export type TriggerTaskQuery = {
  triggerId: string;
  page: PageQuery;
};

export type TriggerExecutionState = "pending" | "starting" | "started" | "failed";

export type TriggerExecutionError = {
  code: string;
  message: string;
};

export type TriggerExecution = {
  id: string;
  triggerTaskId: string;
  triggerId: string;
  predefinedTaskId: string;
  scheduledFor: string;
  state: TriggerExecutionState;
  attempts: number;
  runId: string | null;
  error: TriggerExecutionError | null;
  createdAt: string;
  startedAt: string | null;
};

export type PredefinedTaskService = {
  createPredefinedTask(
    input: CreatePredefinedTask,
    actor?: string,
  ): Promise<{ id: string; revision: number }>;
  updatePredefinedTask(
    id: string,
    revision: number,
    input: UpdatePredefinedTask,
    actor?: string,
  ): Promise<{ id: string; revision: number }>;
  deletePredefinedTask(id: string, revision: number): Promise<void>;
  getPredefinedTask(id: string): Promise<PredefinedTask>;
  listPredefinedTasks(query: PredefinedTaskQuery): Promise<Page<PredefinedTaskSummary>>;
  listTriggerTasks(query: TriggerTaskQuery): Promise<Page<TriggerTask>>;
  createTriggerTask(
    triggerId: string,
    input: CreateTriggerTask,
    actor?: string,
  ): Promise<{ id: string; revision: number }>;
  setTriggerTaskEnabled(
    id: string,
    revision: number,
    enabled: boolean,
    actor?: string,
  ): Promise<{ id: string; revision: number }>;
  deleteTriggerTask(id: string, revision: number): Promise<void>;
  /** 手动立即执行触发器中的一个任务绑定；不写触发执行记录。 */
  executeTriggerTask(
    id: string,
    input: { macroTime?: string } | undefined,
    actor?: string,
  ): Promise<{ runId: string }>;
  listTriggerExecutions(input: {
    triggerTaskId: string;
    page: PageQuery;
  }): Promise<Page<TriggerExecution>>;
  /** 服务启动：启动触发消费与待启动执行处理循环。 */
  start(): Promise<void>;
  stop(): void;
  /** 后台处理的一次推进；测试可显式调用。 */
  tick(): Promise<void>;
};
