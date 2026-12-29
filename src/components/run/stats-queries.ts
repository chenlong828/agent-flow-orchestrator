import type { RunRuntime } from "./runtime.ts";
import type { RunNodeRow, RunTimingAttemptRow } from "./types.ts";
import {
  aggregateDashboardStats,
  type DashboardTaskRow,
  type DashboardUsageRow,
} from "./stats.ts";
import {
  readAssetCounts,
  readCollectedSince,
  readScheduleCounts,
  readStatsAttempts,
  readStatsNodes,
  readStatsRuns,
  readStatsTasks,
  readStatsUsages,
} from "./stats-read.ts";
import type {
  DashboardBucket,
  DashboardRange,
  DashboardStats,
  DashboardStatsQuery,
} from "./stats-types.ts";

const RANGE_MS: Record<Exclude<DashboardRange, "all">, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

function earliestCreatedAt(runs: { created_at: Date | string }[]): Date | null {
  let earliest: number | null = null;
  for (const run of runs) {
    const ms = run.created_at instanceof Date
      ? run.created_at.getTime()
      : Date.parse(run.created_at);
    if (!Number.isFinite(ms)) continue;
    if (earliest === null || ms < earliest) earliest = ms;
  }
  return earliest === null ? null : new Date(earliest);
}

/**
 * API-90 只读聚合：同一请求只取一次 `now`；固定批量查询（无 N+1、不逐条查详情）；
 * 不写任何业务表；资产与调度快照为全库当前状态，不受窗口/筛选影响。
 */
export function createStatsQueries(runtime: RunRuntime) {
  return {
    async getDashboardStats(query: DashboardStatsQuery): Promise<DashboardStats> {
      const db = runtime.deps.db;
      const now = runtime.deps.clock.now();
      const bucket: DashboardBucket = query.range === "24h" ? "hour" : "day";
      const windowFrom = query.range === "all"
        ? null
        : new Date(now.getTime() - RANGE_MS[query.range]);
      const runs = await readStatsRuns(db, {
        from: windowFrom,
        to: now,
        workflowId: query.workflowId,
        harnessId: query.harnessId,
      });
      const from = query.range === "all" ? earliestCreatedAt(runs) : windowFrom;

      let nodes: RunNodeRow[] = [];
      let tasks: DashboardTaskRow[] = [];
      let attempts: RunTimingAttemptRow[] = [];
      let usages: DashboardUsageRow[] = [];
      if (runs.length > 0) {
        const runIds = runs.map((run) => run.id);
        nodes = await readStatsNodes(db, runIds);
        const anchorTaskIds = [
          ...new Set(
            nodes
              .map((node) => node.task_id)
              .filter((taskId): taskId is string => taskId !== null),
          ),
        ];
        tasks = await readStatsTasks(db, runIds, anchorTaskIds);
        const taskIds = tasks.map((task) => task.id);
        attempts = await readStatsAttempts(db, taskIds);
        usages = await readStatsUsages(db, taskIds);
      }

      const collectedSince = await readCollectedSince(db);
      const assets = await readAssetCounts(db);
      const schedule = await readScheduleCounts(db);

      return aggregateDashboardStats({
        runs,
        nodes,
        tasks,
        attempts,
        usages,
        collectedSince,
        assets,
        schedule,
        range: query.range,
        bucket,
        from,
        to: now,
        workflowId: query.workflowId,
        harnessId: query.harnessId,
      });
    },
  };
}
