import type { Db } from "../../core/platform/index.ts";
import type { RunNodeRow, RunRow, RunTimingAttemptRow } from "./types.ts";
import { NODE_COLUMNS, RUN_COLUMNS } from "./store-types.ts";
import type {
  DashboardAssetCounts,
  DashboardScheduleCounts,
  DashboardTaskRow,
  DashboardUsageRow,
} from "./stats.ts";

export type StatsRunQuery = {
  /** null 表示不设下界（`all` 窗口）；非 null 时闭区间 `created_at >= from`。 */
  from: Date | null;
  to: Date;
  workflowId: string | null;
  harnessId: string | null;
};

/** 统计窗口内运行集合：包含 hidden 与已归档；按冻结 ref 过滤；闭区间。 */
export async function readStatsRuns(db: Db, query: StatsRunQuery): Promise<RunRow[]> {
  const where: string[] = ["created_at <= $1::timestamptz"];
  const params: unknown[] = [query.to.toISOString()];
  if (query.from !== null) {
    params.push(query.from.toISOString());
    where.push(`created_at >= $${params.length}::timestamptz`);
  }
  if (query.workflowId !== null) {
    params.push(query.workflowId);
    where.push(`workflow_ref_id = $${params.length}::uuid`);
  }
  if (query.harnessId !== null) {
    params.push(query.harnessId);
    where.push(`harness_ref_id = $${params.length}::uuid`);
  }
  return db.query<RunRow>(
    `select ${RUN_COLUMNS} from workflow_run
      where ${where.join(" and ")}
      order by created_at asc, id asc`,
    params,
  );
}

export async function readStatsNodes(db: Db, runIds: string[]): Promise<RunNodeRow[]> {
  if (runIds.length === 0) return [];
  return db.query<RunNodeRow>(
    `select ${NODE_COLUMNS} from run_node
      where run_id = any($1::uuid[])
      order by run_id, node_id, visit`,
    [runIds],
  );
}

/** 归属运行集合的 task：`task.run_id ∈ runIds ∪ run_node.task_id 锚点`。 */
export async function readStatsTasks(
  db: Db,
  runIds: string[],
  anchorTaskIds: string[],
): Promise<DashboardTaskRow[]> {
  if (runIds.length === 0 && anchorTaskIds.length === 0) return [];
  return db.query<DashboardTaskRow>(
    `select id, run_id, node_id, state, attempt, outcome,
            created_at, finished_at, answered_at, dispatched_at
       from task
      where run_id = any($1::uuid[]) or id = any($2::uuid[])
      order by created_at asc, id asc`,
    [runIds, anchorTaskIds],
  );
}

export async function readStatsAttempts(db: Db, taskIds: string[]): Promise<RunTimingAttemptRow[]> {
  if (taskIds.length === 0) return [];
  return db.query<RunTimingAttemptRow>(
    `select task_id, attempt, dispatched_at, settled_at
       from task_attempt
      where task_id = any($1::uuid[])
      order by task_id, attempt`,
    [taskIds],
  );
}

/** 归属任务的全部持久化 token 用量行（每行一条已采集样本）。 */
export async function readStatsUsages(db: Db, taskIds: string[]): Promise<DashboardUsageRow[]> {
  if (taskIds.length === 0) return [];
  return db.query<DashboardUsageRow>(
    `select task_id, attempt, input_tokens, output_tokens,
            cache_read_tokens, cache_write_tokens, total_tokens
       from task_usage
      where task_id = any($1::uuid[])
      order by task_id, attempt`,
    [taskIds],
  );
}

/** 全库最早一条有效 token 用量的任务完成时间；无有效数据为 null。 */
export async function readCollectedSince(db: Db): Promise<Date | string | null> {
  const row = await db.one<{ collected_since: Date | string | null }>(
    `select min(t.finished_at) as collected_since
       from task_usage u
       join task t on t.id = u.task_id
      where t.finished_at is not null`,
  );
  return row?.collected_since ?? null;
}

function intOf(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

type AssetRow = {
  workflows: unknown;
  experts_total: unknown;
  experts_enabled: unknown;
  skills_total: unknown;
  skills_enabled: unknown;
  harnesses_total: unknown;
  harnesses_enabled: unknown;
  health_online: unknown;
  health_offline: unknown;
  health_overloaded: unknown;
  health_unknown: unknown;
  tools_total: unknown;
  tools_available: unknown;
  triggers_total: unknown;
  triggers_enabled: unknown;
  predefined_tasks: unknown;
  workspaces: unknown;
};

/** 当前全库资产快照（不受窗口/过滤影响），单条只读聚合查询。 */
export async function readAssetCounts(db: Db): Promise<DashboardAssetCounts> {
  const row = await db.one<AssetRow>(
    `select
       (select count(*) from workflow) as workflows,
       (select count(*) from expert) as experts_total,
       (select count(*) from expert where enabled) as experts_enabled,
       (select count(*) from skill) as skills_total,
       (select count(*) from skill where enabled) as skills_enabled,
       (select count(*) from harness) as harnesses_total,
       (select count(*) from harness where enabled) as harnesses_enabled,
       (select count(*) from harness where health = 'online') as health_online,
       (select count(*) from harness where health = 'offline') as health_offline,
       (select count(*) from harness where health = 'overloaded') as health_overloaded,
       (select count(*) from harness where health = 'unknown') as health_unknown,
       (select count(*) from tool) as tools_total,
       (select count(*) from tool where status = 'available') as tools_available,
       (select count(*) from trigger_definition) as triggers_total,
       (select count(*) from trigger_definition where enabled) as triggers_enabled,
       (select count(*) from predefined_task) as predefined_tasks,
       (select count(*) from workspace) as workspaces`,
  );
  return {
    workflows: intOf(row?.workflows),
    expertsTotal: intOf(row?.experts_total),
    expertsEnabled: intOf(row?.experts_enabled),
    skillsTotal: intOf(row?.skills_total),
    skillsEnabled: intOf(row?.skills_enabled),
    harnessesTotal: intOf(row?.harnesses_total),
    harnessesEnabled: intOf(row?.harnesses_enabled),
    healthOnline: intOf(row?.health_online),
    healthOffline: intOf(row?.health_offline),
    healthOverloaded: intOf(row?.health_overloaded),
    healthUnknown: intOf(row?.health_unknown),
    toolsTotal: intOf(row?.tools_total),
    toolsAvailable: intOf(row?.tools_available),
    triggersTotal: intOf(row?.triggers_total),
    triggersEnabled: intOf(row?.triggers_enabled),
    predefinedTasks: intOf(row?.predefined_tasks),
    workspaces: intOf(row?.workspaces),
  };
}

type ScheduleRow = {
  queued_runs: unknown;
  running_runs: unknown;
  waiting_confirm_runs: unknown;
  waiting_resume_runs: unknown;
  queued_tasks: unknown;
  running_tasks: unknown;
};

/** 当前全库调度快照（不受窗口/过滤影响），单条只读聚合查询。 */
export async function readScheduleCounts(db: Db): Promise<DashboardScheduleCounts> {
  const row = await db.one<ScheduleRow>(
    `select
       (select count(*) from workflow_run where state = 'queued') as queued_runs,
       (select count(*) from workflow_run where state = 'running') as running_runs,
       (select count(*) from workflow_run where state = 'waiting_confirm') as waiting_confirm_runs,
       (select count(*) from workflow_run where state = 'waiting_resume') as waiting_resume_runs,
       (select count(*) from task where state = 'queued') as queued_tasks,
       (select count(*) from task where state = 'dispatched') as running_tasks`,
  );
  return {
    queuedRuns: intOf(row?.queued_runs),
    runningRuns: intOf(row?.running_runs),
    waitingConfirmRuns: intOf(row?.waiting_confirm_runs),
    waitingResumeRuns: intOf(row?.waiting_resume_runs),
    queuedTasks: intOf(row?.queued_tasks),
    runningTasks: intOf(row?.running_tasks),
  };
}
