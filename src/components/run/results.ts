import { SessionLogMissingError } from "../../core/kernel/index.ts";
import {
  isResumableExternalError,
  isResumableTimeoutError,
  type TaskResult,
  type TaskSignal,
} from "../scheduler/index.ts";
import type { WorkflowNode } from "../workflow/index.ts";
import { advanceToReady } from "./advance.ts";
import { nodeById } from "./graph-checks.ts";
import type { ErrorView } from "./internal.ts";
import type { RunNodeRow, RunRow } from "./types.ts";
import { confirmationOf, confirmationSignalOf, reviewSignalOf, reviewVerdictOf } from "./signals.ts";
import type { RunRuntime } from "./runtime.ts";
import { markRunReady, scheduleInstance } from "./run-queue.ts";
import { normalizeInterruptKind } from "./store-view.ts";

type ResultError = { class?: string; code: string; message: string } | null;

type ResultView = {
  status: string;
  message: string;
  error: ResultError;
  sessionId?: string;
  signals?: TaskSignal[];
};

function resumableKindOf(result: ResultView): "timeout" | "external" | null {
  if (result.status === "timeout" || isResumableTimeoutError(result.error)) return "timeout";
  if (result.status === "failed" && isResumableExternalError(result.error)) return "external";
  return null;
}

function hasSessionId(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}

/** 人工暂停后任务实际回报 cancelled 视为暂停成功，保持等待继续而不是终态化。 */
function isManuallyPausedWaiting(run: RunRow, row: RunNodeRow): boolean {
  return (
    run.state === "waiting_resume"
    && row.state === "waiting_resume"
    && normalizeInterruptKind(row.interrupt_kind) === "manual_pause"
  );
}

async function keepPausedWaiting(
  runtime: RunRuntime,
  row: RunNodeRow,
  result: ResultView,
): Promise<void> {
  if (!hasSessionId(result.sessionId)) return;
  if (row.session_id !== null && row.session_id !== "") return;
  const now = runtime.deps.clock.now();
  await runtime.deps.db.transaction((tx) =>
    runtime.store.setNodeSessionId(tx, {
      runId: row.run_id,
      nodeId: row.node_id,
      visit: row.visit,
      sessionId: result.sessionId as string,
      now,
    }),
  );
}

/** 暂停后迟到结果为 succeeded：实际结果优先，先清掉临时等待态让后续推进照常进行。 */
async function clearWaitingResumeForSuccess(
  runtime: RunRuntime,
  run: RunRow,
  row: RunNodeRow,
): Promise<void> {
  if (run.state !== "waiting_resume") return;
  const now = runtime.deps.clock.now();
  await runtime.deps.db.transaction((tx) =>
    runtime.store.setRunProgress(tx, run.id, {
      state: "running",
      currentNodeId: row.node_id,
      now,
    }),
  );
}

async function applyReview(
  runtime: RunRuntime,
  run: RunRow,
  row: RunNodeRow,
  node: WorkflowNode,
  result: ResultView,
): Promise<void> {
  const { message, sessionId } = result;
  const verdict = reviewVerdictOf(reviewSignalOf(result.signals));
  if (verdict === null) {
    await runtime.settleNode(run, node, row, {
      state: "failed",
      message,
      error: { code: "verdict_invalid", message: "缺少合法 review_verdict 信号" },
      ...(sessionId === undefined ? {} : { sessionId }),
    });
    await runtime.finish(run.id, "failed", {
      code: "verdict_invalid",
      message: `节点 ${node.id} 的 verdict 不合法`,
    }, null);
    return;
  }
  await runtime.settleNode(run, node, row, {
    state: verdict.verdict === "fail" ? "rejected" : "succeeded",
    verdict,
    message,
    ...(sessionId === undefined ? {} : { sessionId }),
  });
}

async function applyConfirmation(
  runtime: RunRuntime,
  run: RunRow,
  row: RunNodeRow,
  input: {
    node: WorkflowNode;
    result: ResultView;
    confirmation: NonNullable<ReturnType<typeof confirmationOf>>;
  },
): Promise<void> {
  await runtime.setNodeWaitingConfirm(run, input.node, row, {
    verdict: { kind: "confirmation_request", ...input.confirmation },
    message: input.result.message,
    ...(input.result.sessionId === undefined ? {} : { sessionId: input.result.sessionId }),
  });
}

export async function applyResult(
  runtime: RunRuntime,
  run: RunRow,
  row: RunNodeRow,
  result: ResultView,
): Promise<void> {
  const node = nodeById(runtime.graphFor(run), row.node_id);
  if (node === null) {
    await runtime.finish(run.id, "failed", { code: "missing_node", message: row.node_id }, null);
    return;
  }
  if (result.status === "succeeded") {
    await clearWaitingResumeForSuccess(runtime, run, row);
    const confirmation = confirmationOf(confirmationSignalOf(result.signals));
    if (confirmation !== null) {
      await applyConfirmation(runtime, run, row, { node, result, confirmation });
      return;
    }
    if (node.type === "review") {
      await applyReview(runtime, run, row, node, result);
      return;
    }
    await runtime.settleNode(run, node, row, {
      state: "succeeded",
      message: result.message,
      ...(result.sessionId === undefined ? {} : { sessionId: result.sessionId }),
    });
    return;
  }
  if (result.status === "cancelled") {
    if (isManuallyPausedWaiting(run, row)) {
      await keepPausedWaiting(runtime, row, result);
      return;
    }
    await runtime.settleNode(run, node, row, {
      state: "failed",
      message: result.message,
      error: { code: "cancelled", message: "任务已取消" },
      ...(result.sessionId === undefined ? {} : { sessionId: result.sessionId }),
    });
    await runtime.finish(run.id, "cancelled", { code: "cancelled", message: "任务已取消" }, null);
    return;
  }
  // 明确清单内的超时/外部可续跑中断且有 session：不进终态，等人工用同一 task/session 续跑；
  // 未命中清单、缺 session 或内部确定性失败继续走既有 failed 终态（结果优先覆盖暂停）。
  const resumableKind = resumableKindOf(result);
  if (
    resumableKind !== null
    && hasSessionId(result.sessionId)
    && result.error !== null
  ) {
    await runtime.setNodeWaitingResume(run, node, row, {
      message: result.message,
      error: result.error,
      sessionId: result.sessionId,
      interruptKind: resumableKind,
    });
    return;
  }
  await runtime.settleNode(run, node, row, {
    state: "failed",
    message: result.message,
    error: result.error,
    ...(result.sessionId === undefined ? {} : { sessionId: result.sessionId }),
  });
  await runtime.finish(
    run.id,
    "failed",
    result.error ?? { code: result.status, message: "任务失败" },
    null,
  );
}

/** 结果已接受后的推进：可继续则标 continuation，异常收敛为 advance_failed。 */
export async function advanceAfterResult(runtime: RunRuntime, runId: string): Promise<void> {
  try {
    const outcome = await advanceToReady(runtime, runId);
    if (outcome === "ready") {
      await markRunReady(runtime, runId, { continuationAt: runtime.deps.clock.now() });
    }
  } catch (error) {
    // 结果已被接受并结算，推进失败不能再让 client 重报（否则 accepted=false 丢结果）；
    // 把失败收敛为运行级错误并写入 run.error，UI/列表可见，运行不再占着工作区执行位。
    // 运行层不打 console（质量规则 Q-23 只允许入口与错误边界记录）。
    const message = error instanceof Error ? error.message : String(error);
    await runtime.finish(runId, "failed", { code: "advance_failed", message }, null);
  }
}

async function settleRunTask(
  runtime: RunRuntime,
  runId: string,
  row: RunNodeRow,
  result: ResultView,
): Promise<void> {
  const fresh = await runtime.loadRun(runId);
  const node = nodeById(runtime.graphFor(fresh), row.node_id);
  if (node === null) return;
  // 锁内重读节点行：暂停等并发操作可能已把节点置为 waiting_resume。
  const freshRow = await runtime.store.findNode(
    runtime.deps.db,
    fresh.id,
    row.node_id,
    row.visit,
  );
  await applyResult(runtime, fresh, freshRow ?? row, result);
  const latest = await runtime.loadRun(runId);
  if (latest.state === "done" || latest.state === "waiting_confirm" || latest.state === "waiting_resume") {
    await scheduleInstance(runtime, latest.instance_id);
    return;
  }
  await advanceAfterResult(runtime, runId);
  await scheduleInstance(runtime, latest.instance_id);
}

/** P-02 入口：有 run 归属走编排结算，无归属委托调度器（手工注入任务兼容）。 */
export function createResultHandler(runtime: RunRuntime) {
  return async function handleTaskResult(
    clientId: string,
    result: TaskResult,
  ): Promise<{ taskId: string; accepted: boolean }> {
    const row = await runtime.store.findNodeByTask(runtime.deps.db, result.taskId);
    if (row === null) return runtime.deps.scheduler.acceptResult(clientId, result);
    const run = await runtime.loadRun(row.run_id);
    const log = await runtime.store.findArtifact(runtime.deps.db, {
      runId: run.id,
      kind: "session_log",
      nodeId: row.node_id,
      visit: row.visit,
      attempt: result.attempt,
    });
    if (log === null) throw new SessionLogMissingError(result.taskId, result.attempt);
    const ack = await runtime.deps.scheduler.acceptResult(clientId, result);
    if (!ack.accepted) return ack;
    await runtime.withLock(run.id, async () => {
      const fresh = await runtime.loadRun(run.id);
      if (fresh.state === "done") {
        // 取消等路径可能已把 run 终态；迟到结果只接受、不再推进，并触发工作区选择。
        await scheduleInstance(runtime, fresh.instance_id);
        return;
      }
      await settleRunTask(runtime, run.id, row, {
        status: result.status,
        message: result.message,
        error: result.error as ErrorView,
        ...(result.sessionId === undefined ? {} : { sessionId: result.sessionId }),
        ...(result.signals === undefined ? {} : { signals: result.signals }),
      });
    });
    return ack;
  };
}
