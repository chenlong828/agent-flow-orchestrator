import { TaskNotFoundError, ValidationError } from "../../core/kernel/index.ts";
import type { SchedulerDeps } from "./deps.ts";
import type { SchedulerStore } from "./store.ts";
import { normalizeTaskUsage } from "./usage.ts";
import { ensureClientId, ensureUuid, toTaskError } from "./validate.ts";
import type { ResultAck, TaskError, TaskOutcome, TaskResult } from "./types.ts";

function outcomeOf(result: TaskResult): TaskOutcome {
  const statuses = ["succeeded", "failed", "cancelled", "timeout"] as const;
  if (!statuses.includes(result.status)) {
    throw new ValidationError("status", "不在闭集内");
  }
  if (result.status === "succeeded" && result.error != null) {
    throw new ValidationError("error", "succeeded 时必须是 null");
  }
  if (result.status !== "succeeded" && result.error == null) {
    throw new ValidationError("error", "失败/超时/取消时必须提供 error");
  }
  if (result.status === "succeeded") return "succeeded";
  if (result.status === "cancelled") return "cancelled";
  return "failed";
}

async function persistUsage(
  deps: SchedulerDeps,
  store: SchedulerStore,
  input: { taskId: string; attempt: number; usage: unknown; now: Date },
): Promise<void> {
  try {
    const usage = normalizeTaskUsage(input.usage);
    if (usage === null) return;
    await deps.db.transaction((tx) =>
      store.writeUsage(tx, {
        taskId: input.taskId,
        attempt: input.attempt,
        ...usage,
        now: input.now,
      }),
    );
  } catch {
    // 用量是统计增强数据：写入失败不影响已接受结果、任务结算或返回语义。
  }
}

export function createResultHandler(
  deps: SchedulerDeps,
  store: SchedulerStore,
  notify: (clientId: string) => void,
) {
  return async function acceptResult(clientId: string, result: TaskResult): Promise<ResultAck> {
    const client = ensureClientId(clientId);
    const taskId = ensureUuid(result?.taskId, "taskId");
    const outcome = outcomeOf(result);
    const error: TaskError | null = result.error == null ? null : toTaskError(result.error);

    const row = await store.findById(taskId);
    if (row === null || row.client_id !== client) throw new TaskNotFoundError(taskId);
    if (row.state === "done") return { taskId, accepted: false };

    // 同一 attempt 只接受一次：重开 timeout 任务后，旧 attempt 的迟到结果必须被拒绝。
    const attempt = await store.findAttempt(taskId, result.attempt);
    if (attempt === null || attempt.settled_at !== null) return { taskId, accepted: false };

    const now = deps.clock.now();
    await deps.db.transaction((tx) => store.settle(tx, { id: taskId, outcome, error, now }));
    await persistUsage(deps, store, {
      taskId,
      attempt: result.attempt,
      usage: result.usage,
      now,
    });

    // 工作区类失败不再摘除实例：失败即终态、不自动重派，下一次 run 直接重跑并在节点上暴露同一错误。
    // 同一实例的其余排队任务仍需结算，避免同批 fan-out 逐个失败。
    if (result.status === "failed" && error?.class === "workspace") {
      await deps.db.transaction((tx) =>
        store.settleQueuedByInstance(tx, row.instance_id, row.run_id, now),
      );
    }
    notify(client);
    return { taskId, accepted: true };
  };
}
