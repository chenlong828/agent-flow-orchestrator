import { ValidationError } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import type { SchedulerDeps } from "./deps.ts";
import type { SchedulerStore } from "./store.ts";
import { ensureUuid } from "./validate.ts";

function ensureTaskIds(taskIds: string[]): string[] {
  if (!Array.isArray(taskIds) || taskIds.length === 0) {
    throw new ValidationError("taskIds", "必须是非空 UUID 数组");
  }
  return [...new Set(taskIds.map((id) => ensureUuid(id, "taskIds")))];
}

export function createCancelHandler(
  deps: SchedulerDeps,
  store: SchedulerStore,
  notifyAll: () => void,
) {
  return async function cancelInstances(instanceIds: string[]): Promise<{ requested: number }> {
    if (!Array.isArray(instanceIds) || instanceIds.length === 0) {
      throw new ValidationError("instanceIds", "必须是非空 UUID 数组");
    }
    const ids = [...new Set(instanceIds.map((id) => ensureUuid(id, "instanceIds")))];
    const now = deps.clock.now();
    const requested = await deps.db.transaction(async (tx) => {
      const cancelled = await store.cancelQueuedByInstances(tx, ids, now);
      const marked = await store.requestCancelDispatched(tx, ids, now);
      return cancelled + marked;
    });
    notifyAll();
    return { requested };
  };
}

export function createTaskCancelHandler(
  deps: SchedulerDeps,
  store: SchedulerStore,
  notifyAll: () => void,
) {
  return async function cancelTasks(taskIds: string[]): Promise<{ requested: number }> {
    const ids = ensureTaskIds(taskIds);
    const now = deps.clock.now();
    const requested = await deps.db.transaction(async (tx) => {
      const cancelled = await store.cancelQueuedByTaskIds(tx, ids, now);
      const marked = await store.requestCancelDispatchedByTaskIds(tx, ids, now);
      // 已结算的暂停任务也清掉暂停意图；不影响既有 requested 命中口径（queued+dispatched）。
      await store.clearPauseRequestedByTaskIds(tx, ids, now);
      return cancelled + marked;
    });
    notifyAll();
    return { requested };
  };
}

/** 人工暂停；传入 tx 时加入调用方事务且不唤醒，由调用方提交后唤醒。 */
export function createTaskPauseHandler(
  deps: SchedulerDeps,
  store: SchedulerStore,
  notifyAll: () => void,
) {
  return async function pauseTasks(
    taskIds: string[],
    options: { tx?: Db } = {},
  ): Promise<{ requested: number }> {
    const ids = ensureTaskIds(taskIds);
    const now = deps.clock.now();
    const write = async (tx: Db): Promise<number> => {
      const queued = await store.pauseQueuedByTaskIds(tx, ids, now);
      const dispatched = await store.pauseDispatchedByTaskIds(tx, ids, now);
      return queued + dispatched;
    };
    if (options.tx !== undefined) return { requested: await write(options.tx) };
    const requested = await deps.db.transaction(write);
    notifyAll();
    return { requested };
  };
}
