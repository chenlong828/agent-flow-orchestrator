import type { TaskOutcome } from "../scheduler/index.ts";
import type { RunOutcome, RunState } from "./types.ts";

export type DashboardRange = "24h" | "7d" | "30d" | "all";
export type DashboardBucket = "hour" | "day";
export type NodeState = "queued" | "dispatched" | "waiting_confirm" | "waiting_resume" | "succeeded" | "rejected" | "failed";

/** API-90 查询参数；路由层已完成枚举与 UUID 校验。 */
export type DashboardStatsQuery = {
  range: DashboardRange;
  workflowId: string | null;
  harnessId: string | null;
};

export type DurationStats = {
  avg: number | null;
  p50: number | null;
  p90: number | null;
  samples: number;
};

export type DashboardRunOverview = {
  total: number;
  created: number;
  queued: number;
  running: number;
  waitingConfirm: number;
  waitingResume: number;
  done: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  successRate: number | null;
};

export type DashboardTimingSummary = {
  durationMs: DurationStats;
  agentRunMs: DurationStats;
  humanWaitMs: DurationStats;
  otherWaitMs: DurationStats;
};

export type DashboardExecutionTrendPoint = {
  bucketStart: string;
  runs: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  nodes: number;
  tasks: number;
};

export type DashboardExecutionWorkflowRow = {
  workflowRefId: string;
  workflowName: string;
  runs: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  successRate: number | null;
  avgDurationMs: number | null;
  tokensTotal: number;
};

export type DashboardExecutionHarnessRow = {
  harnessRefId: string;
  harnessName: string;
  runs: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  successRate: number | null;
  avgDurationMs: number | null;
  tokensTotal: number;
};

export type DashboardExecutionExpertRow = {
  expertId: string | null;
  expertName: string;
  nodeExecutions: number;
  succeeded: number;
  failed: number;
  rejected: number;
  avgNodeDurationMs: number | null;
  tokensTotal: number;
};

export type DashboardExecution = {
  runsByState: { state: RunState; count: number }[];
  runsByOutcome: { outcome: RunOutcome; count: number }[];
  nodeStates: { state: NodeState; count: number }[];
  taskOutcomes: { outcome: TaskOutcome; count: number }[];
  trend: DashboardExecutionTrendPoint[];
  byWorkflow: DashboardExecutionWorkflowRow[];
  byHarness: DashboardExecutionHarnessRow[];
  byExpert: DashboardExecutionExpertRow[];
};

export type DashboardTimingTrendPoint = {
  bucketStart: string;
  durationAvgMs: number | null;
  agentRunAvgMs: number | null;
  humanWaitAvgMs: number | null;
  otherWaitAvgMs: number | null;
  nodeDurationAvgMs: number | null;
  taskDurationAvgMs: number | null;
};

export type DashboardTimingWorkflowRow = {
  workflowRefId: string;
  workflowName: string;
  runs: number;
  durationAvgMs: number | null;
  durationP50Ms: number | null;
  durationP90Ms: number | null;
  agentRunAvgMs: number | null;
  humanWaitAvgMs: number | null;
  otherWaitAvgMs: number | null;
};

export type DashboardTimingExpertRow = {
  expertId: string | null;
  expertName: string;
  nodeExecutions: number;
  nodeDurationAvgMs: number | null;
  nodeDurationP50Ms: number | null;
  nodeDurationP90Ms: number | null;
};

export type DashboardTiming = {
  nodeDurationMs: DurationStats;
  taskDurationMs: DurationStats;
  trend: DashboardTimingTrendPoint[];
  byWorkflow: DashboardTimingWorkflowRow[];
  byExpert: DashboardTimingExpertRow[];
};

export type DashboardTokenCoverage = {
  tasksWithUsage: number;
  tasksSettled: number;
  ratio: number | null;
};

export type DashboardTokenTrendPoint = {
  bucketStart: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
};

export type DashboardTokenWorkflowRow = {
  workflowRefId: string;
  workflowName: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  tasksWithUsage: number;
  tasksSettled: number;
};

export type DashboardTokenHarnessRow = {
  harnessRefId: string;
  harnessName: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  tasksWithUsage: number;
  tasksSettled: number;
};

export type DashboardTokenExpertRow = {
  expertId: string | null;
  expertName: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  tasksWithUsage: number;
  tasksSettled: number;
};

export type DashboardTokens = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  coverage: DashboardTokenCoverage;
  collectedSince: string | null;
  trend: DashboardTokenTrendPoint[];
  byWorkflow: DashboardTokenWorkflowRow[];
  byHarness: DashboardTokenHarnessRow[];
  byExpert: DashboardTokenExpertRow[];
};

export type DashboardAssets = {
  workflows: number;
  experts: { total: number; enabled: number };
  skills: { total: number; enabled: number };
  harnesses: {
    total: number;
    enabled: number;
    health: { online: number; offline: number; overloaded: number; unknown: number };
  };
  tools: { total: number; available: number };
  triggers: { total: number; enabled: number };
  predefinedTasks: number;
  workspaces: number;
};

export type DashboardSchedule = {
  activeRuns: { queued: number; running: number; waitingConfirm: number; waitingResume: number };
  pendingConfirmRuns: number;
  queuedTasks: number;
  runningTasks: number;
};

export type DashboardStats = {
  generatedAt: string;
  window: {
    range: DashboardRange;
    from: string | null;
    to: string;
    bucket: DashboardBucket;
  };
  filters: { workflowId: string | null; harnessId: string | null };
  overview: {
    runs: DashboardRunOverview;
    timing: DashboardTimingSummary;
  };
  execution: DashboardExecution;
  timing: DashboardTiming;
  tokens: DashboardTokens;
  assets: DashboardAssets;
  schedule: DashboardSchedule;
};
