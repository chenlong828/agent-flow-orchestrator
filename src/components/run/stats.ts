import { toIso, toIsoOrNull } from "../../core/kernel/index.ts";
import type { TaskOutcome } from "../scheduler/index.ts";
import { computeRunTiming } from "./run-timing.ts";
import type {
  RunNodeRow,
  RunOutcome,
  RunRow,
  RunState,
  RunTiming,
  RunTimingAttemptRow,
  RunTimingTaskRow,
} from "./types.ts";
import type {
  DashboardAssets,
  DashboardBucket,
  DashboardExecution,
  DashboardExecutionExpertRow,
  DashboardExecutionHarnessRow,
  DashboardExecutionTrendPoint,
  DashboardExecutionWorkflowRow,
  DashboardRange,
  DashboardRunOverview,
  DashboardSchedule,
  DashboardStats,
  DashboardTiming,
  DashboardTimingExpertRow,
  DashboardTimingSummary,
  DashboardTimingTrendPoint,
  DashboardTimingWorkflowRow,
  DashboardTokenExpertRow,
  DashboardTokenHarnessRow,
  DashboardTokenTrendPoint,
  DashboardTokenWorkflowRow,
  DashboardTokens,
  DurationStats,
  NodeState,
} from "./stats-types.ts";

export const RUN_STATES: readonly RunState[] = [
  "created",
  "queued",
  "running",
  "waiting_confirm",
  "waiting_resume",
  "done",
];
export const RUN_OUTCOMES: readonly RunOutcome[] = ["succeeded", "failed", "cancelled"];
export const NODE_STATES: readonly NodeState[] = [
  "queued",
  "dispatched",
  "waiting_confirm",
  "waiting_resume",
  "succeeded",
  "rejected",
  "failed",
];
export const TASK_OUTCOMES: readonly TaskOutcome[] = ["succeeded", "failed", "cancelled", "timeout"];
const TOP_LIMIT = 10;

/** 归属运行的 task 行（耗时派生字段 + 任务结果与执行耗时）。 */
export type DashboardTaskRow = RunTimingTaskRow & {
  outcome: TaskOutcome | null;
  dispatched_at: Date | string | null;
};

type DbInt = number | string | bigint;

/** task_usage 持久化行；T3 保证每行至少一个有效 token 字段且 total_tokens 已补齐。 */
export type DashboardUsageRow = {
  task_id: string;
  attempt: number;
  input_tokens: DbInt;
  output_tokens: DbInt;
  cache_read_tokens: DbInt;
  cache_write_tokens: DbInt;
  total_tokens: DbInt;
};

export type DashboardAssetCounts = {
  workflows: number;
  expertsTotal: number;
  expertsEnabled: number;
  skillsTotal: number;
  skillsEnabled: number;
  harnessesTotal: number;
  harnessesEnabled: number;
  healthOnline: number;
  healthOffline: number;
  healthOverloaded: number;
  healthUnknown: number;
  toolsTotal: number;
  toolsAvailable: number;
  triggersTotal: number;
  triggersEnabled: number;
  predefinedTasks: number;
  workspaces: number;
};

export type DashboardScheduleCounts = {
  queuedRuns: number;
  runningRuns: number;
  waitingConfirmRuns: number;
  waitingResumeRuns: number;
  queuedTasks: number;
  runningTasks: number;
};

export type DashboardAggregateInput = {
  runs: RunRow[];
  nodes: RunNodeRow[];
  tasks: DashboardTaskRow[];
  attempts: RunTimingAttemptRow[];
  usages: DashboardUsageRow[];
  collectedSince: Date | string | null;
  assets: DashboardAssetCounts;
  schedule: DashboardScheduleCounts;
  range: DashboardRange;
  bucket: DashboardBucket;
  /** 已计算好的窗口下界（`all` 为选中运行最早 created_at，无运行为 null）。 */
  from: Date | null;
  to: Date;
  workflowId: string | null;
  harnessId: string | null;
};

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function ratioOf(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return round4(numerator / denominator);
}

function toInt(value: DbInt): number {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function timeOf(value: Date | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function durationBetween(
  start: Date | string | null | undefined,
  end: Date | string | null | undefined,
): number | null {
  const startMs = timeOf(start);
  const endMs = timeOf(end);
  if (startMs === null || endMs === null) return null;
  return Math.round(Math.max(0, endMs - startMs));
}

function averageOf(samples: number[]): number | null {
  if (samples.length === 0) return null;
  let sum = 0;
  for (const sample of samples) sum += sample;
  return Math.round(sum / samples.length);
}

/** DurationStats：非 null 样本均值（四舍五入整数毫秒）与 nearest-rank p50/p90。 */
export function durationStatsOf(samples: number[]): DurationStats {
  if (samples.length === 0) return { avg: null, p50: null, p90: null, samples: 0 };
  const sorted = [...samples].sort((left, right) => left - right);
  const nearestRank = (percentile: number): number => {
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(percentile * sorted.length) - 1));
    return sorted[index]!;
  };
  return {
    avg: averageOf(samples),
    p50: nearestRank(0.5),
    p90: nearestRank(0.9),
    samples: samples.length,
  };
}

function pushInto<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const bucket = map.get(key);
  if (bucket === undefined) map.set(key, [value]);
  else bucket.push(value);
}

type WorkflowGroup = {
  refId: string;
  name: string;
  runs: RunRow[];
  succeeded: number;
  failed: number;
  cancelled: number;
  done: number;
  runDurations: number[];
  agentSamples: number[];
  humanWaitSamples: number[];
  otherWaitSamples: number[];
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  tasksSettled: number;
  tasksWithUsage: number;
};

type HarnessGroup = {
  refId: string;
  name: string;
  runs: RunRow[];
  succeeded: number;
  failed: number;
  cancelled: number;
  done: number;
  runDurations: number[];
  agentSamples: number[];
  humanWaitSamples: number[];
  otherWaitSamples: number[];
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  tasksSettled: number;
  tasksWithUsage: number;
};

type ExpertGroup = {
  expertName: string;
  expertIds: Set<string>;
  nodeExecutions: number;
  succeeded: number;
  failed: number;
  rejected: number;
  nodeDurations: number[];
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
  tasksSettled: number;
  tasksWithUsage: number;
};

type TaskUsageAggregate = {
  hasUsage: boolean;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
};

function emptyUsageAggregate(): TaskUsageAggregate {
  return {
    hasUsage: false,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  };
}

function addUsage(target: TaskUsageAggregate, source: TaskUsageAggregate): void {
  target.inputTokens += source.inputTokens;
  target.outputTokens += source.outputTokens;
  target.cacheReadTokens += source.cacheReadTokens;
  target.cacheWriteTokens += source.cacheWriteTokens;
  target.totalTokens += source.totalTokens;
}

function newWorkflowGroup(run: RunRow): WorkflowGroup {
  return {
    refId: run.workflow_ref_id,
    name: run.workflow_name,
    runs: [],
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    done: 0,
    runDurations: [],
    agentSamples: [],
    humanWaitSamples: [],
    otherWaitSamples: [],
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 0,
    tasksSettled: 0,
    tasksWithUsage: 0,
  };
}

function newHarnessGroup(run: RunRow): HarnessGroup {
  return {
    refId: run.harness_ref_id,
    name: run.harness_name,
    runs: [],
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    done: 0,
    runDurations: [],
    agentSamples: [],
    humanWaitSamples: [],
    otherWaitSamples: [],
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 0,
    tasksSettled: 0,
    tasksWithUsage: 0,
  };
}

function newExpertGroup(expertName: string): ExpertGroup {
  return {
    expertName,
    expertIds: new Set(),
    nodeExecutions: 0,
    succeeded: 0,
    failed: 0,
    rejected: 0,
    nodeDurations: [],
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    totalTokens: 0,
    tasksSettled: 0,
    tasksWithUsage: 0,
  };
}

function compareText(left: string, right: string): number {
  return left.localeCompare(right);
}

function compareWorkflowGroups(left: WorkflowGroup, right: WorkflowGroup): number {
  return right.runs.length - left.runs.length
    || compareText(left.name, right.name)
    || compareText(left.refId, right.refId);
}

function compareHarnessGroups(left: HarnessGroup, right: HarnessGroup): number {
  return right.runs.length - left.runs.length
    || compareText(left.name, right.name)
    || compareText(left.refId, right.refId);
}

function expertIdOf(group: ExpertGroup): string | null {
  const ids = [...group.expertIds].sort(compareText);
  return ids[0] ?? null;
}

function compareExpertGroups(left: ExpertGroup, right: ExpertGroup): number {
  return right.nodeExecutions - left.nodeExecutions
    || compareText(left.expertName, right.expertName)
    || compareText(expertIdOf(left) ?? "", expertIdOf(right) ?? "");
}

function expertKeyOf(node: Pick<RunNodeRow, "expert_id" | "expert_name">): string | null {
  if (node.expert_name !== null) return `name:${node.expert_name}`;
  if (node.expert_id !== null) return `id:${node.expert_id}`;
  return null;
}

function addOutcomeToRunCounts(
  outcome: RunOutcome | null,
  target: { succeeded: number; failed: number; cancelled: number },
): void {
  if (outcome === "succeeded") target.succeeded += 1;
  else if (outcome === "failed") target.failed += 1;
  else if (outcome === "cancelled") target.cancelled += 1;
}

/**
 * Dashboard 只读纯聚合：输入已按窗口/筛选取好的运行、节点、任务、attempt、token 用量与全库快照，
 * 输出契约 §4.2 全部区块。同一 `to` 作为统一 now 传给所有 `computeRunTiming`。
 */
export function aggregateDashboardStats(input: DashboardAggregateInput): DashboardStats {
  const { runs, nodes, tasks, attempts, usages, to } = input;
  const runById = new Map(runs.map((run) => [run.id, run]));

  const nodesByRun = new Map<string, RunNodeRow[]>();
  for (const node of nodes) pushInto(nodesByRun, node.run_id, node);

  const anchorRunsByTask = new Map<string, Set<string>>();
  for (const node of nodes) {
    if (node.task_id === null) continue;
    const set = anchorRunsByTask.get(node.task_id) ?? new Set<string>();
    set.add(node.run_id);
    anchorRunsByTask.set(node.task_id, set);
  }

  const tasksByRun = new Map<string, DashboardTaskRow[]>();
  const ownedTasks = new Map<string, { task: DashboardTaskRow; ownerRunId: string }>();
  for (const task of tasks) {
    const memberships = new Set<string>();
    if (task.run_id !== null && runById.has(task.run_id)) memberships.add(task.run_id);
    for (const runId of anchorRunsByTask.get(task.id) ?? []) {
      if (runById.has(runId)) memberships.add(runId);
    }
    if (memberships.size === 0) continue;
    for (const runId of memberships) pushInto(tasksByRun, runId, task);
    const ownerRunId = task.run_id !== null && runById.has(task.run_id)
      ? task.run_id
      : [...memberships].sort(compareText)[0]!;
    ownedTasks.set(task.id, { task, ownerRunId });
  }

  const attemptsByTask = new Map<string, RunTimingAttemptRow[]>();
  for (const attempt of attempts) pushInto(attemptsByTask, attempt.task_id, attempt);

  const runTimings = new Map<string, RunTiming>();
  for (const run of runs) {
    const runNodes = nodesByRun.get(run.id) ?? [];
    const runTasks = tasksByRun.get(run.id) ?? [];
    const runAttempts: RunTimingAttemptRow[] = [];
    const seenTasks = new Set<string>();
    for (const task of runTasks) {
      if (seenTasks.has(task.id)) continue;
      seenTasks.add(task.id);
      const list = attemptsByTask.get(task.id);
      if (list !== undefined) runAttempts.push(...list);
    }
    runTimings.set(
      run.id,
      computeRunTiming({ run, nodes: runNodes, tasks: runTasks, attempts: runAttempts, now: to }),
    );
  }

  // task_usage：每行即已采集样本；按 task 归属汇总（多 attempt 累加）；缺 total 时由分量补齐。
  const usageByTask = new Map<string, TaskUsageAggregate>();
  for (const row of usages) {
    if (!ownedTasks.has(row.task_id)) continue;
    let aggregate = usageByTask.get(row.task_id);
    if (aggregate === undefined) {
      aggregate = emptyUsageAggregate();
      aggregate.hasUsage = true;
      usageByTask.set(row.task_id, aggregate);
    }
    const inputTokens = toInt(row.input_tokens);
    const outputTokens = toInt(row.output_tokens);
    const cacheReadTokens = toInt(row.cache_read_tokens);
    const cacheWriteTokens = toInt(row.cache_write_tokens);
    const componentTotal = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
    const storedTotal = toInt(row.total_tokens);
    aggregate.inputTokens += inputTokens;
    aggregate.outputTokens += outputTokens;
    aggregate.cacheReadTokens += cacheReadTokens;
    aggregate.cacheWriteTokens += cacheWriteTokens;
    aggregate.totalTokens += storedTotal > 0 ? storedTotal : componentTotal;
  }

  const bucketMs = input.bucket === "hour" ? 3_600_000 : 86_400_000;
  const bucketStartOf = (ms: number): number => Math.floor(ms / bucketMs) * bucketMs;
  const bucketStarts: number[] = [];
  if (input.from !== null) {
    const firstMs = bucketStartOf(input.from.getTime());
    const lastMs = bucketStartOf(to.getTime());
    for (let ms = firstMs; ms <= lastMs; ms += bucketMs) bucketStarts.push(ms);
  }
  const bucketIndex = new Map<number, number>();
  bucketStarts.forEach((ms, index) => bucketIndex.set(ms, index));

  const execTrend: DashboardExecutionTrendPoint[] = bucketStarts.map((ms) => ({
    bucketStart: new Date(ms).toISOString(),
    runs: 0,
    succeeded: 0,
    failed: 0,
    cancelled: 0,
    nodes: 0,
    tasks: 0,
  }));
  const timingTrendAcc = bucketStarts.map(() => ({
    durationSum: 0,
    durationCount: 0,
    agentSum: 0,
    agentCount: 0,
    humanSum: 0,
    humanCount: 0,
    otherSum: 0,
    otherCount: 0,
    nodeSum: 0,
    nodeCount: 0,
    taskSum: 0,
    taskCount: 0,
  }));
  const tokenTrend: DashboardTokenTrendPoint[] = bucketStarts.map((ms) => ({
    bucketStart: new Date(ms).toISOString(),
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  }));
  const bucketOfDate = (value: Date | string | null | undefined): number | null => {
    const ms = timeOf(value);
    if (ms === null) return null;
    const index = bucketIndex.get(bucketStartOf(ms));
    return index === undefined ? null : index;
  };

  const runStateCounts = new Map<RunState, number>();
  const runOutcomeCounts = new Map<RunOutcome, number>();
  const nodeStateCounts = new Map<NodeState, number>();
  const taskOutcomeCounts = new Map<TaskOutcome, number>();
  const workflowGroups = new Map<string, WorkflowGroup>();
  const harnessGroups = new Map<string, HarnessGroup>();
  const expertGroups = new Map<string, ExpertGroup>();

  const overviewDurationSamples: number[] = [];
  const overviewAgentSamples: number[] = [];
  const overviewHumanSamples: number[] = [];
  const overviewOtherSamples: number[] = [];

  for (const run of runs) {
    runStateCounts.set(run.state, (runStateCounts.get(run.state) ?? 0) + 1);
    if (run.outcome !== null) {
      runOutcomeCounts.set(run.outcome, (runOutcomeCounts.get(run.outcome) ?? 0) + 1);
    }
    const timing = runTimings.get(run.id)!;
    overviewDurationSamples.push(timing.durationMs);
    if (timing.agentRunMs !== null) overviewAgentSamples.push(timing.agentRunMs);
    if (timing.humanWaitMs !== null) overviewHumanSamples.push(timing.humanWaitMs);
    if (timing.otherWaitMs !== null) overviewOtherSamples.push(timing.otherWaitMs);

    const runBucket = bucketOfDate(run.created_at);
    if (runBucket !== null) {
      const point = execTrend[runBucket]!;
      point.runs += 1;
      addOutcomeToRunCounts(run.outcome, point);
      const acc = timingTrendAcc[runBucket]!;
      acc.durationSum += timing.durationMs;
      acc.durationCount += 1;
      if (timing.agentRunMs !== null) {
        acc.agentSum += timing.agentRunMs;
        acc.agentCount += 1;
      }
      if (timing.humanWaitMs !== null) {
        acc.humanSum += timing.humanWaitMs;
        acc.humanCount += 1;
      }
      if (timing.otherWaitMs !== null) {
        acc.otherSum += timing.otherWaitMs;
        acc.otherCount += 1;
      }
    }

    const workflowKey = `${run.workflow_ref_id}\u0000${run.workflow_name}`;
    let workflowGroup = workflowGroups.get(workflowKey);
    if (workflowGroup === undefined) {
      workflowGroup = newWorkflowGroup(run);
      workflowGroups.set(workflowKey, workflowGroup);
    }
    workflowGroup.runs.push(run);
    addOutcomeToRunCounts(run.outcome, workflowGroup);
    if (run.state === "done") workflowGroup.done += 1;
    workflowGroup.runDurations.push(timing.durationMs);
    if (timing.agentRunMs !== null) workflowGroup.agentSamples.push(timing.agentRunMs);
    if (timing.humanWaitMs !== null) workflowGroup.humanWaitSamples.push(timing.humanWaitMs);
    if (timing.otherWaitMs !== null) workflowGroup.otherWaitSamples.push(timing.otherWaitMs);

    const harnessKey = `${run.harness_ref_id}\u0000${run.harness_name}`;
    let harnessGroup = harnessGroups.get(harnessKey);
    if (harnessGroup === undefined) {
      harnessGroup = newHarnessGroup(run);
      harnessGroups.set(harnessKey, harnessGroup);
    }
    harnessGroup.runs.push(run);
    addOutcomeToRunCounts(run.outcome, harnessGroup);
    if (run.state === "done") harnessGroup.done += 1;
    harnessGroup.runDurations.push(timing.durationMs);
    if (timing.agentRunMs !== null) harnessGroup.agentSamples.push(timing.agentRunMs);
    if (timing.humanWaitMs !== null) harnessGroup.humanWaitSamples.push(timing.humanWaitMs);
    if (timing.otherWaitMs !== null) harnessGroup.otherWaitSamples.push(timing.otherWaitMs);
  }

  const nodeDurationSamples: number[] = [];
  for (const node of nodes) {
    nodeStateCounts.set(node.state, (nodeStateCounts.get(node.state) ?? 0) + 1);
    const run = runById.get(node.run_id);
    const nodeBucket = run === undefined ? null : bucketOfDate(run.created_at);
    if (nodeBucket !== null) execTrend[nodeBucket]!.nodes += 1;
    const duration = durationBetween(node.dispatched_at, node.finished_at);
    if (duration !== null) {
      nodeDurationSamples.push(duration);
      if (nodeBucket !== null) {
        const acc = timingTrendAcc[nodeBucket]!;
        acc.nodeSum += duration;
        acc.nodeCount += 1;
      }
    }
    const key = expertKeyOf(node);
    if (key === null) continue;
    let group = expertGroups.get(key);
    if (group === undefined) {
      group = newExpertGroup(node.expert_name ?? "");
      expertGroups.set(key, group);
    }
    if (node.expert_name !== null && group.expertName === "") group.expertName = node.expert_name;
    if (node.expert_id !== null) group.expertIds.add(node.expert_id);
    group.nodeExecutions += 1;
    if (node.state === "succeeded") group.succeeded += 1;
    else if (node.state === "failed") group.failed += 1;
    else if (node.state === "rejected") group.rejected += 1;
    if (duration !== null) group.nodeDurations.push(duration);
  }

  const taskDurationSamples: number[] = [];
  const tokenTotals = emptyUsageAggregate();
  let tasksSettled = 0;
  let tasksWithUsage = 0;

  for (const { task, ownerRunId } of ownedTasks.values()) {
    const ownerRun = runById.get(ownerRunId);
    if (ownerRun === undefined) continue;
    if (task.outcome !== null) {
      taskOutcomeCounts.set(task.outcome, (taskOutcomeCounts.get(task.outcome) ?? 0) + 1);
    }
    const taskBucket = bucketOfDate(ownerRun.created_at);
    if (taskBucket !== null) execTrend[taskBucket]!.tasks += 1;

    const settled = task.state === "done" && task.outcome !== null;
    const usage = usageByTask.get(task.id);
    const hasUsage = usage !== undefined && usage.hasUsage;
    if (settled) {
      tasksSettled += 1;
      if (hasUsage) tasksWithUsage += 1;
    }

    const duration = durationBetween(task.dispatched_at, task.finished_at);
    if (duration !== null) {
      taskDurationSamples.push(duration);
      if (taskBucket !== null) {
        const acc = timingTrendAcc[taskBucket]!;
        acc.taskSum += duration;
        acc.taskCount += 1;
      }
    }

    const workflowKey = `${ownerRun.workflow_ref_id}\u0000${ownerRun.workflow_name}`;
    const workflowGroup = workflowGroups.get(workflowKey);
    const harnessKey = `${ownerRun.harness_ref_id}\u0000${ownerRun.harness_name}`;
    const harnessGroup = harnessGroups.get(harnessKey);
    if (settled) {
      if (workflowGroup !== undefined) workflowGroup.tasksSettled += 1;
      if (harnessGroup !== undefined) harnessGroup.tasksSettled += 1;
    }
    if (hasUsage && usage !== undefined) {
      addUsage(tokenTotals, usage);
      if (taskBucket !== null) {
        const point = tokenTrend[taskBucket]!;
        point.inputTokens += usage.inputTokens;
        point.outputTokens += usage.outputTokens;
        point.cacheReadTokens += usage.cacheReadTokens;
        point.cacheWriteTokens += usage.cacheWriteTokens;
        point.totalTokens += usage.totalTokens;
      }
      if (workflowGroup !== undefined) {
        workflowGroup.inputTokens += usage.inputTokens;
        workflowGroup.outputTokens += usage.outputTokens;
        workflowGroup.cacheReadTokens += usage.cacheReadTokens;
        workflowGroup.totalTokens += usage.totalTokens;
      }
      if (harnessGroup !== undefined) {
        harnessGroup.inputTokens += usage.inputTokens;
        harnessGroup.outputTokens += usage.outputTokens;
        harnessGroup.cacheReadTokens += usage.cacheReadTokens;
        harnessGroup.totalTokens += usage.totalTokens;
      }
      if (settled) {
        if (workflowGroup !== undefined) workflowGroup.tasksWithUsage += 1;
        if (harnessGroup !== undefined) harnessGroup.tasksWithUsage += 1;
      }
    }

    // 专家 token/覆盖：按任务所属节点归属（优先当前 task 锚点行，否则该节点最新 visit）。
    const ownerNodes = nodesByRun.get(ownerRunId) ?? [];
    const candidates = ownerNodes.filter((node) => node.node_id === task.node_id);
    const anchorRow = candidates.find((node) => node.task_id === task.id);
    const sourceNode = anchorRow
      ?? [...candidates].sort((left, right) => right.visit - left.visit)[0];
    const expertKey = sourceNode === undefined
      ? null
      : sourceNode.expert_id === null && sourceNode.expert_name === null
        ? null
        : sourceNode.expert_name !== null
          ? `name:${sourceNode.expert_name}`
          : `id:${sourceNode.expert_id}`;
    const expertGroup = expertKey === null ? undefined : expertGroups.get(expertKey);
    if (expertGroup !== undefined) {
      if (settled) expertGroup.tasksSettled += 1;
      if (hasUsage && usage !== undefined) {
        expertGroup.inputTokens += usage.inputTokens;
        expertGroup.outputTokens += usage.outputTokens;
        expertGroup.cacheReadTokens += usage.cacheReadTokens;
        expertGroup.totalTokens += usage.totalTokens;
        if (settled) expertGroup.tasksWithUsage += 1;
      }
    }
  }

  const doneRuns = runStateCounts.get("done") ?? 0;
  const succeededRuns = runOutcomeCounts.get("succeeded") ?? 0;
  const overviewRuns: DashboardRunOverview = {
    total: runs.length,
    created: runStateCounts.get("created") ?? 0,
    queued: runStateCounts.get("queued") ?? 0,
    running: runStateCounts.get("running") ?? 0,
    waitingConfirm: runStateCounts.get("waiting_confirm") ?? 0,
    waitingResume: runStateCounts.get("waiting_resume") ?? 0,
    done: doneRuns,
    succeeded: succeededRuns,
    failed: runOutcomeCounts.get("failed") ?? 0,
    cancelled: runOutcomeCounts.get("cancelled") ?? 0,
    successRate: ratioOf(succeededRuns, doneRuns),
  };

  const overviewTiming: DashboardTimingSummary = {
    durationMs: durationStatsOf(overviewDurationSamples),
    agentRunMs: durationStatsOf(overviewAgentSamples),
    humanWaitMs: durationStatsOf(overviewHumanSamples),
    otherWaitMs: durationStatsOf(overviewOtherSamples),
  };

  const workflowSorted = [...workflowGroups.values()].sort(compareWorkflowGroups);
  const harnessSorted = [...harnessGroups.values()].sort(compareHarnessGroups);
  const expertSorted = [...expertGroups.values()].sort(compareExpertGroups);
  const workflowTop = workflowSorted.slice(0, TOP_LIMIT);
  const harnessTop = harnessSorted.slice(0, TOP_LIMIT);
  const expertTop = expertSorted.slice(0, TOP_LIMIT);

  const executionByWorkflow: DashboardExecutionWorkflowRow[] = workflowTop.map((group) => ({
    workflowRefId: group.refId,
    workflowName: group.name,
    runs: group.runs.length,
    succeeded: group.succeeded,
    failed: group.failed,
    cancelled: group.cancelled,
    successRate: ratioOf(group.succeeded, group.done),
    avgDurationMs: averageOf(group.runDurations),
    tokensTotal: group.totalTokens,
  }));
  const executionByHarness: DashboardExecutionHarnessRow[] = harnessTop.map((group) => ({
    harnessRefId: group.refId,
    harnessName: group.name,
    runs: group.runs.length,
    succeeded: group.succeeded,
    failed: group.failed,
    cancelled: group.cancelled,
    successRate: ratioOf(group.succeeded, group.done),
    avgDurationMs: averageOf(group.runDurations),
    tokensTotal: group.totalTokens,
  }));
  const executionByExpert: DashboardExecutionExpertRow[] = expertTop.map((group) => ({
    expertId: expertIdOf(group),
    expertName: group.expertName,
    nodeExecutions: group.nodeExecutions,
    succeeded: group.succeeded,
    failed: group.failed,
    rejected: group.rejected,
    avgNodeDurationMs: averageOf(group.nodeDurations),
    tokensTotal: group.totalTokens,
  }));

  const execution: DashboardExecution = {
    runsByState: RUN_STATES.map((state) => ({
      state,
      count: runStateCounts.get(state) ?? 0,
    })),
    runsByOutcome: RUN_OUTCOMES.map((outcome) => ({
      outcome,
      count: runOutcomeCounts.get(outcome) ?? 0,
    })),
    nodeStates: NODE_STATES.map((state) => ({
      state,
      count: nodeStateCounts.get(state) ?? 0,
    })),
    taskOutcomes: TASK_OUTCOMES.map((outcome) => ({
      outcome,
      count: taskOutcomeCounts.get(outcome) ?? 0,
    })),
    trend: execTrend,
    byWorkflow: executionByWorkflow,
    byHarness: executionByHarness,
    byExpert: executionByExpert,
  };

  const timingTrend: DashboardTimingTrendPoint[] = timingTrendAcc.map((acc, index) => ({
    bucketStart: new Date(bucketStarts[index]!).toISOString(),
    durationAvgMs: acc.durationCount === 0 ? null : Math.round(acc.durationSum / acc.durationCount),
    agentRunAvgMs: acc.agentCount === 0 ? null : Math.round(acc.agentSum / acc.agentCount),
    humanWaitAvgMs: acc.humanCount === 0 ? null : Math.round(acc.humanSum / acc.humanCount),
    otherWaitAvgMs: acc.otherCount === 0 ? null : Math.round(acc.otherSum / acc.otherCount),
    nodeDurationAvgMs: acc.nodeCount === 0 ? null : Math.round(acc.nodeSum / acc.nodeCount),
    taskDurationAvgMs: acc.taskCount === 0 ? null : Math.round(acc.taskSum / acc.taskCount),
  }));

  const timingByWorkflow: DashboardTimingWorkflowRow[] = workflowTop.map((group) => {
    const stats = durationStatsOf(group.runDurations);
    return {
      workflowRefId: group.refId,
      workflowName: group.name,
      runs: group.runs.length,
      durationAvgMs: stats.avg,
      durationP50Ms: stats.p50,
      durationP90Ms: stats.p90,
      agentRunAvgMs: averageOf(group.agentSamples),
      humanWaitAvgMs: averageOf(group.humanWaitSamples),
      otherWaitAvgMs: averageOf(group.otherWaitSamples),
    };
  });
  const timingByExpert: DashboardTimingExpertRow[] = expertTop.map((group) => {
    const stats = durationStatsOf(group.nodeDurations);
    return {
      expertId: expertIdOf(group),
      expertName: group.expertName,
      nodeExecutions: group.nodeExecutions,
      nodeDurationAvgMs: stats.avg,
      nodeDurationP50Ms: stats.p50,
      nodeDurationP90Ms: stats.p90,
    };
  });

  const timing: DashboardTiming = {
    nodeDurationMs: durationStatsOf(nodeDurationSamples),
    taskDurationMs: durationStatsOf(taskDurationSamples),
    trend: timingTrend,
    byWorkflow: timingByWorkflow,
    byExpert: timingByExpert,
  };

  const tokensByWorkflow: DashboardTokenWorkflowRow[] = workflowTop.map((group) => ({
    workflowRefId: group.refId,
    workflowName: group.name,
    inputTokens: group.inputTokens,
    outputTokens: group.outputTokens,
    cacheReadTokens: group.cacheReadTokens,
    totalTokens: group.totalTokens,
    tasksWithUsage: group.tasksWithUsage,
    tasksSettled: group.tasksSettled,
  }));
  const tokensByHarness: DashboardTokenHarnessRow[] = harnessTop.map((group) => ({
    harnessRefId: group.refId,
    harnessName: group.name,
    inputTokens: group.inputTokens,
    outputTokens: group.outputTokens,
    cacheReadTokens: group.cacheReadTokens,
    totalTokens: group.totalTokens,
    tasksWithUsage: group.tasksWithUsage,
    tasksSettled: group.tasksSettled,
  }));
  const tokensByExpert: DashboardTokenExpertRow[] = expertTop.map((group) => ({
    expertId: expertIdOf(group),
    expertName: group.expertName,
    inputTokens: group.inputTokens,
    outputTokens: group.outputTokens,
    cacheReadTokens: group.cacheReadTokens,
    totalTokens: group.totalTokens,
    tasksWithUsage: group.tasksWithUsage,
    tasksSettled: group.tasksSettled,
  }));

  const tokens: DashboardTokens = {
    inputTokens: tokenTotals.inputTokens,
    outputTokens: tokenTotals.outputTokens,
    cacheReadTokens: tokenTotals.cacheReadTokens,
    cacheWriteTokens: tokenTotals.cacheWriteTokens,
    totalTokens: tokenTotals.totalTokens,
    coverage: {
      tasksWithUsage,
      tasksSettled,
      ratio: ratioOf(tasksWithUsage, tasksSettled),
    },
    collectedSince: toIsoOrNull(input.collectedSince),
    trend: tokenTrend,
    byWorkflow: tokensByWorkflow,
    byHarness: tokensByHarness,
    byExpert: tokensByExpert,
  };

  const assets: DashboardAssets = {
    workflows: input.assets.workflows,
    experts: { total: input.assets.expertsTotal, enabled: input.assets.expertsEnabled },
    skills: { total: input.assets.skillsTotal, enabled: input.assets.skillsEnabled },
    harnesses: {
      total: input.assets.harnessesTotal,
      enabled: input.assets.harnessesEnabled,
      health: {
        online: input.assets.healthOnline,
        offline: input.assets.healthOffline,
        overloaded: input.assets.healthOverloaded,
        unknown: input.assets.healthUnknown,
      },
    },
    tools: { total: input.assets.toolsTotal, available: input.assets.toolsAvailable },
    triggers: { total: input.assets.triggersTotal, enabled: input.assets.triggersEnabled },
    predefinedTasks: input.assets.predefinedTasks,
    workspaces: input.assets.workspaces,
  };

  const schedule: DashboardSchedule = {
    activeRuns: {
      queued: input.schedule.queuedRuns,
      running: input.schedule.runningRuns,
      waitingConfirm: input.schedule.waitingConfirmRuns,
      waitingResume: input.schedule.waitingResumeRuns,
    },
    pendingConfirmRuns: input.schedule.waitingConfirmRuns,
    queuedTasks: input.schedule.queuedTasks,
    runningTasks: input.schedule.runningTasks,
  };

  return {
    generatedAt: toIso(to),
    window: {
      range: input.range,
      from: input.from === null ? null : toIso(input.from),
      to: toIso(to),
      bucket: input.bucket,
    },
    filters: {
      workflowId: input.workflowId,
      harnessId: input.harnessId,
    },
    overview: { runs: overviewRuns, timing: overviewTiming },
    execution,
    timing,
    tokens,
    assets,
    schedule,
  };
}
