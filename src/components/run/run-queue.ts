import {
  AppError,
  DatabaseUnavailableError,
  InvalidStateError,
} from "../../core/kernel/index.ts";
import { nodeById } from "./graph-checks.ts";
import type { RunRuntime } from "./runtime.ts";
import { confirmationFromVerdict } from "./signals.ts";
import type { PendingAnswer, RunRow } from "./types.ts";

function timeOf(value: Date | string | null): number | null {
  if (value === null) return null;
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function parsePendingAnswer(value: PendingAnswer | string | null): PendingAnswer | null {
  if (value === null) return null;
  const parsed = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  if (parsed === null || typeof parsed !== "object") return null;
  const answer = parsed as Record<string, unknown>;
  if (answer.decision !== "pass" && answer.decision !== "reject") return null;
  const comment = answer.comment;
  if (comment !== null && typeof comment !== "string") return null;
  return { decision: answer.decision, comment: comment as string | null };
}

function byQueued(left: RunRow, right: RunRow): number {
  const lq = timeOf(left.queued_at) ?? Number.MAX_SAFE_INTEGER;
  const rq = timeOf(right.queued_at) ?? Number.MAX_SAFE_INTEGER;
  return lq - rq || left.id.localeCompare(right.id);
}

/** 工作区内 run 的选择顺序：已答复 > 当前 run 延续（最近结算优先）> 就绪 FIFO。 */
function chooseRun(runs: RunRow[]): RunRow | null {
  const answered = runs
    .filter((run) => run.answered_at !== null)
    .sort((left, right) =>
      (timeOf(left.answered_at) ?? 0) - (timeOf(right.answered_at) ?? 0)
      || byQueued(left, right));
  if (answered[0] !== undefined) return answered[0];

  const continued = runs
    .filter((run) => run.answered_at === null && run.continuation_at !== null)
    .sort((left, right) =>
      (timeOf(right.continuation_at) ?? 0) - (timeOf(left.continuation_at) ?? 0)
      || byQueued(left, right));
  if (continued[0] !== undefined) return continued[0];

  const ready = runs
    .filter((run) => run.answered_at === null && run.continuation_at === null)
    .sort(byQueued);
  return ready[0] ?? null;
}

async function failDispatch(runtime: RunRuntime, runId: string, message: string): Promise<void> {
  const run = await runtime.loadRun(runId);
  if (run.state === "done") return;
  const row = run.current_node_id === null
    ? null
    : await runtime.store.findNode(runtime.deps.db, run.id, run.current_node_id);
  const node = row === null ? null : nodeById(runtime.graphFor(run), row.node_id);
  if (row !== null && node !== null && row.state !== "succeeded" && row.state !== "rejected" && row.state !== "failed") {
    await runtime.settleNode(run, node, row, {
      state: "failed",
      message,
      error: { code: "advance_failed", message },
    });
  }
  await runtime.finish(run.id, "failed", { code: "advance_failed", message }, null);
}

function scheduleOptions(run: RunRow): { answeredAt?: Date; continuationAt?: Date } {
  const answeredAt = timeOf(run.answered_at);
  if (answeredAt !== null) return { answeredAt: new Date(answeredAt) };
  const continuationAt = timeOf(run.continuation_at);
  if (continuationAt !== null) return { continuationAt: new Date(continuationAt) };
  return {};
}

async function dispatchRun(runtime: RunRuntime, run: RunRow): Promise<void> {
  if (run.current_node_id === null) throw new InvalidStateError("current_node_missing");
  const row = await runtime.store.findNode(runtime.deps.db, run.id, run.current_node_id);
  if (row === null || row.state !== "queued") throw new InvalidStateError("node_not_queued");
  const node = nodeById(runtime.graphFor(run), row.node_id);
  if (node === null) throw new InvalidStateError("missing_node");
  const schedule = scheduleOptions(run);

  if (row.pending_answer !== null) {
    const answer = parsePendingAnswer(row.pending_answer);
    const request = confirmationFromVerdict(row.verdict);
    if (answer === null || request === null) throw new InvalidStateError("answer_invalid");
    if (row.session_id === null || row.session_id === "") throw new InvalidStateError("session_missing");
    await runtime.dispatch(run, node, row, {
      resumeSessionId: row.session_id,
      confirmation: {
        question: request.question,
        decision: answer.decision,
        comment: answer.comment,
        ...(request.options === undefined ? {} : { options: request.options }),
      },
      ...schedule,
    });
    return;
  }

  if (row.task_id !== null) {
    await runtime.dispatchResume(run, row, {
      ...(schedule.answeredAt === undefined ? {} : { answeredAt: schedule.answeredAt }),
    });
    return;
  }

  await runtime.dispatch(run, node, row, schedule);
}

/**
 * 为一个工作区选择下一条可执行的 run。持有实例级进程内锁，
 * 数据库的 running 部分唯一索引兜底并发写入。
 */
export async function scheduleInstance(runtime: RunRuntime, instanceId: string): Promise<void> {
  await runtime.withInstanceLock(instanceId, async () => {
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const running = await runtime.store.findRunningByInstance(runtime.deps.db, instanceId);
      if (running !== null) return;
      const runs = await runtime.store.listQueuedByInstance(runtime.deps.db, instanceId);
      const chosen = chooseRun(runs);
      if (chosen === null) return;
      try {
        await dispatchRun(runtime, chosen);
        return;
      } catch (error) {
        if (error instanceof DatabaseUnavailableError) throw error;
        if (!(error instanceof AppError)) throw error;
        await failDispatch(
          runtime,
          chosen.id,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    throw new InvalidStateError("schedule_loop");
  });
}

export async function markRunReady(
  runtime: RunRuntime,
  runId: string,
  marker: { answeredAt?: Date; continuationAt?: Date } = {},
): Promise<void> {
  const run = await runtime.loadRun(runId);
  const now = runtime.deps.clock.now();
  await runtime.deps.db.transaction((tx) =>
    runtime.store.setRunQueued(tx, run.id, {
      currentNodeId: run.current_node_id,
      queuedAt: now,
      answeredAt: marker.answeredAt ?? null,
      continuationAt: marker.continuationAt ?? null,
      now,
    }),
  );
}
