import { NotFoundError, ValidationError } from "../../core/kernel/index.ts";
import type { WorkflowGraph, WorkflowNode } from "../workflow/index.ts";
import {
  nodeById,
  rollbackTarget,
  seqOut,
  startNode,
} from "./graph-checks.ts";
import type { EnterReason, RunNodeRow, RunRow } from "./types.ts";
import type { RunRuntime } from "./runtime.ts";
import { scheduleInstance } from "./run-queue.ts";

type Step =
  | { type: "stop" }
  | { type: "ready" }
  | { type: "next"; currentId: string };

export type AdvanceOutcome = "ready" | "waiting" | "done";

function pathBetween(graph: WorkflowGraph, from: string, to: string): WorkflowNode[] {
  const path: WorkflowNode[] = [];
  let current = from;
  for (let guard = 0; guard <= graph.nodes.length; guard += 1) {
    const node = nodeById(graph, current);
    if (node === null) return [];
    path.push(node);
    if (current === to) return path;
    const out = seqOut(graph, node.id);
    if (out.length !== 1) return [];
    const next = out[0];
    if (next === undefined) return [];
    current = next.to;
  }
  return [];
}

async function markCurrent(runtime: RunRuntime, run: RunRow, nodeId: string): Promise<void> {
  const now = runtime.deps.clock.now();
  await runtime.deps.db.transaction((tx) => runtime.store.setCurrentNode(tx, run.id, nodeId, now));
}

async function stepConfirm(
  runtime: RunRuntime,
  run: RunRow,
  node: WorkflowNode,
  existing: RunNodeRow | null,
): Promise<{ type: "stop" } | { type: "row"; row: RunNodeRow }> {
  let row = existing ?? (await runtime.createNode(run, node, "waiting_confirm"));
  if (row === null) return { type: "stop" };
  // 回退重跑会沿路径把确认节点也预建成 queued（stepRejected）；进入确认节点时
  // 必须把它推进为 waiting_confirm，否则会落入派发分支并以「未绑定专家」报错。
  if (row.state === "queued") {
    await runtime.setNodeWaitingConfirm(run, node, row, { verdict: null, message: "" });
    const updated = await runtime.store.findNode(runtime.deps.db, run.id, node.id, row.visit);
    if (updated === null) throw new NotFoundError("run_node", `${run.id}/${node.id}/${row.visit}`);
    row = updated;
  }
  if (row.state !== "waiting_confirm") return { type: "row", row };
  if (!run.auto_confirm) {
    await runtime.setWaitingConfirm(run.id);
    return { type: "stop" };
  }
  await runtime.settleNode(run, node, row, { state: "succeeded", message: "auto" });
  row = await runtime.store.findNode(runtime.deps.db, run.id, node.id);
  if (row === null) return { type: "stop" };
  return { type: "row", row };
}

async function stepRejected(
  runtime: RunRuntime,
  run: RunRow,
  graph: WorkflowGraph,
  node: WorkflowNode,
  row: RunNodeRow,
): Promise<Step> {
  const target = rollbackTarget(graph, node.id);
  if (target === null) {
    await runtime.finish(run.id, "failed", {
      code: "missing_rollback_edge",
      message: `节点 ${node.id} 没有回退边`,
    }, null);
    return { type: "stop" };
  }
  const path = pathBetween(graph, target, node.id);
  if (path.length === 0) {
    await runtime.finish(run.id, "failed", {
      code: "invalid_rollback_target",
      message: `回退目标 ${target} 不在当前路径上`,
    }, null);
    return { type: "stop" };
  }
  // 回退进入原因只记指针：理由正文仍在被驳回行的 verdict 里。
  const enterReason: EnterReason =
    node.type === "confirm"
      ? { kind: "confirm_reject", from: node.id, fromVisit: row.visit }
      : { kind: "review_fail", from: node.id, fromVisit: row.visit };
  for (const revisit of path) {
    const created = await runtime.createNode(run, revisit, "queued", enterReason);
    if (created === null) return { type: "stop" };
  }
  await markCurrent(runtime, run, target);
  return { type: "next", currentId: target };
}

async function stepSucceeded(
  runtime: RunRuntime,
  run: RunRow,
  graph: WorkflowGraph,
  node: WorkflowNode,
  row: RunNodeRow,
): Promise<Step> {
  if (node.type === "end") {
    await runtime.finish(run.id, "succeeded", null, row.message);
    return { type: "stop" };
  }
  const out = seqOut(graph, node.id);
  const next = out.length === 1 ? out[0] : undefined;
  if (next === undefined) {
    await runtime.finish(run.id, "failed", {
      code: "missing_out_edge",
      message: `节点 ${node.id} 没有唯一出边`,
    }, null);
    return { type: "stop" };
  }
  await markCurrent(runtime, run, next.to);
  return { type: "next", currentId: next.to };
}

async function stepNode(
  runtime: RunRuntime,
  run: RunRow,
  graph: WorkflowGraph,
  node: WorkflowNode,
): Promise<Step> {
  const existing = await runtime.store.findNode(runtime.deps.db, run.id, node.id);
  let row = existing;
  if (node.type === "confirm") {
    const confirmed = await stepConfirm(runtime, run, node, row);
    if (confirmed.type === "stop") return confirmed;
    row = confirmed.row;
  }
  if (row === null) row = await runtime.createNode(run, node, "queued");
  if (row === null) return { type: "stop" };
  switch (row.state) {
    case "queued":
      return { type: "ready" };
    case "dispatched":
      return { type: "stop" };
    case "waiting_confirm":
      await runtime.setWaitingConfirm(run.id);
      return { type: "stop" };
    case "waiting_resume":
      return { type: "stop" };
    case "failed":
      return { type: "stop" };
    case "rejected":
      return stepRejected(runtime, run, graph, node, row);
    case "succeeded":
      return stepSucceeded(runtime, run, graph, node, row);
    default:
      return { type: "stop" };
  }
}

async function outcomeAfterStop(runtime: RunRuntime, runId: string): Promise<AdvanceOutcome> {
  const latest = await runtime.loadRun(runId);
  if (latest.state === "done") return "done";
  if (latest.state === "waiting_confirm" || latest.state === "waiting_resume") return "waiting";
  const row = latest.current_node_id === null
    ? null
    : await runtime.store.findNode(runtime.deps.db, latest.id, latest.current_node_id);
  return row?.state === "queued" ? "ready" : "waiting";
}

/** 推进图到下一种状态：只做到下一节点就绪，不派发任务（派发由工作区选择决定）。 */
export async function advanceToReady(runtime: RunRuntime, runId: string): Promise<AdvanceOutcome> {
  const run = await runtime.loadRun(runId);
  if (run.state === "done") return "done";
  if (run.state === "waiting_resume") return "waiting";
  const graph = runtime.graphFor(run);
  const start = startNode(graph);
  if (start === null) throw new ValidationError("graph.nodes", "缺少开始节点");
  let currentId = run.current_node_id ?? start.id;
  if (run.current_node_id === null) await markCurrent(runtime, run, currentId);
  for (let guard = 0; guard <= graph.nodes.length * 3; guard += 1) {
    const node = nodeById(graph, currentId);
    if (node === null) {
      await runtime.finish(run.id, "failed", { code: "missing_node", message: currentId }, null);
      return "done";
    }
    const step = await stepNode(runtime, run, graph, node);
    if (step.type === "ready") return "ready";
    if (step.type === "stop") return outcomeAfterStop(runtime, runId);
    currentId = step.currentId;
  }
  await runtime.finish(run.id, "failed", { code: "advance_loop", message: "推进超过上限" }, null);
  return "done";
}

/** 逐节点推进（幂等）；终态直接返回。 */
export function createAdvance(runtime: RunRuntime) {
  return async function advance(runId: string): Promise<void> {
    await runtime.withLock(runId, async () => {
      const run = await runtime.loadRun(runId);
      if (run.state === "done" || run.state === "waiting_resume") return;
      if (run.state === "queued") {
        await scheduleInstance(runtime, run.instance_id);
        return;
      }
      if (run.state === "waiting_confirm") {
        await scheduleInstance(runtime, run.instance_id);
        return;
      }
      if (run.state !== "running") return;
      const row = run.current_node_id === null
        ? null
        : await runtime.store.findNode(runtime.deps.db, run.id, run.current_node_id);
      if (row?.state === "waiting_confirm") {
        await runtime.setWaitingConfirm(run.id);
        await scheduleInstance(runtime, run.instance_id);
        return;
      }
      if (row?.state === "waiting_resume") {
        await scheduleInstance(runtime, run.instance_id);
      }
    });
  };
}
