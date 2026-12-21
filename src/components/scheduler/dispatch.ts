import { MAX_TASKS_PER_POLL } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import { envelope } from "./mappers.ts";
import type { SchedulerStore, TaskRow } from "./store.ts";
import type { ClientReport, DispatchDecision } from "./types.ts";

const NO_TASKS: DispatchDecision = {
  tasks: [],
  stop: false,
  cancelInstances: [],
  nextPollAfterMs: 0,
};

export type DispatchInput = {
  clientId: string;
  report: ClientReport;
  now: Date;
  store: SchedulerStore;
  db: Db;
  maxTasksPerPoll?: number;
  stopRequested: boolean;
  nodeDispatchable: boolean;
  cancelInstances: string[];
};

type InstanceOccupancy = {
  digests: Set<string>;
  hasRun: boolean;
  hasAny: boolean;
};

function occupy(target: Map<string, InstanceOccupancy>, row: TaskRow): InstanceOccupancy {
  let entry = target.get(row.instance_id);
  if (entry === undefined) {
    entry = { digests: new Set(), hasRun: false, hasAny: false };
    target.set(row.instance_id, entry);
  }
  entry.digests.add(row.skill_set_digest);
  entry.hasAny = true;
  if (row.run_id !== null) entry.hasRun = true;
  return entry;
}

function eligible(row: TaskRow, state: InstanceOccupancy | undefined): boolean {
  if (row.run_id !== null) return state?.hasAny !== true;
  if (state?.hasRun === true) return false;
  if (state === undefined || state.digests.size === 0) return true;
  return state.digests.size === 1 && state.digests.has(row.skill_set_digest);
}

function pickFresh(
  queued: TaskRow[],
  capacity: number,
  occupancy: Map<string, InstanceOccupancy>,
): TaskRow[] {
  const fresh: TaskRow[] = [];
  for (const row of queued) {
    if (fresh.length >= capacity) break;
    if (!eligible(row, occupancy.get(row.instance_id))) continue;
    fresh.push(row);
    occupy(occupancy, row);
  }
  return fresh;
}

/**
 * 一次派发裁决：
 * - 未确认重发在前，新任务在后，总量受容量约束；
 * - 已答复 > 当前 run 延续（新结算优先）> 就绪 FIFO 的任务顺序由查询给出；
 * - S-06 按实例校验 digest；带 runId 的任务与同实例其他任务互斥。
 */
export async function decideDispatch(input: DispatchInput): Promise<DispatchDecision> {
  const cancelInstances = input.cancelInstances;
  if (input.stopRequested) {
    return { tasks: [], stop: true, cancelInstances, nextPollAfterMs: 0 };
  }
  if (!input.nodeDispatchable) {
    return { ...NO_TASKS, cancelInstances };
  }

  const limit = input.maxTasksPerPoll ?? MAX_TASKS_PER_POLL;
  // 取消中的任务不重发、不占容量；但仍可能在本机运行，digest 与实例互斥门禁继续看全部 dispatched。
  const allDispatched = await input.store.listDispatchedForClient(input.clientId);
  const dispatched = allDispatched.filter((row) => row.cancel_requested_at === null);
  const running = new Set(input.report.running.map((item) => item.taskId));
  const finished = new Set(input.report.finished.map((item) => item.taskId));
  const resent = dispatched.filter((row) => !running.has(row.id) && !finished.has(row.id));

  const capacity = Math.max(0, Math.min(input.report.free, limit) - resent.length);
  const queued = await input.store.listQueuedForClient(input.clientId, input.now);

  const occupancy = new Map<string, InstanceOccupancy>();
  for (const row of allDispatched) occupy(occupancy, row);
  const fresh = pickFresh(queued, capacity, occupancy);

  if (fresh.length > 0) {
    await input.db.transaction((tx) =>
      input.store.markDispatched(tx, fresh.map((row) => row.id), input.clientId, input.now),
    );
  }
  if (resent.length > 0) {
    await input.db.transaction((tx) =>
      input.store.markResent(tx, resent.map((row) => row.id), input.clientId, input.now),
    );
  }

  const picked = [...resent, ...fresh].slice(0, Math.min(input.report.free, limit));
  return {
    tasks: picked.map(envelope),
    stop: false,
    cancelInstances,
    nextPollAfterMs: 0,
  };
}
