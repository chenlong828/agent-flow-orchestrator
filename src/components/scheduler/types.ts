import type { SkillPackageRef } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";

export type TaskState = "queued" | "dispatched" | "done";
export type TaskOutcome = "succeeded" | "failed" | "cancelled" | "timeout";

export type SkillSet = { digest: string; packages: SkillPackageRef[] };

export type ResultSignalContract = {
  version: number;
  kind: "review_verdict" | "confirmation_request";
  required: boolean;
  schema: Record<string, unknown>;
};

export type TaskSignal = {
  seq: number;
  at: string;
  kind: "review_verdict" | "confirmation_request";
  data: Record<string, unknown>;
};

export type TaskDraft = {
  instanceId: string;
  /** 所属 workflow run；手工任务可缺。只作 run 归属与按实例 run 串行判定，不下发 client。 */
  runId?: string;
  nodeId: string;
  prompt: string;
  /** 单个任务终止上界，>0；默认由 run 配置决定（60 分钟）。 */
  timeoutMs: number;
  skillIds: string[];
  /** v3：run 的 task-space 绝对路径；必填，由上游编排传入。 */
  taskSpacePath: string;
  /** v3 加法：结果信号契约；opaque，调度器只持久化与透传。 */
  resultSignal?: ResultSignalContract;
  /** v3 加法：额外挂载的确认工具契约（review 用）；opaque，纳入 S-05 稳定内容。 */
  confirmation?: ResultSignalContract;
  /** v3 加法：确认点续跑同一 session；缺省新建。 */
  resumeSessionId?: string;
  /** 人工答复后的调度时间；与 continuationAt 互斥，只用于队列排序。 */
  answeredAt?: Date;
  /** 当前 run 连续执行的调度时间；与 answeredAt 互斥，只用于队列排序。 */
  continuationAt?: Date;
};

/** `task.result_signal` 列的内部形态：两个契约一起冻结，重派时原样下发。 */
export type TaskSignalBundle = {
  resultSignal?: ResultSignalContract;
  confirmation?: ResultSignalContract;
};

export type EnqueueInput = { tasks: TaskDraft[]; actor?: string };

export type ResumeTaskOptions = {
  /** 人工答复时间；缺省为当前时钟。 */
  answeredAt?: Date;
  /** 任务所属 run；已有 run_id 时保留。 */
  runId?: string;
  /** 可选续跑提示词；trim 后为空按默认继续语义（不携带）。 */
  resumePrompt?: string;
  /** 传入时在调用方事务内重开任务且不唤醒；由调用方提交后唤醒 client。 */
  tx?: Db;
};

export type EnqueueOptions = {
  /**
   * 传入时：任务行插入跑在调用方事务内，且本方法**不唤醒**；
   * 由调用方在提交后调 `notifyClient`，保证唤醒时任务行与关联字段同时可见。
   */
  tx?: Db;
};

export type EnqueueResult = {
  taskIds: string[];
  skillSets: { instanceId: string; skillSet: SkillSet }[];
  /** 任务所属 client 的 ID（去重）；传入 `tx` 时由调用方据此唤醒。 */
  clientIds: string[];
};

export type RunningRef = {
  taskId: string;
  instanceId: string;
  startedAt: string;
  lastEventAt?: string;
};

export type FinishedRef = { taskId: string; attempt: number; finishedAt: string };

export type ClientReport = {
  free: number;
  running: RunningRef[];
  finished: FinishedRef[];
};

export type PollOptions = {
  holdMs: number;
  /** client 自报能力（poll 头）；旧 client 缺省为空。 */
  capabilities?: string[];
};

export type TaskEnvelope = {
  taskId: string;
  instanceId: string;
  nodeId: string;
  attempt: number;
  prompt: string;
  workspacePath: string;
  taskSpacePath: string;
  timeoutMs: number;
  skillSet: SkillSet;
  resultSignal?: ResultSignalContract;
  confirmation?: ResultSignalContract;
  resumeSessionId?: string;
  /** 本次重开 attempt 的人工续跑提示词；仅任务行 resume_prompt 非 NULL 时出现。 */
  resumePrompt?: string;
};

export type DispatchDecision = {
  tasks: TaskEnvelope[];
  stop: boolean;
  cancelInstances: string[];
  nextPollAfterMs: number;
};

export type TaskError = {
  class: "workspace" | "asset" | "runtime" | "protocol" | "cancelled" | "timeout" | "scheduler" | "internal";
  code: string;
  message: string;
};

/** 执行面结果里的 token 用量：字段均可选，出现时必须是非负整数；旧 client 可只带 input/output。 */
export type TaskUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
};

export type TaskResult = {
  taskId: string;
  attempt: number;
  status: "succeeded" | "failed" | "cancelled" | "timeout";
  sessionId?: string;
  message: string;
  truncated: boolean;
  stopReason: string | null;
  usage: TaskUsage | null;
  error: TaskError | null;
  signals?: TaskSignal[];
  startedAt?: string;
  finishedAt?: string;
};

export type ResultAck = { taskId: string; accepted: boolean };

export type TaskSnapshot = {
  taskId: string;
  instanceId: string;
  clientId: string;
  nodeId: string;
  attempt: number;
  state: TaskState;
  outcome?: TaskOutcome;
  error?: TaskError;
  /** 人工暂停标记：pause_requested_at 非空时为 true；旧/普通任务为 false。 */
  paused: boolean;
  skillSetDigest: string;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
};

export type ClientPresenceView = {
  clientId: string;
  lastPollAt: string | null;
  free: number | null;
  running: number;
  /** 最近一次 poll 声明的能力；无声明为 []。 */
  capabilities?: string[];
};

export type SchedulerPresenceRead = {
  presence(clientIds: string[]): Promise<ClientPresenceView[]>;
};

/** 调试只读视图：一次实际下发的提示词；不含 session 与执行面内部字段。 */
export type TaskPromptView = {
  taskId: string;
  attempt: number;
  state: TaskState;
  prompt: string;
  /** 任务行当前续跑提示词；旧任务或默认继续为 null。 */
  resumePrompt: string | null;
  createdAt: string;
  dispatchedAt: string | null;
  finishedAt: string | null;
};

/**
 * 提示词历史读端口。只列出某 instance 某节点在 [from, to] 内创建的全部 task，
 * 包含被确认点续跑替换掉的旧 task；按 created_at 升序。
 */
export type SchedulerPromptRead = {
  listTaskPrompts(input: {
    runId: string;
    nodeId: string;
  }): Promise<TaskPromptView[]>;
};

export type SchedulerService = {
  enqueue(input: EnqueueInput, options?: EnqueueOptions): Promise<EnqueueResult>;
  /** 单客户端唤醒；`enqueue` 缺省路径在提交后自动调用，传入 `tx` 时由调用方调用。 */
  notifyClient(clientId: string): void;
  poll(clientId: string, report: ClientReport, options: PollOptions): Promise<DispatchDecision>;
  acceptResult(clientId: string, result: TaskResult): Promise<ResultAck>;
  /** 人工续跑：把 done(timeout) 的同一 task 重开为下一 attempt。 */
  resumeTask(clientId: string, taskId: string, resumeSessionId: string, options?: ResumeTaskOptions): Promise<TaskSnapshot>;
  requestStop(clientId: string): Promise<void>;
  cancelInstances(instanceIds: string[]): Promise<{ requested: number }>;
  /** 只取消列出的任务；不影响同实例其他任务。 */
  cancelTasks(taskIds: string[]): Promise<{ requested: number }>;
  /** 人工暂停列出的任务：queued 直接结算 done(cancelled) 并打暂停标记；dispatched 打取消+暂停标记等待结算。 */
  pauseTasks(taskIds: string[], options?: { tx?: Db }): Promise<{ requested: number }>;
  inspect(taskId: string): Promise<TaskSnapshot>;
};
