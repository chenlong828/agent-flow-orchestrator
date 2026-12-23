import { ensureClientId, normalizePageQuery, NotFoundError, ValidationError } from "../../core/kernel/index.ts";
import type { Page } from "../../core/kernel/index.ts";
import type { TaskPromptView, TaskSnapshot } from "../scheduler/index.ts";
import { graphOf, nodeById } from "./graph-checks.ts";
import type { ErrorView } from "./internal.ts";
import type {
  RunDetail,
  RunNodePromptList,
  RunNodePromptView,
  RunNodeRow,
  RunQuery,
  RunRow,
  RunSummary,
  RunListSort,
} from "./types.ts";
import type { RunRuntime } from "./runtime.ts";
import { advanceAfterResult, applyResult } from "./results.ts";
import { ensureAbsolutePath } from "./validate.ts";
import { scheduleInstance } from "./run-queue.ts";
import { toNodeView, toRunSummary } from "./store.ts";

function errorView(value: unknown): ErrorView {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (typeof parsed !== "object" || parsed === null) return null;
  const code = (parsed as { code?: unknown }).code;
  const message = (parsed as { message?: unknown }).message;
  return {
    code: typeof code === "string" ? code : "internal",
    message: typeof message === "string" ? message : "",
  };
}

function detailOf(run: RunRow, nodes: Parameters<typeof toNodeView>[0][]): RunDetail {
  return {
    ...toRunSummary(run),
    graph: graphOf(run.graph_snapshot),
    workspacePath: run.workspace_path,
    taskSpacePath: run.task_space_path,
    intentMarkdown: run.intent_markdown,
    autoConfirm: run.auto_confirm,
    finalMessage: run.final_message,
    error: errorView(run.error),
    nodes: nodes.map(toNodeView),
  };
}

/**
 * 把同一 instance 该节点的 task 归到 run_node 的 visit：以每轮当前 task_id 为锚点，
 * 上一锚点之后、本锚点之前（含）的 task 都属于本轮。确认点续跑替换锚点后，
 * 被替换的初始 task 仍在锚点之前，因此同一 visit 可以有多条。
 */
function groupPrompts(
  rows: { visit: number; task_id: string | null }[],
  tasks: TaskPromptView[],
): RunNodePromptView[] {
  const items: RunNodePromptView[] = [];
  let cursor = 0;
  for (const row of rows) {
    if (row.task_id === null) continue;
    const anchor = tasks.findIndex((task) => task.taskId === row.task_id);
    if (anchor < cursor) continue;
    for (let index = cursor; index <= anchor; index += 1) {
      const task = tasks[index];
      if (task !== undefined) items.push({ visit: row.visit, ...task });
    }
    cursor = anchor + 1;
  }
  // 派发已提交、节点行读取更早的竞态：锚点之后的 task 归最后一轮，不丢弃。
  const lastVisit = rows.at(-1)?.visit ?? null;
  if (lastVisit !== null) {
    for (let index = cursor; index < tasks.length; index += 1) {
      const task = tasks[index];
      if (task !== undefined) items.push({ visit: lastVisit, ...task });
    }
  }
  return items;
}

function recoveredResult(snapshot: TaskSnapshot): { status: "succeeded" | "cancelled" | "timeout" | "failed"; error: ErrorView } {
  if (snapshot.outcome === "succeeded") return { status: "succeeded", error: null };
  if (snapshot.outcome === "cancelled") return { status: "cancelled", error: null };
  return {
    status: snapshot.outcome === "timeout" ? "timeout" : "failed",
    error: { code: "recovered", message: "重启对账补结算" },
  };
}

async function settleRecovered(
  runtime: RunRuntime,
  run: RunRow,
  row: RunNodeRow,
  snapshot: TaskSnapshot,
): Promise<boolean> {
  if (nodeById(runtime.graphFor(run), row.node_id) === null) return false;
  const fresh = await runtime.loadRun(run.id);
  const recovered = recoveredResult(snapshot);
  await applyResult(runtime, fresh, row, {
    status: recovered.status,
    message: "",
    error: recovered.error,
  });
  return true;
}

async function advanceRecovered(runtime: RunRuntime, runId: string): Promise<void> {
  const latest = await runtime.loadRun(runId);
  if (latest.state !== "running") return;
  await advanceAfterResult(runtime, runId);
}

async function reconcileRun(runtime: RunRuntime, run: RunRow): Promise<boolean> {
  if (run.state === "queued" || run.state === "waiting_confirm") return true;
  if (run.state !== "running" || run.current_node_id === null) return false;
  const row = await runtime.store.findNode(runtime.deps.db, run.id, run.current_node_id);
  if (row === null) return false;
  if (row.state === "waiting_confirm") {
    await runtime.setWaitingConfirm(run.id);
    return true;
  }
  if (row.state === "waiting_resume") {
    await runtime.deps.db.transaction((tx) =>
      runtime.store.setRunProgress(tx, run.id, {
        state: "waiting_resume",
        currentNodeId: row.node_id,
        now: runtime.deps.clock.now(),
      }),
    );
    return true;
  }
  if (row.state === "dispatched" && row.task_id !== null) {
    const snapshot = await runtime.deps.scheduler.inspect(row.task_id);
    if (snapshot.state !== "done") return false;
    if (!(await settleRecovered(runtime, run, row, snapshot))) return false;
  }
  await advanceRecovered(runtime, run.id);
  return true;
}

function normalizeListQuery(query: RunQuery): {
  clientId?: string;
  workspacePath?: string;
  sort: RunListSort;
} {
  const clientId = query.clientId === undefined ? undefined : ensureClientId(query.clientId);
  const workspacePath = query.workspacePath === undefined
    ? undefined
    : ensureAbsolutePath("workspacePath", query.workspacePath);
  const sort = query.sort ?? "created";
  if (sort === "queue") {
    if (clientId === undefined || workspacePath === undefined) {
      throw new ValidationError("sort", "sort=queue 需要同时提供 clientId 与 workspacePath");
    }
    const states = query.states;
    if (
      states === undefined
      || states.length === 0
      || !states.every((state) => state === "running" || state === "queued")
    ) {
      throw new ValidationError("state", "sort=queue 的 state 只能包含 running / queued 且不能为空");
    }
  }
  return {
    ...(clientId === undefined ? {} : { clientId }),
    ...(workspacePath === undefined ? {} : { workspacePath }),
    sort,
  };
}

async function resumePending(runtime: RunRuntime): Promise<{ resumed: number }> {
  const runs = await runtime.store.listActive(runtime.deps.db);
  const instances = new Set<string>();
  let resumed = 0;
  for (const run of runs) {
    instances.add(run.instance_id);
    if (await reconcileRun(runtime, run)) resumed += 1;
  }
  for (const instanceId of instances) {
    await scheduleInstance(runtime, instanceId);
  }
  return { resumed };
}
export function createQueries(runtime: RunRuntime) {
  return {
    async get(runId: string): Promise<RunDetail> {
      const run = await runtime.loadRun(runId);
      return detailOf(run, await runtime.store.listNodes(runtime.deps.db, run.id));
    },

    async listNodePrompts(input: { runId: string; nodeId: string }): Promise<RunNodePromptList> {
      const run = await runtime.loadRun(input.runId);
      if (nodeById(runtime.graphFor(run), input.nodeId) === null) {
        throw new NotFoundError("节点", input.nodeId);
      }
      const rows = (await runtime.store.listNodes(runtime.deps.db, run.id))
        .filter((row) => row.node_id === input.nodeId)
        .sort((left, right) => left.visit - right.visit);
      const tasks = await runtime.deps.scheduler.listTaskPrompts({
        runId: run.id,
        nodeId: input.nodeId,
      });
      return { runId: run.id, nodeId: input.nodeId, items: groupPrompts(rows, tasks) };
    },

    async list(query: RunQuery): Promise<Page<RunSummary>> {
      const page = normalizePageQuery(query.page.limit, query.page.offset);
      const normalized = normalizeListQuery(query);
      if (query.states !== undefined && query.states.length === 0) {
        return { items: [], total: 0, limit: page.limit, offset: page.offset };
      }
      const { rows, total } = await runtime.store.listRuns(runtime.deps.db, {
        ...(query.workflowId === undefined ? {} : { workflowId: query.workflowId }),
        ...(query.states === undefined ? {} : { states: query.states }),
        ...(normalized.clientId === undefined ? {} : { clientId: normalized.clientId }),
        ...(normalized.workspacePath === undefined
          ? {}
          : { workspacePath: normalized.workspacePath }),
        sort: normalized.sort,
        hidden: query.hidden ?? "visible",
        limit: page.limit,
        offset: page.offset,
      });
      return { items: rows.map(toRunSummary), total, limit: page.limit, offset: page.offset };
    },

    resumePending: () => resumePending(runtime),
  };
}
