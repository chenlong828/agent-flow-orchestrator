import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, createTestContext, type TestContext } from "../../helpers/app.ts";
import { closeTestDb, getTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import type { Clock } from "../../../src/core/kernel/index.ts";
import type { DbHandle } from "../../../src/core/platform/index.ts";

const BASE_MS = Date.UTC(2026, 3, 10, 12, 0, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;
let clockOffsetMs = 0;
let nowCalls = 0;
const clock: Clock = {
  now: () => {
    nowCalls += 1;
    return new Date(BASE_MS + clockOffsetMs);
  },
};

function at(offsetMs: number): string {
  return new Date(BASE_MS + offsetMs).toISOString();
}

function uuidFrom(n: number): string {
  return `0191f2f0-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
}

let idCounter = 0;
function nextUuid(): string {
  idCounter += 1;
  return uuidFrom(idCounter);
}

function setClock(offsetMs: number): void {
  clockOffsetMs = offsetMs;
}

let ctx: TestContext;
const statements: string[] = [];

function stats(query = "") {
  return call(ctx.app, "GET", `/api/v1/stats/dashboard${query}`);
}

function isWriteStatement(sql: string): boolean {
  return /^\s*(insert|update|delete|truncate|alter|drop|create)\b/i.test(sql);
}

async function insertInstance(clientId: string, workspacePath: string): Promise<string> {
  const id = nextUuid();
  await ctx.db.query(
    `insert into instance (id, client_id, workspace_path) values ($1, $2, $3)`,
    [id, clientId, workspacePath],
  );
  return id;
}

type RunInput = {
  id?: string;
  instanceId?: string;
  workflowRefId?: string;
  workflowName?: string;
  harnessRefId?: string;
  harnessName?: string;
  state?: "created" | "queued" | "running" | "waiting_confirm" | "waiting_resume" | "done";
  outcome?: "succeeded" | "failed" | "cancelled" | null;
  createdAt?: string;
  finishedAt?: string | null;
  hidden?: boolean;
  archiveState?: "none" | "pending" | "stored" | "failed";
  autoConfirm?: boolean;
};

async function insertRun(input: RunInput = {}): Promise<{ id: string; instanceId: string }> {
  const id = input.id ?? nextUuid();
  const workflowRefId = input.workflowRefId ?? id;
  const workflowName = input.workflowName ?? `Flow-${id.slice(-6)}`;
  const harnessRefId = input.harnessRefId ?? id;
  const harnessName = input.harnessName ?? `Harness-${id.slice(-6)}`;
  let instanceId = input.instanceId;
  if (instanceId === undefined) {
    instanceId = await insertInstance(`client-${id.slice(-12)}`, `/work/${id}`);
  }
  const createdAt = input.createdAt ?? at(0);
  const state = input.state ?? "done";
  const outcome = input.outcome === undefined
    ? (state === "done" ? "succeeded" : null)
    : input.outcome;
  const finishedAt = input.finishedAt === undefined
    ? (state === "done" ? createdAt : null)
    : input.finishedAt;
  await ctx.db.query(
    `insert into workflow_run
       (id, workflow_id, workflow_ref_id, workflow_name, workflow_revision, graph_snapshot,
        intent_markdown, harness_id, harness_ref_id, harness_name, client_id, instance_id,
        workspace_path, task_space_path, auto_confirm, state, outcome, archive_state, hidden,
        finished_at, created_at, updated_at)
     values ($1, null, $2, $3, 1, '{}'::jsonb, 'stats-test', null, $4, $5, $6, $7,
             $8, $9, $10, $11, $12, $13, $14, $15::timestamptz, $16::timestamptz, $16::timestamptz)`,
    [
      id,
      workflowRefId,
      workflowName,
      harnessRefId,
      harnessName,
      `client-${id.slice(-12)}`,
      instanceId,
      `/work/${id}`,
      `/task/${id}`,
      input.autoConfirm ?? false,
      state,
      outcome,
      input.archiveState ?? "none",
      input.hidden ?? false,
      finishedAt,
      createdAt,
    ],
  );
  return { id, instanceId };
}

type NodeInput = {
  runId: string;
  nodeId: string;
  visit?: number;
  nodeType?: "start" | "agent" | "review" | "confirm" | "end";
  expertId?: string | null;
  expertName?: string | null;
  state?: "queued" | "dispatched" | "waiting_confirm" | "waiting_resume" | "succeeded" | "rejected" | "failed";
  taskId?: string | null;
  dispatchedAt?: string | null;
  finishedAt?: string | null;
  createdAt?: string;
  error?: unknown;
  pendingAnswer?: unknown;
};

async function insertNode(input: NodeInput): Promise<void> {
  const taskId = input.taskId ?? (input.state === "dispatched" ? nextUuid() : null);
  await ctx.db.query(
    `insert into run_node
       (run_id, node_id, visit, node_type, expert_id, expert_name, state, task_id,
        verdict, message, error, enter_reason, dispatched_at, finished_at, created_at,
        updated_at, pending_answer)
     values ($1, $2, $3, $4, $5, $6, $7, $8, null, null,
             $9::jsonb, null, $10::timestamptz, $11::timestamptz,
             $12::timestamptz, $12::timestamptz, $13::jsonb)`,
    [
      input.runId,
      input.nodeId,
      input.visit ?? 1,
      input.nodeType ?? "agent",
      input.expertId ?? null,
      input.expertName ?? null,
      input.state ?? "succeeded",
      taskId,
      input.error === undefined || input.error === null ? null : JSON.stringify(input.error),
      input.dispatchedAt ?? null,
      input.finishedAt ?? null,
      input.createdAt ?? at(0),
      input.pendingAnswer === undefined || input.pendingAnswer === null
        ? null
        : JSON.stringify(input.pendingAnswer),
    ],
  );
}

type TaskInput = {
  id?: string;
  instanceId: string;
  runId?: string | null;
  nodeId?: string;
  state?: "queued" | "dispatched" | "done";
  outcome?: "succeeded" | "failed" | "cancelled" | "timeout" | null;
  attempt?: number;
  createdAt?: string;
  dispatchedAt?: string | null;
  finishedAt?: string | null;
  answeredAt?: string | null;
};

async function insertTask(input: TaskInput): Promise<string> {
  const id = input.id ?? nextUuid();
  const state = input.state ?? "done";
  const outcome = input.outcome === undefined
    ? (state === "done" ? "succeeded" : null)
    : input.outcome;
  await ctx.db.query(
    `insert into task
       (id, instance_id, node_id, attempt, state, prompt, workspace_path, timeout_ms,
        skill_set, skill_set_digest, outcome, dispatched_at, finished_at, answered_at,
        run_id, created_at, updated_at, task_space_path)
     values ($1, $2, $3, $4, $5, 'stats-prompt', '/work/task', 60000, '{}'::jsonb, 'digest', $6,
             $7::timestamptz, $8::timestamptz, $9::timestamptz, $10,
             $11::timestamptz, $11::timestamptz, '')`,
    [
      id,
      input.instanceId,
      input.nodeId ?? "n1",
      input.attempt ?? 1,
      state,
      outcome,
      input.dispatchedAt ?? null,
      input.finishedAt ?? null,
      input.answeredAt ?? null,
      input.runId ?? null,
      input.createdAt ?? at(0),
    ],
  );
  return id;
}

async function insertAttempt(input: {
  taskId: string;
  attempt?: number;
  dispatchedAt?: string;
  settledAt?: string | null;
  outcome?: string | null;
}): Promise<void> {
  await ctx.db.query(
    `insert into task_attempt (task_id, attempt, client_id, dispatched_at, settled_at, outcome)
     values ($1, $2, 'stats-client', $3::timestamptz, $4::timestamptz, $5)`,
    [
      input.taskId,
      input.attempt ?? 1,
      input.dispatchedAt ?? at(0),
      input.settledAt ?? null,
      input.outcome ?? null,
    ],
  );
}

async function insertUsage(input: {
  taskId: string;
  attempt?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  dispatchedAt?: string;
  settledAt?: string;
}): Promise<void> {
  const attempt = input.attempt ?? 1;
  await ctx.db.query(
    `insert into task_attempt (task_id, attempt, client_id, dispatched_at, settled_at, outcome)
     values ($1, $2, 'usage-client', $3::timestamptz, $4::timestamptz, 'succeeded')
     on conflict (task_id, attempt) do nothing`,
    [input.taskId, attempt, input.dispatchedAt ?? at(0), input.settledAt ?? at(0)],
  );
  const totalTokens = input.totalTokens ?? (
    input.inputTokens + input.outputTokens + (input.cacheReadTokens ?? 0) + (input.cacheWriteTokens ?? 0)
  );
  await ctx.db.query(
    `insert into task_usage
       (task_id, attempt, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      input.taskId,
      attempt,
      input.inputTokens,
      input.outputTokens,
      input.cacheReadTokens ?? 0,
      input.cacheWriteTokens ?? 0,
      totalTokens,
    ],
  );
}

async function insertExpert(id: string, name: string, enabled = true): Promise<void> {
  await ctx.db.query(
    `insert into expert (id, name, color, role, enabled) values ($1, $2, '#112233', 'role', $3)`,
    [id, name, enabled],
  );
}

beforeAll(async () => {
  const raw = await getTestDb();
  const counted: DbHandle = {
    query: (text, params) => {
      statements.push(text);
      return raw.query(text, params);
    },
    one: (text, params) => {
      statements.push(text);
      return raw.one(text, params);
    },
    transaction: (fn) => raw.transaction(fn),
    close: () => raw.close(),
  };
  ctx = await createTestContext({ clock, db: counted });
});

beforeEach(async () => {
  await resetBusinessData();
  clockOffsetMs = 0;
  nowCalls = 0;
  idCounter = 0;
  statements.length = 0;
});

afterAll(async () => {
  await closeTestDb();
});

describe("API-90 Dashboard 统计聚合", () => {
  test("TC-STA-001 空库默认 7d：窗口/固定枚举/零值补齐/空聚合与 null 语义完整", async () => {
    const response = await stats();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(nowCalls).toBe(1);
    const body = response.body;
    expect(body.generatedAt).toBe(at(0));
    expect(body.window).toEqual({
      range: "7d",
      from: at(-7 * DAY_MS),
      to: at(0),
      bucket: "day",
    });
    expect(body.filters).toEqual({ workflowId: null, harnessId: null });
    expect(body.overview).toEqual({
      runs: {
        total: 0,
        created: 0,
        queued: 0,
        running: 0,
        waitingConfirm: 0,
        waitingResume: 0,
        done: 0,
        succeeded: 0,
        failed: 0,
        cancelled: 0,
        successRate: null,
      },
      timing: {
        durationMs: { avg: null, p50: null, p90: null, samples: 0 },
        agentRunMs: { avg: null, p50: null, p90: null, samples: 0 },
        humanWaitMs: { avg: null, p50: null, p90: null, samples: 0 },
        otherWaitMs: { avg: null, p50: null, p90: null, samples: 0 },
      },
    });
    expect(body.execution.runsByState).toEqual([
      { state: "created", count: 0 },
      { state: "queued", count: 0 },
      { state: "running", count: 0 },
      { state: "waiting_confirm", count: 0 },
      { state: "waiting_resume", count: 0 },
      { state: "done", count: 0 },
    ]);
    expect(body.execution.runsByOutcome).toEqual([
      { outcome: "succeeded", count: 0 },
      { outcome: "failed", count: 0 },
      { outcome: "cancelled", count: 0 },
    ]);
    expect(body.execution.nodeStates).toEqual([
      { state: "queued", count: 0 },
      { state: "dispatched", count: 0 },
      { state: "waiting_confirm", count: 0 },
      { state: "waiting_resume", count: 0 },
      { state: "succeeded", count: 0 },
      { state: "rejected", count: 0 },
      { state: "failed", count: 0 },
    ]);
    expect(body.execution.taskOutcomes).toEqual([
      { outcome: "succeeded", count: 0 },
      { outcome: "failed", count: 0 },
      { outcome: "cancelled", count: 0 },
      { outcome: "timeout", count: 0 },
    ]);
    // 统一实现口径：非 all 窗口即使无数据也零值补全覆盖窗口；all 无运行时趋势为 []。
    const expectedBucketStarts: string[] = [];
    const first = Date.parse(at(-7 * DAY_MS));
    const last = Date.parse(at(0));
    for (let ms = Math.floor(first / DAY_MS) * DAY_MS; ms <= Math.floor(last / DAY_MS) * DAY_MS; ms += DAY_MS) {
      expectedBucketStarts.push(new Date(ms).toISOString());
    }
    expect(body.execution.trend).toHaveLength(8);
    expect(body.execution.trend.map((item: any) => item.bucketStart)).toEqual(expectedBucketStarts);
    for (const point of body.execution.trend) {
      expect(point).toEqual({
        bucketStart: point.bucketStart,
        runs: 0,
        succeeded: 0,
        failed: 0,
        cancelled: 0,
        nodes: 0,
        tasks: 0,
      });
    }
    expect(body.execution.byWorkflow).toEqual([]);
    expect(body.execution.byHarness).toEqual([]);
    expect(body.execution.byExpert).toEqual([]);
    expect(body.timing.nodeDurationMs).toEqual({ avg: null, p50: null, p90: null, samples: 0 });
    expect(body.timing.taskDurationMs).toEqual({ avg: null, p50: null, p90: null, samples: 0 });
    expect(body.timing.trend).toHaveLength(8);
    for (const point of body.timing.trend) {
      expect(point).toEqual({
        bucketStart: point.bucketStart,
        durationAvgMs: null,
        agentRunAvgMs: null,
        humanWaitAvgMs: null,
        otherWaitAvgMs: null,
        nodeDurationAvgMs: null,
        taskDurationAvgMs: null,
      });
    }
    expect(body.timing.byWorkflow).toEqual([]);
    expect(body.timing.byExpert).toEqual([]);
    expect(body.tokens).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
      coverage: { tasksWithUsage: 0, tasksSettled: 0, ratio: null },
      collectedSince: null,
      byWorkflow: [],
      byHarness: [],
      byExpert: [],
    });
    expect(body.tokens.trend).toHaveLength(8);
    for (const point of body.tokens.trend) {
      expect(point).toEqual({
        bucketStart: point.bucketStart,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 0,
      });
    }
    expect(body.assets).toEqual({
      workflows: 0,
      experts: { total: 0, enabled: 0 },
      skills: { total: 0, enabled: 0 },
      harnesses: { total: 0, enabled: 0, health: { online: 0, offline: 0, overloaded: 0, unknown: 0 } },
      tools: { total: 0, available: 0 },
      triggers: { total: 0, enabled: 0 },
      predefinedTasks: 0,
      workspaces: 0,
    });
    expect(body.schedule).toEqual({
      activeRuns: { queued: 0, running: 0, waitingConfirm: 0, waitingResume: 0 },
      pendingConfirmRuns: 0,
      queuedTasks: 0,
      runningTasks: 0,
    });

    nowCalls = 0;
    const day24 = await stats("?range=24h");
    expect(day24.status).toBe(200);
    expect(nowCalls).toBe(1);
    expect(day24.body.window).toEqual({
      range: "24h",
      from: at(-DAY_MS),
      to: at(0),
      bucket: "hour",
    });
    expect(day24.body.execution.trend).toHaveLength(25);
    expect(day24.body.execution.trend[0].bucketStart).toBe("2026-04-09T12:00:00.000Z");
    expect(day24.body.execution.trend.at(-1).bucketStart).toBe("2026-04-10T12:00:00.000Z");

    const all = await stats("?range=all");
    expect(all.status).toBe(200);
    expect(all.body.window).toEqual({ range: "all", from: null, to: at(0), bucket: "day" });
    expect(all.body.execution.trend).toEqual([]);
    expect(all.body.timing.trend).toEqual([]);
    expect(all.body.tokens.trend).toEqual([]);
  });

  test("TC-STA-002 状态/结果分布固定枚举顺序、成功率四位小数与分母 0 为 null", async () => {
    const wf = uuidFrom(0x2000);
    const runSpecs: Array<{
      state: "created" | "queued" | "running" | "waiting_confirm" | "waiting_resume" | "done";
      outcome: "succeeded" | "failed" | "cancelled" | null;
    }> = [
      { state: "created", outcome: null },
      { state: "queued", outcome: null },
      { state: "running", outcome: null },
      { state: "waiting_confirm", outcome: null },
      { state: "waiting_resume", outcome: null },
      { state: "done", outcome: "succeeded" },
      { state: "done", outcome: "succeeded" },
      { state: "done", outcome: "failed" },
      { state: "done", outcome: "cancelled" },
    ];
    let first: { id: string; instanceId: string } | undefined;
    for (const spec of runSpecs) {
      const run = await insertRun({
        workflowRefId: wf,
        workflowName: "Flow Status",
        state: spec.state,
        outcome: spec.outcome,
        createdAt: at(-5000),
        finishedAt: spec.state === "done" ? at(-1000) : null,
      });
      if (first === undefined) first = run;
    }
    if (first === undefined) throw new Error("缺少运行夹具");
    // 节点 7 态各 1 个 + 额外 succeeded。
    const nodeStates = [
      "queued",
      "dispatched",
      "waiting_confirm",
      "waiting_resume",
      "succeeded",
      "rejected",
      "failed",
    ] as const;
    for (const state of nodeStates) {
      await insertNode({ runId: first.id, nodeId: `n-${state}`, state, createdAt: at(-5000) });
    }
    await insertNode({ runId: first.id, nodeId: "n-succeeded-2", state: "succeeded", createdAt: at(-5000) });

    // 任务 4 结果各 1 + 未结算 queued（outcome null 不计入分布，也不计入 settled）。
    const taskOutcomes = ["succeeded", "failed", "cancelled", "timeout"] as const;
    for (const outcome of taskOutcomes) {
      await insertTask({
        instanceId: first.instanceId,
        runId: first.id,
        nodeId: "n-succeeded",
        state: "done",
        outcome,
        createdAt: at(-4000),
        finishedAt: at(-3000),
      });
    }
    await insertTask({
      instanceId: first.instanceId,
      runId: first.id,
      nodeId: "n-queued",
      state: "queued",
      outcome: null,
      createdAt: at(-4000),
    });

    const response = await stats(`?workflowId=${wf}`);
    expect(response.status).toBe(200);
    expect(response.body.overview.runs).toEqual({
      total: 9,
      created: 1,
      queued: 1,
      running: 1,
      waitingConfirm: 1,
      waitingResume: 1,
      done: 4,
      succeeded: 2,
      failed: 1,
      cancelled: 1,
      successRate: 0.5,
    });
    expect(response.body.execution.runsByState).toEqual([
      { state: "created", count: 1 },
      { state: "queued", count: 1 },
      { state: "running", count: 1 },
      { state: "waiting_confirm", count: 1 },
      { state: "waiting_resume", count: 1 },
      { state: "done", count: 4 },
    ]);
    expect(response.body.execution.runsByOutcome).toEqual([
      { outcome: "succeeded", count: 2 },
      { outcome: "failed", count: 1 },
      { outcome: "cancelled", count: 1 },
    ]);
    expect(response.body.execution.nodeStates).toEqual([
      { state: "queued", count: 1 },
      { state: "dispatched", count: 1 },
      { state: "waiting_confirm", count: 1 },
      { state: "waiting_resume", count: 1 },
      { state: "succeeded", count: 2 },
      { state: "rejected", count: 1 },
      { state: "failed", count: 1 },
    ]);
    expect(response.body.execution.taskOutcomes).toEqual([
      { outcome: "succeeded", count: 1 },
      { outcome: "failed", count: 1 },
      { outcome: "cancelled", count: 1 },
      { outcome: "timeout", count: 1 },
    ]);
    expect(response.body.tokens.coverage).toEqual({
      tasksWithUsage: 0,
      tasksSettled: 4,
      ratio: 0,
    });

    // 成功率四位小数：1/6 → 0.1667；2/3 → 0.6667。
    const wfSix = uuidFrom(0x2001);
    await insertRun({
      workflowRefId: wfSix,
      workflowName: "Flow OneSixth",
      state: "done",
      outcome: "succeeded",
      createdAt: at(-5000),
      finishedAt: at(-1000),
    });
    for (let index = 0; index < 5; index += 1) {
      await insertRun({
        workflowRefId: wfSix,
        workflowName: "Flow OneSixth",
        state: "done",
        outcome: "failed",
        createdAt: at(-5000),
        finishedAt: at(-1000),
      });
    }
    const oneSixth = await stats(`?workflowId=${wfSix}`);
    expect(oneSixth.body.overview.runs.successRate).toBe(0.1667);
    expect(oneSixth.body.execution.byWorkflow[0].successRate).toBe(0.1667);

    // 无 done 运行：successRate 为 null；无已结算任务：覆盖率 ratio 为 null。
    const wfNone = uuidFrom(0x2002);
    const running = await insertRun({
      workflowRefId: wfNone,
      workflowName: "Flow NoDone",
      state: "running",
      outcome: null,
      createdAt: at(-5000),
    });
    await insertTask({
      instanceId: running.instanceId,
      runId: running.id,
      nodeId: "n1",
      state: "queued",
      outcome: null,
      createdAt: at(-4000),
    });
    const none = await stats(`?workflowId=${wfNone}`);
    expect(none.status).toBe(200);
    expect(none.body.overview.runs.total).toBe(1);
    expect(none.body.overview.runs.done).toBe(0);
    expect(none.body.overview.runs.successRate).toBeNull();
    expect(none.body.execution.byWorkflow).toHaveLength(1);
    expect(none.body.execution.byWorkflow[0]).toMatchObject({
      runs: 1,
      succeeded: 0,
      failed: 0,
      cancelled: 0,
      successRate: null,
    });
    expect(none.body.tokens.coverage).toEqual({
      tasksWithUsage: 0,
      tasksSettled: 0,
      ratio: null,
    });
    expect(none.body.tokens.byWorkflow[0]).toMatchObject({
      tasksWithUsage: 0,
      tasksSettled: 0,
    });
  });

  test("TC-STA-003 窗口闭区间边界（24h/7d/30d/all）与 UTC 小时/日桶零值补齐", async () => {
    setClock(0);
    // now = BASE；7d from = BASE - 7d；30d from = BASE - 30d。
    const atFrom30d = await insertRun({
      createdAt: at(-30 * DAY_MS),
      finishedAt: at(-29 * DAY_MS),
      state: "done",
    });
    const beforeFrom30d = await insertRun({
      createdAt: at(-30 * DAY_MS - 1),
      finishedAt: at(-29 * DAY_MS),
      state: "done",
    });
    const atFrom7d = await insertRun({ createdAt: at(-7 * DAY_MS), finishedAt: at(-6 * DAY_MS), state: "done" });
    const beforeFrom7d = await insertRun({
      createdAt: at(-7 * DAY_MS - 1),
      finishedAt: at(-6 * DAY_MS),
      state: "done",
    });
    const atNow = await insertRun({ createdAt: at(0), finishedAt: at(0), state: "done" });
    const future = await insertRun({
      createdAt: at(1),
      finishedAt: at(1),
      state: "done",
    });

    nowCalls = 0;
    const seven = await stats();
    expect(seven.status).toBe(200);
    expect(nowCalls).toBe(1);
    expect(seven.body.window).toEqual({
      range: "7d",
      from: at(-7 * DAY_MS),
      to: at(0),
      bucket: "day",
    });
    expect(seven.body.overview.runs.total).toBe(2);
    const sevenStarts = seven.body.execution.trend.map((item: any) => item.bucketStart);
    expect(sevenStarts).toEqual([
      "2026-04-03T00:00:00.000Z",
      "2026-04-04T00:00:00.000Z",
      "2026-04-05T00:00:00.000Z",
      "2026-04-06T00:00:00.000Z",
      "2026-04-07T00:00:00.000Z",
      "2026-04-08T00:00:00.000Z",
      "2026-04-09T00:00:00.000Z",
      "2026-04-10T00:00:00.000Z",
    ]);
    expect(seven.body.execution.trend.reduce((sum: number, item: any) => sum + item.runs, 0)).toBe(2);
    expect(seven.body.execution.trend[0].runs).toBe(1); // atFrom7d 位于 04-03 桶
    expect(seven.body.execution.trend.at(-1).runs).toBe(1); // atNow 位于 04-10 桶

    const thirty = await stats("?range=30d");
    expect(thirty.status).toBe(200);
    expect(thirty.body.window.from).toBe(at(-30 * DAY_MS));
    expect(thirty.body.overview.runs.total).toBe(4); // atFrom30d + beforeFrom7d + atFrom7d + atNow
    expect(thirty.body.window.bucket).toBe("day");
    expect(thirty.body.execution.trend[0].bucketStart).toBe("2026-03-11T00:00:00.000Z");
    expect(thirty.body.execution.trend.at(-1).bucketStart).toBe("2026-04-10T00:00:00.000Z");
    expect(thirty.body.execution.trend).toHaveLength(31);
    expect(thirty.body.execution.trend[0].runs).toBe(1); // atFrom30d 位于 03-11 桶；beforeFrom30d 被排除

    const hours = await stats("?range=24h");
    expect(hours.status).toBe(200);
    expect(hours.body.window).toEqual({
      range: "24h",
      from: at(-DAY_MS),
      to: at(0),
      bucket: "hour",
    });
    expect(hours.body.overview.runs.total).toBe(1); // 只有 atNow 在 24h 闭区间内
    expect(hours.body.execution.trend).toHaveLength(25);
    expect(hours.body.execution.trend[0].bucketStart).toBe("2026-04-09T12:00:00.000Z");
    expect(hours.body.execution.trend.at(-1).bucketStart).toBe("2026-04-10T12:00:00.000Z");
    expect(hours.body.execution.trend.at(-1).runs).toBe(1);

    const all = await stats("?range=all");
    expect(all.status).toBe(200);
    // all 的 from 为选中运行（<= to）最早 created_at；未来运行不计入。
    expect(all.body.window.from).toBe(at(-30 * DAY_MS - 1));
    expect(all.body.window.to).toBe(at(0));
    expect(all.body.overview.runs.total).toBe(5);
    const allStarts = all.body.execution.trend.map((item: any) => item.bucketStart);
    expect(allStarts[0]).toBe("2026-03-11T00:00:00.000Z");
    expect(allStarts.at(-1)).toBe("2026-04-10T00:00:00.000Z");
    expect(allStarts).toHaveLength(31);
    // 未来运行（created_at > to）不计入 any 窗口。
    expect(future.id).toBeDefined();
    expect(atFrom30d.id).toBeDefined();
    expect(beforeFrom30d.id).toBeDefined();
    expect(atFrom7d.id).toBeDefined();
    expect(beforeFrom7d.id).toBeDefined();
    expect(atNow.id).toBeDefined();
  });

  test("TC-STA-004 筛选/隐藏/归档运行纳入与冻结工作流/Harness 分组名称", async () => {
    const wfA = uuidFrom(0x4001);
    const wfB = uuidFrom(0x4002);
    const hA = uuidFrom(0x4101);
    const hB = uuidFrom(0x4102);
    await ctx.db.query(`insert into workflow (id, name, type) values ($1, '当前改名后的工作流', '研发')`, [wfA]);
    const r1 = await insertRun({
      workflowRefId: wfA,
      workflowName: "冻结流程 A",
      harnessRefId: hA,
      harnessName: "冻结 Harness A",
      state: "done",
      outcome: "succeeded",
      hidden: false,
      createdAt: at(-10_000),
      finishedAt: at(-5_000),
    });
    const r2 = await insertRun({
      workflowRefId: wfA,
      workflowName: "冻结流程 A",
      harnessRefId: hB,
      harnessName: "冻结 Harness B",
      state: "done",
      outcome: "failed",
      hidden: true,
      createdAt: at(-9_000),
      finishedAt: at(-4_000),
    });
    const r3 = await insertRun({
      workflowRefId: wfB,
      workflowName: "已删除工作流的冻结名",
      harnessRefId: hA,
      harnessName: "冻结 Harness A",
      state: "done",
      outcome: "succeeded",
      hidden: false,
      archiveState: "stored",
      createdAt: at(-8_000),
      finishedAt: at(-3_000),
    });

    const all = await stats("?range=7d");
    expect(all.status).toBe(200);
    expect(all.body.overview.runs.total).toBe(3);
    expect(all.body.overview.runs.succeeded).toBe(2);
    expect(all.body.overview.runs.failed).toBe(1);

    const byWfA = await stats(`?workflowId=${wfA}`);
    expect(byWfA.status).toBe(200);
    expect(byWfA.body.filters).toEqual({ workflowId: wfA, harnessId: null });
    expect(byWfA.body.overview.runs.total).toBe(2); // 含 hidden=true
    expect(byWfA.body.execution.byWorkflow).toHaveLength(1);
    expect(byWfA.body.execution.byWorkflow[0]).toMatchObject({
      workflowRefId: wfA,
      workflowName: "冻结流程 A", // 冻结名称，不取当前 workflow.name
      runs: 2,
      succeeded: 1,
      failed: 1,
      cancelled: 0,
      successRate: 0.5,
    });

    const byHA = await stats(`?harnessId=${hA}`);
    expect(byHA.status).toBe(200);
    expect(byHA.body.filters).toEqual({ workflowId: null, harnessId: hA });
    expect(byHA.body.overview.runs.total).toBe(2); // 含归档运行 r3
    expect(byHA.body.execution.byHarness).toHaveLength(1);
    expect(byHA.body.execution.byHarness[0]).toMatchObject({
      harnessRefId: hA,
      harnessName: "冻结 Harness A",
      runs: 2,
      succeeded: 2,
      failed: 0,
      successRate: 1,
    });

    const both = await stats(`?workflowId=${wfA}&harnessId=${hA}`);
    expect(both.status).toBe(200);
    expect(both.body.overview.runs.total).toBe(1);
    expect(both.body.overview.runs.succeeded).toBe(1);

    const byWfB = await stats(`?workflowId=${wfB}`);
    expect(byWfB.body.overview.runs.total).toBe(1);
    expect(byWfB.body.execution.byWorkflow[0]).toMatchObject({
      workflowRefId: wfB,
      workflowName: "已删除工作流的冻结名",
    });

    // hidden 与 archive_state 均不改变运行纳入。
    expect([r1.id, r2.id, r3.id]).toHaveLength(3);
  });

  test("TC-STA-005 专家冻结名称与 expertId=null：终态清空后仍按名称聚合且合并同专家运行", async () => {
    const wf = uuidFrom(0x5001);
    const expertId = uuidFrom(0x5100);
    await insertExpert(expertId, "Expert Frozen");
    // 终态运行：模拟 finishRun 清空 expert_id，仅保留冻结 expert_name。
    const done = await insertRun({
      workflowRefId: wf,
      workflowName: "Flow Expert",
      state: "done",
      outcome: "succeeded",
      createdAt: at(-20_000),
      finishedAt: at(-10_000),
    });
    await insertNode({
      runId: done.id,
      nodeId: "n1",
      nodeType: "agent",
      expertId: null,
      expertName: "Expert Frozen",
      state: "succeeded",
      dispatchedAt: at(-19_000),
      finishedAt: at(-12_000),
      createdAt: at(-20_000),
    });
    // 进行中运行：expert_id 尚在；同名专家应与终态运行合并为同一组。
    const active = await insertRun({
      workflowRefId: wf,
      workflowName: "Flow Expert",
      state: "running",
      createdAt: at(-8_000),
    });
    await insertNode({
      runId: active.id,
      nodeId: "n1",
      nodeType: "agent",
      expertId,
      expertName: "Expert Frozen",
      state: "dispatched",
      dispatchedAt: at(-7_000),
      finishedAt: null,
      createdAt: at(-8_000),
    });
    // confirm 节点无专家，不计入专家排行；但仍计入节点分布。
    await insertNode({
      runId: done.id,
      nodeId: "n-confirm",
      nodeType: "confirm",
      expertId: null,
      expertName: null,
      state: "succeeded",
      createdAt: at(-18_000),
      finishedAt: at(-13_000),
    });

    const response = await stats();
    expect(response.status).toBe(200);
    expect(response.body.execution.byExpert).toEqual([
      {
        expertId,
        expertName: "Expert Frozen",
        nodeExecutions: 2,
        succeeded: 1,
        failed: 0,
        rejected: 0,
        avgNodeDurationMs: 7000,
        tokensTotal: 0,
      },
    ]);
    expect(response.body.timing.byExpert).toEqual([
      {
        expertId,
        expertName: "Expert Frozen",
        nodeExecutions: 2,
        nodeDurationAvgMs: 7000,
        nodeDurationP50Ms: 7000,
        nodeDurationP90Ms: 7000,
      },
    ]);
    expect(response.body.execution.nodeStates.find((item: any) => item.state === "succeeded").count).toBe(2);
    expect(response.body.execution.nodeStates.find((item: any) => item.state === "dispatched").count).toBe(1);

    // 只有终态运行（expert_id 全部清空）时 expertId=null、expertName 仍保留。
    const onlyDone = await stats(`?workflowId=${wf}`);
    expect(onlyDone.body.execution.byExpert[0].expertId).toBe(expertId);
    await ctx.db.query(`update run_node set expert_id = null where run_id = $1`, [active.id]);
    await ctx.db.query(`delete from workflow_run where id = $1`, [active.id]);
    const finishedOnly = await stats(`?workflowId=${wf}`);
    expect(finishedOnly.body.execution.byExpert).toEqual([
      {
        expertId: null,
        expertName: "Expert Frozen",
        nodeExecutions: 1,
        succeeded: 1,
        failed: 0,
        rejected: 0,
        avgNodeDurationMs: 7000,
        tokensTotal: 0,
      },
    ]);
  });

  test("TC-STA-006 四类耗时复用 computeRunTiming、DurationStats 均值/nearest-rank 与趋势/分组", async () => {
    const wfA = uuidFrom(0x6001);
    const wfB = uuidFrom(0x6002);
    // R1：done succeeded；duration 100000，agent 30000，human 30000，other 40000。
    const r1 = await insertRun({
      workflowRefId: wfA,
      workflowName: "Workflow A",
      state: "done",
      outcome: "succeeded",
      createdAt: at(-200_000),
      finishedAt: at(-100_000),
    });
    const t1 = await insertTask({
      instanceId: r1.instanceId,
      runId: r1.id,
      nodeId: "n1",
      state: "done",
      outcome: "succeeded",
      createdAt: at(-190_000),
      dispatchedAt: at(-190_000),
      finishedAt: at(-160_000),
    });
    await insertAttempt({ taskId: t1, dispatchedAt: at(-190_000), settledAt: at(-160_000), outcome: "succeeded" });
    await insertNode({
      runId: r1.id,
      nodeId: "n1",
      nodeType: "agent",
      expertName: "Expert Timing",
      state: "succeeded",
      taskId: t1,
      createdAt: at(-200_000),
      dispatchedAt: at(-190_000),
      finishedAt: at(-160_000),
    });
    await insertNode({
      runId: r1.id,
      nodeId: "n2",
      nodeType: "confirm",
      state: "succeeded",
      createdAt: at(-160_000),
      finishedAt: at(-130_000),
    });

    // R2：done failed；duration 40000，agent 20000，human 0，other 20000。
    const r2 = await insertRun({
      workflowRefId: wfA,
      workflowName: "Workflow A",
      state: "done",
      outcome: "failed",
      createdAt: at(-50_000),
      finishedAt: at(-10_000),
    });
    const t2 = await insertTask({
      instanceId: r2.instanceId,
      runId: r2.id,
      nodeId: "n1",
      state: "done",
      outcome: "failed",
      createdAt: at(-40_000),
      dispatchedAt: at(-40_000),
      finishedAt: at(-20_000),
    });
    await insertAttempt({ taskId: t2, dispatchedAt: at(-40_000), settledAt: at(-20_000), outcome: "failed" });
    await insertNode({
      runId: r2.id,
      nodeId: "n1",
      nodeType: "agent",
      expertName: "Expert Timing",
      state: "failed",
      taskId: t2,
      createdAt: at(-50_000),
      dispatchedAt: at(-40_000),
      finishedAt: at(-20_000),
    });

    // R3：done cancelled；无执行证据 → agentRun=0，human=0，duration 20000，other 20000。
    const r3 = await insertRun({
      workflowRefId: wfB,
      workflowName: "Workflow B",
      state: "done",
      outcome: "cancelled",
      createdAt: at(-30_000),
      finishedAt: at(-10_000),
    });
    // R4：running；now=BASE；duration 15000，agent 10000，human 0，other 5000。
    const r4 = await insertRun({
      workflowRefId: wfB,
      workflowName: "Workflow B",
      state: "running",
      createdAt: at(-15_000),
    });
    const t4 = await insertTask({
      instanceId: r4.instanceId,
      runId: r4.id,
      nodeId: "n1",
      state: "dispatched",
      outcome: null,
      createdAt: at(-15_000),
      dispatchedAt: at(-10_000),
    });
    await insertAttempt({ taskId: t4, dispatchedAt: at(-10_000), settledAt: null, outcome: null });
    await insertNode({
      runId: r4.id,
      nodeId: "n1",
      nodeType: "agent",
      expertName: "Expert Two",
      state: "dispatched",
      taskId: t4,
      createdAt: at(-15_000),
      dispatchedAt: at(-10_000),
    });

    const response = await stats();
    expect(response.status).toBe(200);
    expect(response.body.overview.runs).toMatchObject({
      total: 4,
      running: 1,
      done: 3,
      succeeded: 1,
      failed: 1,
      cancelled: 1,
      successRate: 0.3333,
    });
    expect(response.body.overview.timing).toEqual({
      durationMs: { avg: 43750, p50: 20000, p90: 100000, samples: 4 },
      agentRunMs: { avg: 15000, p50: 10000, p90: 30000, samples: 4 },
      humanWaitMs: { avg: 7500, p50: 0, p90: 30000, samples: 4 },
      otherWaitMs: { avg: 21250, p50: 20000, p90: 40000, samples: 4 },
    });
    expect(response.body.timing.nodeDurationMs).toEqual({
      avg: 25000,
      p50: 20000,
      p90: 30000,
      samples: 2,
    });
    expect(response.body.timing.taskDurationMs).toEqual({
      avg: 25000,
      p50: 20000,
      p90: 30000,
      samples: 2,
    });

    // 所有 run 均创建在 2026-04-10 UTC 日桶：趋势汇总应一致。
    const lastExec = response.body.execution.trend.at(-1);
    expect(lastExec).toMatchObject({
      bucketStart: "2026-04-10T00:00:00.000Z",
      runs: 4,
      succeeded: 1,
      failed: 1,
      cancelled: 1,
      nodes: 4,
      tasks: 3,
    });
    const lastTiming = response.body.timing.trend.at(-1);
    expect(lastTiming).toEqual({
      bucketStart: "2026-04-10T00:00:00.000Z",
      durationAvgMs: 43750,
      agentRunAvgMs: 15000,
      humanWaitAvgMs: 7500,
      otherWaitAvgMs: 21250,
      nodeDurationAvgMs: 25000,
      taskDurationAvgMs: 25000,
    });
    expect(response.body.timing.trend[0]).toMatchObject({
      durationAvgMs: null,
      agentRunAvgMs: null,
      humanWaitAvgMs: null,
      otherWaitAvgMs: null,
      nodeDurationAvgMs: null,
      taskDurationAvgMs: null,
    });

    expect(response.body.execution.byWorkflow).toEqual([
      {
        workflowRefId: wfA,
        workflowName: "Workflow A",
        runs: 2,
        succeeded: 1,
        failed: 1,
        cancelled: 0,
        successRate: 0.5,
        avgDurationMs: 70000,
        tokensTotal: 0,
      },
      {
        workflowRefId: wfB,
        workflowName: "Workflow B",
        runs: 2,
        succeeded: 0,
        failed: 0,
        cancelled: 1,
        successRate: 0,
        avgDurationMs: 17500,
        tokensTotal: 0,
      },
    ]);
    expect(response.body.timing.byWorkflow).toEqual([
      {
        workflowRefId: wfA,
        workflowName: "Workflow A",
        runs: 2,
        durationAvgMs: 70000,
        durationP50Ms: 40000,
        durationP90Ms: 100000,
        agentRunAvgMs: 25000,
        humanWaitAvgMs: 15000,
        otherWaitAvgMs: 30000,
      },
      {
        workflowRefId: wfB,
        workflowName: "Workflow B",
        runs: 2,
        durationAvgMs: 17500,
        durationP50Ms: 15000,
        durationP90Ms: 20000,
        agentRunAvgMs: 5000,
        humanWaitAvgMs: 0,
        otherWaitAvgMs: 12500,
      },
    ]);
    expect(response.body.execution.byExpert).toEqual([
      {
        expertId: null,
        expertName: "Expert Timing",
        nodeExecutions: 2,
        succeeded: 1,
        failed: 1,
        rejected: 0,
        avgNodeDurationMs: 25000,
        tokensTotal: 0,
      },
      {
        expertId: null,
        expertName: "Expert Two",
        nodeExecutions: 1,
        succeeded: 0,
        failed: 0,
        rejected: 0,
        avgNodeDurationMs: null,
        tokensTotal: 0,
      },
    ]);
    expect(response.body.timing.byExpert).toEqual([
      {
        expertId: null,
        expertName: "Expert Timing",
        nodeExecutions: 2,
        nodeDurationAvgMs: 25000,
        nodeDurationP50Ms: 20000,
        nodeDurationP90Ms: 30000,
      },
      {
        expertId: null,
        expertName: "Expert Two",
        nodeExecutions: 1,
        nodeDurationAvgMs: null,
        nodeDurationP50Ms: null,
        nodeDurationP90Ms: null,
      },
    ]);
    expect([r1.id, r2.id, r3.id, r4.id]).toHaveLength(4);
  });

  test("TC-STA-007 节点/任务执行耗时：缺端点排除、时间倒挂下限 0 与 nearest-rank 分位", async () => {
    const run = await insertRun({
      state: "done",
      outcome: "succeeded",
      createdAt: at(-100_000),
      finishedAt: at(0),
    });
    await insertNode({
      runId: run.id,
      nodeId: "n1",
      state: "succeeded",
      dispatchedAt: at(-90_000),
      finishedAt: at(-80_000),
      createdAt: at(-100_000),
    });
    await insertNode({
      runId: run.id,
      nodeId: "n2",
      state: "succeeded",
      dispatchedAt: null,
      finishedAt: at(-80_000),
      createdAt: at(-100_000),
    });
    await insertNode({
      runId: run.id,
      nodeId: "n3",
      state: "succeeded",
      dispatchedAt: at(-90_000),
      finishedAt: null,
      createdAt: at(-100_000),
    });
    await insertNode({
      runId: run.id,
      nodeId: "n4",
      state: "succeeded",
      dispatchedAt: at(-70_000),
      finishedAt: at(-80_000), // 倒挂 → clamp 0
      createdAt: at(-100_000),
    });
    await insertNode({
      runId: run.id,
      nodeId: "n5",
      state: "succeeded",
      dispatchedAt: at(-60_000),
      finishedAt: at(-30_000),
      createdAt: at(-100_000),
    });

    await insertTask({
      instanceId: run.instanceId,
      runId: run.id,
      nodeId: "n1",
      state: "done",
      outcome: "succeeded",
      dispatchedAt: at(-90_000),
      finishedAt: at(-80_000),
      createdAt: at(-100_000),
    });
    await insertTask({
      instanceId: run.instanceId,
      runId: run.id,
      nodeId: "n2",
      state: "done",
      outcome: "succeeded",
      dispatchedAt: null,
      finishedAt: at(-80_000),
      createdAt: at(-100_000),
    });
    await insertTask({
      instanceId: run.instanceId,
      runId: run.id,
      nodeId: "n3",
      state: "done",
      outcome: "succeeded",
      dispatchedAt: at(-90_000),
      finishedAt: null,
      createdAt: at(-100_000),
    });
    await insertTask({
      instanceId: run.instanceId,
      runId: run.id,
      nodeId: "n4",
      state: "done",
      outcome: "succeeded",
      dispatchedAt: at(-70_000),
      finishedAt: at(-80_000),
      createdAt: at(-100_000),
    });
    await insertTask({
      instanceId: run.instanceId,
      runId: run.id,
      nodeId: "n5",
      state: "done",
      outcome: "succeeded",
      dispatchedAt: at(-60_000),
      finishedAt: at(-30_000),
      createdAt: at(-100_000),
    });
    await insertTask({
      instanceId: run.instanceId,
      runId: run.id,
      nodeId: "n6",
      state: "queued",
      outcome: null,
      createdAt: at(-100_000),
    });

    const response = await stats();
    expect(response.status).toBe(200);
    // 样本 [10000, 0, 30000]：avg=round(40000/3)=13333；p50=第 2 个=10000；p90=第 3 个=30000。
    expect(response.body.timing.nodeDurationMs).toEqual({
      avg: 13333,
      p50: 10000,
      p90: 30000,
      samples: 3,
    });
    expect(response.body.timing.taskDurationMs).toEqual({
      avg: 13333,
      p50: 10000,
      p90: 30000,
      samples: 3,
    });
    expect(response.body.tokens.coverage).toEqual({
      tasksWithUsage: 0,
      tasksSettled: 5,
      ratio: 0,
    });
  });

  test("TC-STA-008 token 汇总/多 attempt/覆盖率/collectedSince/趋势/分组覆盖与专家归属", async () => {
    const wfA = uuidFrom(0x8001);
    const wfB = uuidFrom(0x8002);
    const wfC = uuidFrom(0x8003);
    const hA = uuidFrom(0x8101);
    const hB = uuidFrom(0x8102);
    const hC = uuidFrom(0x8103);

    // R1：Flow A / Harness A，3 个已结算任务（2 个有采集）+ 1 个排队任务。
    const r1 = await insertRun({
      workflowRefId: wfA,
      workflowName: "Flow A",
      harnessRefId: hA,
      harnessName: "Harness A",
      createdAt: at(-3_600_000),
      finishedAt: at(-3_500_000),
      state: "done",
      outcome: "succeeded",
    });
    const t1 = await insertTask({
      instanceId: r1.instanceId,
      runId: r1.id,
      nodeId: "n1",
      state: "done",
      outcome: "succeeded",
      createdAt: at(-3_590_000),
      dispatchedAt: at(-3_590_000),
      finishedAt: at(-3_590_000),
    });
    const t2 = await insertTask({
      instanceId: r1.instanceId,
      runId: r1.id,
      nodeId: "n2",
      state: "done",
      outcome: "succeeded",
      createdAt: at(-3_590_000),
      finishedAt: at(-3_590_000),
    });
    const t3 = await insertTask({
      instanceId: r1.instanceId,
      runId: r1.id,
      nodeId: "n2",
      state: "done",
      outcome: "failed",
      createdAt: at(-3_590_000),
      finishedAt: at(-3_598_000),
    });
    await insertTask({
      instanceId: r1.instanceId,
      runId: r1.id,
      nodeId: "n1",
      state: "queued",
      outcome: null,
      createdAt: at(-3_590_000),
    });
    await insertNode({
      runId: r1.id,
      nodeId: "n1",
      expertName: "Expert A",
      state: "succeeded",
      taskId: t1,
      createdAt: at(-3_600_000),
      finishedAt: at(-3_590_000),
    });
    await insertNode({
      runId: r1.id,
      nodeId: "n2",
      expertName: "Expert A",
      state: "succeeded",
      taskId: t3,
      createdAt: at(-3_600_000),
      finishedAt: at(-3_598_000),
    });
    // t1 多 attempt：两次采集行累加（10/5/2/3→20；7/3/1/1→12 => 17/8/3/4→32）。
    await insertAttempt({
      taskId: t1,
      attempt: 1,
      dispatchedAt: at(-3_590_000),
      settledAt: at(-3_589_000),
      outcome: "succeeded",
    });
    await insertUsage({
      taskId: t1,
      attempt: 1,
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 2,
      cacheWriteTokens: 3,
      totalTokens: 20,
      dispatchedAt: at(-3_590_000),
      settledAt: at(-3_589_000),
    });
    await insertUsage({
      taskId: t1,
      attempt: 2,
      inputTokens: 7,
      outputTokens: 3,
      cacheReadTokens: 1,
      cacheWriteTokens: 1,
      totalTokens: 12,
      dispatchedAt: at(-3_589_000),
      settledAt: at(-3_588_000),
    });
    // t3 部分字段：仅 inputTokens=5（缺省分量按 0、total 由分量补齐=5）。
    await insertUsage({
      taskId: t3,
      inputTokens: 5,
      outputTokens: 0,
      dispatchedAt: at(-3_598_000),
      settledAt: at(-3_597_000),
    });

    // R2：Flow B / Harness B，2 个已结算任务（1 个有采集），创建于 04-08。
    const r2 = await insertRun({
      workflowRefId: wfB,
      workflowName: "Flow B",
      harnessRefId: hB,
      harnessName: "Harness B",
      createdAt: at(-2 * DAY_MS),
      finishedAt: at(-2 * DAY_MS + 10_000),
      state: "done",
      outcome: "succeeded",
    });
    const t5 = await insertTask({
      instanceId: r2.instanceId,
      runId: r2.id,
      nodeId: "n1",
      state: "done",
      outcome: "succeeded",
      createdAt: at(-2 * DAY_MS),
      finishedAt: at(-2 * DAY_MS + 1000),
    });
    const t6 = await insertTask({
      instanceId: r2.instanceId,
      runId: r2.id,
      nodeId: "n1",
      state: "done",
      outcome: "succeeded",
      createdAt: at(-2 * DAY_MS),
      finishedAt: at(-2 * DAY_MS + 1000),
    });
    await insertNode({
      runId: r2.id,
      nodeId: "n1",
      expertName: "Expert B",
      state: "succeeded",
      taskId: t5,
      createdAt: at(-2 * DAY_MS),
      finishedAt: at(-2 * DAY_MS + 1000),
    });
    await insertUsage({
      taskId: t5,
      inputTokens: 100,
      outputTokens: 100,
      dispatchedAt: at(-2 * DAY_MS),
      settledAt: at(-2 * DAY_MS + 1000),
    });

    // R3：Flow C / Harness C，任务节点无 run_node 归属：用量计入总量与工作流分组，不强制分配给专家。
    const r3 = await insertRun({
      workflowRefId: wfC,
      workflowName: "Flow C",
      harnessRefId: hC,
      harnessName: "Harness C",
      createdAt: at(-3 * DAY_MS),
      finishedAt: at(-3 * DAY_MS + 10_000),
      state: "done",
      outcome: "succeeded",
    });
    const t7 = await insertTask({
      instanceId: r3.instanceId,
      runId: r3.id,
      nodeId: "ghost",
      state: "done",
      outcome: "succeeded",
      createdAt: at(-3 * DAY_MS),
      finishedAt: at(-3 * DAY_MS + 1000),
    });
    await insertUsage({
      taskId: t7,
      inputTokens: 9,
      outputTokens: 0,
      dispatchedAt: at(-3 * DAY_MS),
      settledAt: at(-3 * DAY_MS + 1000),
    });

    const response = await stats();
    expect(response.status).toBe(200);
    expect(response.body.tokens).toMatchObject({
      inputTokens: 131,
      outputTokens: 108,
      cacheReadTokens: 3,
      cacheWriteTokens: 4,
      totalTokens: 246,
      coverage: { tasksWithUsage: 4, tasksSettled: 6, ratio: 0.6667 },
      collectedSince: at(-3 * DAY_MS + 1000),
    });
    // 趋势按所属运行 created_at 的 UTC 日桶归属；零值补齐。
    const trendByStart = new Map(
      response.body.tokens.trend.map((item: any) => [item.bucketStart, item]),
    );
    expect(trendByStart.get("2026-04-07T00:00:00.000Z")).toMatchObject({
      inputTokens: 9,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 9,
    });
    expect(trendByStart.get("2026-04-08T00:00:00.000Z")).toMatchObject({
      inputTokens: 100,
      outputTokens: 100,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 200,
    });
    expect(trendByStart.get("2026-04-10T00:00:00.000Z")).toMatchObject({
      inputTokens: 22,
      outputTokens: 8,
      cacheReadTokens: 3,
      cacheWriteTokens: 4,
      totalTokens: 37,
    });
    expect(trendByStart.get("2026-04-09T00:00:00.000Z")).toMatchObject({
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 0,
    });

    expect(response.body.tokens.byWorkflow).toEqual([
      {
        workflowRefId: wfA,
        workflowName: "Flow A",
        inputTokens: 22,
        outputTokens: 8,
        cacheReadTokens: 3,
        totalTokens: 37,
        tasksWithUsage: 2,
        tasksSettled: 3,
      },
      {
        workflowRefId: wfB,
        workflowName: "Flow B",
        inputTokens: 100,
        outputTokens: 100,
        cacheReadTokens: 0,
        totalTokens: 200,
        tasksWithUsage: 1,
        tasksSettled: 2,
      },
      {
        workflowRefId: wfC,
        workflowName: "Flow C",
        inputTokens: 9,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 9,
        tasksWithUsage: 1,
        tasksSettled: 1,
      },
    ]);
    expect(response.body.tokens.byHarness).toEqual([
      {
        harnessRefId: hA,
        harnessName: "Harness A",
        inputTokens: 22,
        outputTokens: 8,
        cacheReadTokens: 3,
        totalTokens: 37,
        tasksWithUsage: 2,
        tasksSettled: 3,
      },
      {
        harnessRefId: hB,
        harnessName: "Harness B",
        inputTokens: 100,
        outputTokens: 100,
        cacheReadTokens: 0,
        totalTokens: 200,
        tasksWithUsage: 1,
        tasksSettled: 2,
      },
      {
        harnessRefId: hC,
        harnessName: "Harness C",
        inputTokens: 9,
        outputTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 9,
        tasksWithUsage: 1,
        tasksSettled: 1,
      },
    ]);
    expect(response.body.tokens.byExpert).toEqual([
      {
        expertId: null,
        expertName: "Expert A",
        inputTokens: 22,
        outputTokens: 8,
        cacheReadTokens: 3,
        totalTokens: 37,
        tasksWithUsage: 2,
        tasksSettled: 3,
      },
      {
        expertId: null,
        expertName: "Expert B",
        inputTokens: 100,
        outputTokens: 100,
        cacheReadTokens: 0,
        totalTokens: 200,
        tasksWithUsage: 1,
        tasksSettled: 2,
      },
    ]);
    // execution.byExpert tokensTotal 与 tokens.byExpert 求和一致；未归属任务的 9 计入总量差额。
    expect(response.body.execution.byExpert.map((row: any) => row.tokensTotal)).toEqual([37, 200]);
    const expertTotal = response.body.tokens.byExpert.reduce(
      (sum: number, row: any) => sum + row.totalTokens,
      0,
    );
    expect(expertTotal).toBe(237);
    expect(response.body.tokens.totalTokens - expertTotal).toBe(9);
    expect(response.body.execution.byWorkflow.map((row: any) => row.tokensTotal)).toEqual([37, 200, 9]);

    // collectedSince 为全库口径，不随 workflowId 过滤变化；覆盖与 token 汇总随过滤收敛。
    const filtered = await stats(`?workflowId=${wfA}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.tokens.totalTokens).toBe(37);
    expect(filtered.body.tokens.coverage).toEqual({
      tasksWithUsage: 2,
      tasksSettled: 3,
      ratio: 0.6667,
    });
    expect(filtered.body.tokens.collectedSince).toBe(at(-3 * DAY_MS + 1000));
  });

  test("TC-STA-009 资产与调度为当前全库快照，不受窗口/筛选/隐藏影响", async () => {
    const wf = uuidFrom(0x9001);
    const harnessId = uuidFrom(0x9101);
    const expertId = uuidFrom(0x9102);
    await ctx.db.query(
      `insert into workflow (id, name, type) values ($1, '资产流程', '研发')`,
      [wf],
    );
    await ctx.db.query(
      `insert into workflow (id, name, type) values ($1, '资产流程2', '研发')`,
      [uuidFrom(0x9002)],
    );
    await insertExpert(expertId, "Enabled Expert", true);
    await insertExpert(uuidFrom(0x9103), "Disabled Expert", false);
    await insertExpert(uuidFrom(0x9104), "Another Expert", true);
    await ctx.db.query(
      `insert into skill (id, name, category_code, description, package_key, version, enabled, slug)
       values ($1, 'Skill One', 'coding', '技能一', 'pkg-skill-one', 'v1.0', true, 'skill-one')`,
      [uuidFrom(0x9201)],
    );
    await ctx.db.query(
      `insert into skill (id, name, category_code, description, package_key, version, enabled, slug)
       values ($1, 'Skill Two', 'coding', '技能二', 'pkg-skill-two', 'v1.0', false, 'skill-two')`,
      [uuidFrom(0x9202)],
    );
    const harnessRows: Array<{ id: string; health: string; enabled: boolean }> = [
      { id: harnessId, health: "online", enabled: true },
      { id: uuidFrom(0x9105), health: "offline", enabled: false },
      { id: uuidFrom(0x9106), health: "overloaded", enabled: true },
      { id: uuidFrom(0x9107), health: "unknown", enabled: false },
    ];
    for (const row of harnessRows) {
      await ctx.db.query(
        `insert into harness
           (id, name, kind, address, access_mode, concurrency_max, queue_policy, enabled, health)
         values ($1, $2, 'container', '127.0.0.1:7800', 'agent', 4, 'fifo', $3, $4)`,
        [row.id, `Harness ${row.id.slice(-4)}`, row.enabled, row.health],
      );
    }
    await ctx.db.query(
      `insert into tool (id, name, kind, invocation, harness_id, timeout_ms, status)
       values ($1, 'Tool Available', 'cli', 'run', $2, 30000, 'available')`,
      [uuidFrom(0x9301), harnessId],
    );
    await ctx.db.query(
      `insert into tool (id, name, kind, invocation, harness_id, timeout_ms, status)
       values ($1, 'Tool Unverified', 'cli', 'run', $2, 30000, 'unverified')`,
      [uuidFrom(0x9302), harnessId],
    );
    await ctx.db.query(
      `insert into trigger_definition (id, name, type, config, enabled, next_fire_at)
       values ($1, 'Trigger On', 'timer', '{}'::jsonb, true, $2::timestamptz)`,
      [uuidFrom(0x9401), at(60_000)],
    );
    await ctx.db.query(
      `insert into trigger_definition (id, name, type, config, enabled, next_fire_at)
       values ($1, 'Trigger Off', 'timer', '{}'::jsonb, false, null)`,
      [uuidFrom(0x9402)],
    );
    await ctx.db.query(
      `insert into predefined_task (id, name, workflow_id, harness_id, workspace_path, intent_template)
       values ($1, 'Predefined One', $2, $3, '/work/predefined', '执行')`,
      [uuidFrom(0x9501), wf, harnessId],
    );
    await ctx.db.query(
      `insert into workspace (id, client_id, name, path) values ($1, 'client-asset', '工作区', '/work/ws')`,
      [uuidFrom(0x9601)],
    );

    // 当前调度快照：4 类活动运行 + done + 一个 40 天前的 running（不受 24h 窗口影响）。
    const rQueued = await insertRun({ state: "queued", createdAt: at(-1000) });
    const rRunning = await insertRun({ state: "running", createdAt: at(-1000) });
    await insertRun({ state: "waiting_confirm", createdAt: at(-1000) });
    await insertRun({ state: "waiting_resume", createdAt: at(-1000) });
    await insertRun({ state: "done", outcome: "succeeded", createdAt: at(-1000), finishedAt: at(-500) });
    await insertRun({ state: "running", createdAt: at(-40 * DAY_MS) });

    // 任务快照：2 queued + 1 dispatched + 1 done。
    const taskInstance = rQueued.instanceId;
    await insertTask({ instanceId: taskInstance, runId: rQueued.id, nodeId: "n1", state: "queued", outcome: null });
    await insertTask({ instanceId: taskInstance, runId: rQueued.id, nodeId: "n2", state: "queued", outcome: null });
    await insertTask({
      instanceId: taskInstance,
      runId: rRunning.id,
      nodeId: "n1",
      state: "dispatched",
      outcome: null,
      dispatchedAt: at(-500),
    });
    await insertTask({ instanceId: taskInstance, state: "done", outcome: "succeeded" });

    const expectedAssets = {
      workflows: 2,
      experts: { total: 3, enabled: 2 },
      skills: { total: 2, enabled: 1 },
      harnesses: { total: 4, enabled: 2, health: { online: 1, offline: 1, overloaded: 1, unknown: 1 } },
      tools: { total: 2, available: 1 },
      triggers: { total: 2, enabled: 1 },
      predefinedTasks: 1,
      workspaces: 1,
    };
    const expectedSchedule = {
      activeRuns: { queued: 1, running: 2, waitingConfirm: 1, waitingResume: 1 },
      pendingConfirmRuns: 1,
      queuedTasks: 2,
      runningTasks: 1,
    };

    const day24 = await stats("?range=24h");
    expect(day24.status).toBe(200);
    expect(day24.body.overview.runs.total).toBe(5); // 40 天前的 running 不在 24h 窗口
    expect(day24.body.overview.runs.running).toBe(1);
    expect(day24.body.assets).toEqual(expectedAssets);
    expect(day24.body.schedule).toEqual(expectedSchedule);

    const unknown = await stats(`?workflowId=${uuidFrom(0x9999)}&harnessId=${uuidFrom(0x9998)}`);
    expect(unknown.status).toBe(200);
    expect(unknown.body.overview.runs.total).toBe(0);
    expect(unknown.body.assets).toEqual(expectedAssets);
    expect(unknown.body.schedule).toEqual(expectedSchedule);
  });

  test("TC-STA-010 Top 10 稳定排序：主计数降序、名称升序、ID 升序，各区块顺序一致", async () => {
    // 12 组计数分布：3,2,2,2,1×8；计数 1 中前 6 进入 Top 10，其余 2 被截断。
    const counts = [3, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1];
    const workflowGroups = [
      { id: uuidFrom(10_000), name: "Zeta" },
      { id: uuidFrom(10_001), name: "Alpha-Two" },
      { id: uuidFrom(10_002), name: "Alpha-One" },
      { id: uuidFrom(10_009), name: "Shared" },
      { id: uuidFrom(10_099), name: "Beta" }, // 与下一项同名，ID 较大
      { id: uuidFrom(10_050), name: "Beta" }, // ID 较小
      { id: uuidFrom(10_003), name: "Delta" },
      { id: uuidFrom(10_004), name: "Epsilon" },
      { id: uuidFrom(10_005), name: "Gamma" },
      { id: uuidFrom(10_006), name: "Omega" },
      { id: uuidFrom(10_007), name: "Theta" },
      { id: uuidFrom(10_008), name: "Zulu" },
    ];
    const harnessGroups = [
      { id: uuidFrom(11_000), name: "Zulu-H" },
      { id: uuidFrom(11_001), name: "B-Two" },
      { id: uuidFrom(11_002), name: "B-One" },
      { id: uuidFrom(11_009), name: "Same-H" },
      { id: uuidFrom(11_099), name: "A-H" },
      { id: uuidFrom(11_050), name: "A-H" },
      { id: uuidFrom(11_003), name: "C-H" },
      { id: uuidFrom(11_004), name: "D-H" },
      { id: uuidFrom(11_005), name: "E-H" },
      { id: uuidFrom(11_006), name: "F-H" },
      { id: uuidFrom(11_007), name: "G-H" },
      { id: uuidFrom(11_008), name: "H-H" },
    ];
    const expertGroups = [
      { id: uuidFrom(12_000), name: "Zulu-E" },
      { id: uuidFrom(12_001), name: "E-Two" },
      { id: uuidFrom(12_002), name: "E-One" },
      { id: uuidFrom(12_003), name: "Same-E" },
      { id: uuidFrom(12_004), name: "A-E" },
      { id: uuidFrom(12_005), name: "C-E" },
      { id: uuidFrom(12_006), name: "D-E" },
      { id: uuidFrom(12_007), name: "F-E" },
      { id: uuidFrom(12_008), name: "G-E" },
      { id: uuidFrom(12_009), name: "H-E" },
      { id: uuidFrom(12_010), name: "I-E" },
      { id: uuidFrom(12_011), name: "J-E" },
    ];
    for (const expert of expertGroups) {
      await insertExpert(expert.id, expert.name);
    }
    const remainingWorkflow = [...counts];
    const remainingHarness = [...counts];
    const remainingExpert = [...counts];
    const takeNext = (remaining: number[]): number => {
      const index = remaining.findIndex((count) => count > 0);
      remaining[index] = (remaining[index] ?? 0) - 1;
      return index;
    };
    for (let runIndex = 0; runIndex < 17; runIndex += 1) {
      const wfIndex = takeNext(remainingWorkflow);
      const hIndex = takeNext(remainingHarness);
      const eIndex = takeNext(remainingExpert);
      const wf = workflowGroups[wfIndex]!;
      const hn = harnessGroups[hIndex]!;
      const ex = expertGroups[eIndex]!;
      const run = await insertRun({
        workflowRefId: wf.id,
        workflowName: wf.name,
        harnessRefId: hn.id,
        harnessName: hn.name,
        state: "done",
        outcome: "succeeded",
        createdAt: at(-20_000 + runIndex * 100),
        finishedAt: at(-19_000 + runIndex * 100),
      });
      await insertNode({
        runId: run.id,
        nodeId: "n1",
        nodeType: "agent",
        expertId: ex.id,
        expertName: ex.name,
        state: "succeeded",
        createdAt: at(-20_000 + runIndex * 100),
      });
    }

    const response = await stats();
    expect(response.status).toBe(200);
    const expectedWorkflow = [
      { name: "Zeta", id: workflowGroups[0]!.id },
      { name: "Alpha-One", id: workflowGroups[2]!.id },
      { name: "Alpha-Two", id: workflowGroups[1]!.id },
      { name: "Shared", id: workflowGroups[3]!.id },
      { name: "Beta", id: workflowGroups[5]!.id },
      { name: "Beta", id: workflowGroups[4]!.id },
      { name: "Delta", id: workflowGroups[6]!.id },
      { name: "Epsilon", id: workflowGroups[7]!.id },
      { name: "Gamma", id: workflowGroups[8]!.id },
      { name: "Omega", id: workflowGroups[9]!.id },
    ];
    const expectedHarness = [
      { name: "Zulu-H", id: harnessGroups[0]!.id },
      { name: "B-One", id: harnessGroups[2]!.id },
      { name: "B-Two", id: harnessGroups[1]!.id },
      { name: "Same-H", id: harnessGroups[3]!.id },
      { name: "A-H", id: harnessGroups[5]!.id },
      { name: "A-H", id: harnessGroups[4]!.id },
      { name: "C-H", id: harnessGroups[6]!.id },
      { name: "D-H", id: harnessGroups[7]!.id },
      { name: "E-H", id: harnessGroups[8]!.id },
      { name: "F-H", id: harnessGroups[9]!.id },
    ];
    const expectedExpert = [
      { name: "Zulu-E", id: expertGroups[0]!.id },
      { name: "E-One", id: expertGroups[2]!.id },
      { name: "E-Two", id: expertGroups[1]!.id },
      { name: "Same-E", id: expertGroups[3]!.id },
      { name: "A-E", id: expertGroups[4]!.id },
      { name: "C-E", id: expertGroups[5]!.id },
      { name: "D-E", id: expertGroups[6]!.id },
      { name: "F-E", id: expertGroups[7]!.id },
      { name: "G-E", id: expertGroups[8]!.id },
      { name: "H-E", id: expertGroups[9]!.id },
    ];

    for (const rows of [
      response.body.execution.byWorkflow,
      response.body.timing.byWorkflow,
      response.body.tokens.byWorkflow,
    ]) {
      expect(rows).toHaveLength(10);
      expect(rows.map((row: any) => row.workflowName)).toEqual(expectedWorkflow.map((row) => row.name));
      expect(rows.map((row: any) => row.workflowRefId)).toEqual(expectedWorkflow.map((row) => row.id));
    }
    expect(response.body.execution.byWorkflow[0].runs).toBe(3);
    expect(response.body.execution.byWorkflow[1].runs).toBe(2);
    expect(response.body.execution.byWorkflow.map((row: any) => row.workflowName)).not.toContain("Theta");
    expect(response.body.execution.byWorkflow.map((row: any) => row.workflowName)).not.toContain("Zulu");

    for (const rows of [response.body.execution.byHarness, response.body.tokens.byHarness]) {
      expect(rows).toHaveLength(10);
      expect(rows.map((row: any) => row.harnessName)).toEqual(expectedHarness.map((row) => row.name));
      expect(rows.map((row: any) => row.harnessRefId)).toEqual(expectedHarness.map((row) => row.id));
    }
    expect(response.body.execution.byHarness.map((row: any) => row.harnessName)).not.toContain("G-H");

    for (const rows of [
      response.body.execution.byExpert,
      response.body.timing.byExpert,
      response.body.tokens.byExpert,
    ]) {
      expect(rows).toHaveLength(10);
      expect(rows.map((row: any) => row.expertName)).toEqual(expectedExpert.map((row) => row.name));
      expect(rows.map((row: any) => row.expertId)).toEqual(expectedExpert.map((row) => row.id));
    }
    expect(response.body.execution.byExpert[0].nodeExecutions).toBe(3);
    expect(response.body.execution.byExpert[1].nodeExecutions).toBe(2);
    expect(response.body.execution.byExpert.map((row: any) => row.expertName)).not.toContain("I-E");
    expect(response.body.execution.byExpert.map((row: any) => row.expertName)).not.toContain("J-E");
  });

  test("TC-STA-011 只读无写、查询数固定（1 个与多个运行同查询数，无 N+1）", async () => {
    const seedRun = async (offset: number) => {
      const run = await insertRun({
        workflowRefId: uuidFrom(0x11000 + offset),
        workflowName: `Flow ${offset}`,
        createdAt: at(-60_000 + offset),
        finishedAt: at(-50_000 + offset),
        state: "done",
        outcome: "succeeded",
      });
      const task = await insertTask({
        instanceId: run.instanceId,
        runId: run.id,
        nodeId: "n1",
        state: "done",
        outcome: "succeeded",
        createdAt: at(-60_000 + offset),
        finishedAt: at(-50_000 + offset),
      });
      await insertNode({
        runId: run.id,
        nodeId: "n1",
        expertName: "Expert RO",
        state: "succeeded",
        taskId: task,
        createdAt: at(-60_000 + offset),
        finishedAt: at(-50_000 + offset),
      });
      await insertUsage({
        taskId: task,
        inputTokens: 10,
        outputTokens: 5,
        dispatchedAt: at(-60_000 + offset),
        settledAt: at(-50_000 + offset),
      });
    };
    await seedRun(0);
    const tables = [
      "workflow_run",
      "run_node",
      "task",
      "task_attempt",
      "task_usage",
      "workflow",
      "expert",
      "harness",
      "skill",
      "tool",
      "trigger_definition",
      "predefined_task",
      "workspace",
    ];
    statements.length = 0;
    const one = await stats();
    expect(one.status).toBe(200);
    expect(one.body.overview.runs.total).toBe(1);
    const oneRunStatements = statements.length;
    expect(oneRunStatements).toBe(8);
    expect(statements.filter(isWriteStatement)).toEqual([]);

    for (let index = 1; index < 5; index += 1) {
      await seedRun(index);
    }
    statements.length = 0;
    const many = await stats();
    expect(many.status).toBe(200);
    expect(many.body.overview.runs.total).toBe(5);
    expect(statements.length).toBe(oneRunStatements);
    expect(statements.filter(isWriteStatement)).toEqual([]);

    const countsBefore = await Promise.all(
      tables.map(async (table) => {
        const row = await ctx.db.one<{ count: number }>(`select count(*)::int as count from ${table}`);
        return row?.count ?? 0;
      }),
    );
    const readOnly = await stats();
    expect(readOnly.status).toBe(200);
    const countsAfter = await Promise.all(
      tables.map(async (table) => {
        const row = await ctx.db.one<{ count: number }>(`select count(*)::int as count from ${table}`);
        return row?.count ?? 0;
      }),
    );
    expect(countsAfter).toEqual(countsBefore);
  });

  test("TC-STA-012 既有 API 与路由回归不受新端点影响", async () => {
    const health = await call(ctx.app, "GET", "/healthz");
    expect(health.status).toBe(200);
    expect(health.body.status).toBe("ok");
    const runs = await call(ctx.app, "GET", "/api/v1/runs?limit=10");
    expect(runs.status).toBe(200);
    expect(Array.isArray(runs.body.items)).toBe(true);
    expect(typeof runs.body.total).toBe("number");
    const missing = await call(ctx.app, "GET", `/api/v1/runs/${uuidFrom(0x12000)}`);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("run_not_found");
    const workflows = await call(ctx.app, "GET", "/api/v1/workflows?limit=10");
    expect(workflows.status).toBe(200);
    expect(Array.isArray(workflows.body.items)).toBe(true);
    const unknown = await call(ctx.app, "GET", "/api/v1/unknown");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("not_found");
  });

  test("TC-STA-030 参数校验（range/workflowId/harnessId）、重复取最后、非 GET 404 与未知 UUID 200 空聚合", async () => {
    await insertExpert(uuidFrom(0x30001), "Snapshot Expert");
    const validWf = uuidFrom(0x30002);
    const validHarness = uuidFrom(0x30003);
    const cases: Array<{ query: string; field: string }> = [
      { query: "?range=bad", field: "range" },
      { query: "?range=", field: "range" },
      { query: "?range=24H", field: "range" },
      { query: "?range=7d&range=bad", field: "range" },
      { query: "?workflowId=not-a-uuid", field: "workflowId" },
      { query: "?harnessId=not-a-uuid", field: "harnessId" },
      { query: `?workflowId=${validWf}&workflowId=bad`, field: "workflowId" },
    ];
    for (const item of cases) {
      const response = await stats(item.query);
      expect(response.status, item.query).toBe(400);
      expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
      expect(response.body.error.code).toBe("validation_error");
      expect(response.body.error.details.field).toBe(item.field);
    }

    // 重复参数取最后值；空串不筛选；未知查询参数忽略。
    const lastWins = await stats("?range=bad&range=30d");
    expect(lastWins.status).toBe(200);
    expect(lastWins.body.window.range).toBe("30d");
    const repeatedId = await stats(`?workflowId=bad&workflowId=${validWf}`);
    expect(repeatedId.status).toBe(200);
    expect(repeatedId.body.filters).toEqual({ workflowId: validWf, harnessId: null });
    const emptyFilters = await stats("?workflowId=&harnessId=");
    expect(emptyFilters.status).toBe(200);
    expect(emptyFilters.body.filters).toEqual({ workflowId: null, harnessId: null });
    const ignored = await stats(`?unknown=1&harnessId=&workflowId=${validWf}`);
    expect(ignored.status).toBe(200);
    expect(ignored.body.filters).toEqual({ workflowId: validWf, harnessId: null });

    // 非 GET 一律 404 not_found。
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await call(ctx.app, method, "/api/v1/stats/dashboard", { body: {} });
      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("not_found");
    }
    for (const path of ["/api/v1/stats", "/api/v1/stats/other", "/api/v1/stats/dashboard/extra"]) {
      const response = await call(ctx.app, "GET", path);
      expect(response.status, path).toBe(404);
      expect(response.body.error.code).toBe("not_found");
    }

    // 合法 UUID 无匹配数据：200 空聚合；assets/schedule 仍为全库快照。
    const unknownWf = uuidFrom(0x3ffff);
    const unknownHarness = uuidFrom(0x3fffe);
    const empty = await stats(`?workflowId=${unknownWf}&harnessId=${unknownHarness}`);
    expect(empty.status).toBe(200);
    expect(empty.body.filters).toEqual({ workflowId: unknownWf, harnessId: unknownHarness });
    expect(empty.body.window.range).toBe("7d");
    expect(empty.body.overview.runs.total).toBe(0);
    expect(empty.body.overview.runs.successRate).toBeNull();
    expect(empty.body.execution.byWorkflow).toEqual([]);
    expect(empty.body.execution.byHarness).toEqual([]);
    expect(empty.body.execution.byExpert).toEqual([]);
    expect(empty.body.timing.byWorkflow).toEqual([]);
    expect(empty.body.tokens.byWorkflow).toEqual([]);
    expect(empty.body.tokens.coverage).toEqual({ tasksWithUsage: 0, tasksSettled: 0, ratio: null });
    expect(empty.body.assets.experts.total).toBe(1);
    expect(empty.body.schedule.activeRuns).toEqual({
      queued: 0,
      running: 0,
      waitingConfirm: 0,
      waitingResume: 0,
    });
  });
});
