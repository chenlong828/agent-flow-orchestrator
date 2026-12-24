import type { Page, PageQuery } from "../../core/kernel/index.ts";

export type ScheduledTask = {
  id: string;
  name: string;
  triggerId: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentTemplate: string;
  enabled: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type ScheduledTaskSummary = Omit<ScheduledTask, "intentTemplate">;

export type CreateScheduledTask = {
  name: string;
  triggerId: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentTemplate: string;
  enabled?: boolean;
};

export type UpdateScheduledTask = {
  name?: string;
  triggerId?: string;
  workflowId?: string;
  harnessId?: string;
  workspacePath?: string;
  intentTemplate?: string;
};

export type ScheduledTaskQuery = {
  triggerId?: string;
  workflowId?: string;
  enabled?: boolean;
  page: PageQuery;
};

export type ScheduledExecutionState = "pending" | "starting" | "started" | "failed";

export type ScheduledExecutionError = {
  code: string;
  message: string;
};

export type ScheduledExecution = {
  id: string;
  taskId: string;
  triggerId: string;
  scheduledFor: string;
  state: ScheduledExecutionState;
  attempts: number;
  runId: string | null;
  error: ScheduledExecutionError | null;
  createdAt: string;
  startedAt: string | null;
};

export type ScheduledTaskService = {
  create(
    input: CreateScheduledTask,
    actor?: string,
  ): Promise<{ id: string; revision: number }>;
  update(
    id: string,
    revision: number,
    input: UpdateScheduledTask,
    actor?: string,
  ): Promise<{ id: string; revision: number }>;
  setEnabled(
    id: string,
    revision: number,
    enabled: boolean,
    actor?: string,
  ): Promise<{ id: string; revision: number }>;
  delete(id: string, revision: number): Promise<void>;
  get(id: string): Promise<ScheduledTask>;
  list(query: ScheduledTaskQuery): Promise<Page<ScheduledTaskSummary>>;
  /** 手动立即执行；不写触发执行记录。 */
  execute(
    id: string,
    input: { macroTime?: string } | undefined,
    actor?: string,
  ): Promise<{ runId: string }>;
  listExecutions(input: {
    taskId: string;
    page: PageQuery;
  }): Promise<Page<ScheduledExecution>>;
  /** 服务启动：启动触发消费与待启动执行处理循环。 */
  start(): Promise<void>;
  stop(): void;
  /** 后台处理的一次推进；测试可显式调用。 */
  tick(): Promise<void>;
};
