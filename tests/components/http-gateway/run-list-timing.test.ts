import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  createRunFixture,
  getRun,
  listRuns,
  nextTask,
  reportTask,
  uploadSessionLog,
} from "../../helpers/run.ts";
import { closeTestDb, getTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, createTestContext, type TestContext } from "../../helpers/app.ts";
import type { Clock } from "../../../src/core/kernel/index.ts";
import type { DbHandle } from "../../../src/core/platform/index.ts";
import type { WorkflowGraph } from "../../../src/components/workflow/index.ts";

const BASE_MS = Date.UTC(2026, 3, 1, 0, 0, 0);

function at(offsetMs: number): string {
  return new Date(BASE_MS + offsetMs).toISOString();
}

let clockOffsetMs = 0;
let nowCalls = 0;
const clock: Clock = {
  now: () => {
    nowCalls += 1;
    return new Date(BASE_MS + clockOffsetMs);
  },
};

function setClock(offsetMs: number): void {
  clockOffsetMs = offsetMs;
}

let ctx: TestContext;
const statements: string[] = [];

function graphLinear(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "agent", name: "实现", stageId: "s1", expertId },
      { id: "n3", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
    ],
  };
}

function graphConfirm(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "confirm", name: "确认", stageId: "s1", expertId: null },
      { id: "n3", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
    ],
  };
}

function graphConfirmRollback(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "agent", name: "实现", stageId: "s1", expertId },
      { id: "n3", type: "confirm", name: "确认", stageId: "s1", expertId: null },
      { id: "n4", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n3", to: "n2", kind: "rollback" },
    ],
  };
}

type Timing = {
  durationMs: number;
  agentRunMs: number | null;
  humanWaitMs: number | null;
  otherWaitMs: number | null;
};

function timingOf(body: any): Timing {
  return {
    durationMs: body.durationMs,
    agentRunMs: body.agentRunMs,
    humanWaitMs: body.humanWaitMs,
    otherWaitMs: body.otherWaitMs,
  };
}

async function startRunAt(
  fixture: Awaited<ReturnType<typeof createRunFixture>>,
  workspacePath: string,
  options: { intentMarkdown?: string; autoConfirm?: boolean } = {},
): Promise<string> {
  const started = await call(ctx.app, "POST", `/api/v1/workflows/${fixture.workflowId}/runs`, {
    body: {
      harnessId: fixture.harnessId,
      workspacePath,
      intentMarkdown: options.intentMarkdown ?? "耗时测试",
      ...(options.autoConfirm === undefined ? {} : { autoConfirm: options.autoConfirm }),
    },
  });
  expect(started.status).toBe(201);
  return started.body.runId as string;
}

async function pollTask(fixture: Awaited<ReturnType<typeof createRunFixture>>) {
  const task = await nextTask(ctx, fixture.token);
  expect(task).not.toBeNull();
  return task!;
}

async function completeTask(
  fixture: Awaited<ReturnType<typeof createRunFixture>>,
  task: { taskId: string; attempt: number },
  options: {
    message?: string;
    sessionId?: string;
    signals?: Array<{
      seq: number;
      at: string;
      kind: "review_verdict" | "confirmation_request";
      data: Record<string, unknown>;
    }>;
  } = {},
) {
  const log = await uploadSessionLog(ctx, fixture.token, task.taskId, task.attempt);
  expect(log.status).toBe(200);
  const result = await reportTask(ctx, fixture.token, task, "succeeded", options.message ?? "完成", {
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
    ...(options.signals === undefined ? {} : { signals: options.signals }),
  });
  expect(result.status).toBe(200);
}

async function reportTimeout(
  fixture: Awaited<ReturnType<typeof createRunFixture>>,
  task: { taskId: string; attempt: number },
  sessionId: string,
) {
  const log = await uploadSessionLog(ctx, fixture.token, task.taskId, task.attempt);
  expect(log.status).toBe(200);
  const result = await reportTask(ctx, fixture.token, task, "timeout", "执行超时", { sessionId });
  expect(result.status).toBe(200);
}

function confirmationSignal(question = "是否允许继续？", context = "需要人工决定") {
  return [{
    seq: 1,
    at: at(clockOffsetMs),
    kind: "confirmation_request" as const,
    data: { question, context, options: ["允许", "拒绝"] },
  }];
}

function decide(runId: string, nodeId: string, decision: "pass" | "reject", comment = "") {
  return call(ctx.app, "POST", `/api/v1/runs/${runId}/nodes/${nodeId}/decision`, {
    body: { decision, comment },
  });
}

function resumeNode(runId: string, nodeId: string) {
  return call(ctx.app, "POST", `/api/v1/runs/${runId}/nodes/${nodeId}/resume`, { body: {} });
}

async function itemOf(runId: string): Promise<any> {
  const response = await listRuns(ctx, "?hidden=all&limit=100");
  expect(response.status).toBe(200);
  const item = (response.body.items as any[]).find((candidate) => candidate.runId === runId);
  if (item === undefined) throw new Error(`列表缺少运行：${runId}`);
  return item;
}

/** 同时断言列表与详情耗时字段一致。 */
async function expectTiming(runId: string, expected: Timing): Promise<any> {
  const item = await itemOf(runId);
  expect(timingOf(item)).toEqual(expected);
  const detail = await getRun(ctx, runId);
  expect(detail.status).toBe(200);
  expect(timingOf(detail.body)).toEqual(expected);
  return item;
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
  statements.length = 0;
});

afterAll(async () => {
  await closeTestDb();
});

describe("API-44 运行列表/详情耗时派生", () => {
  test("TC-RUN-079 终态成功：总耗时=agent+human+other，终态取最终值不随 now 变化", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    setClock(0);
    const runId = await startRunAt(fixture, "/work/timing-done");
    setClock(10_000);
    const n1Task = await pollTask(fixture);
    setClock(30_000);
    await completeTask(fixture, n1Task);
    setClock(40_000);
    const n2Task = await pollTask(fixture);
    setClock(70_000);
    await completeTask(fixture, n2Task);
    setClock(80_000);
    const n3Task = await pollTask(fixture);
    setClock(100_000);
    await completeTask(fixture, n3Task);

    setClock(123_456);
    const item = await expectTiming(runId, {
      durationMs: 100_000,
      agentRunMs: 70_000,
      humanWaitMs: 0,
      otherWaitMs: 30_000,
    });
    expect(item.state).toBe("done");
    expect(item.outcome).toBe("succeeded");

    // 同一响应内 now 只取一次；详情路径同样只取一次 now。
    nowCalls = 0;
    const listed = await listRuns(ctx, "?hidden=all&limit=100");
    expect(listed.status).toBe(200);
    expect(nowCalls).toBe(1);
    nowCalls = 0;
    const detail = await getRun(ctx, runId);
    expect(detail.status).toBe(200);
    expect(nowCalls).toBe(1);
  });

  test("TC-RUN-080 进行中 running：now 动态计算，时钟前进后时长增加且同一响应 now 一致", async () => {
    const fixtureA = await createRunFixture(ctx, graphLinear);
    const fixtureB = await createRunFixture(ctx, graphLinear);
    setClock(0);
    const runA = await startRunAt(fixtureA, "/work/timing-running-a");
    setClock(5_000);
    await pollTask(fixtureA);
    setClock(10_000);
    const runB = await startRunAt(fixtureB, "/work/timing-running-b");
    setClock(15_000);
    await pollTask(fixtureB);

    setClock(25_000);
    nowCalls = 0;
    const listed = await listRuns(ctx, "?hidden=all&limit=100");
    expect(listed.status).toBe(200);
    expect(nowCalls).toBe(1);
    const items = listed.body.items as any[];
    expect(timingOf(items.find((item) => item.runId === runA))).toEqual({
      durationMs: 25_000,
      agentRunMs: 20_000,
      humanWaitMs: 0,
      otherWaitMs: 5_000,
    });
    expect(timingOf(items.find((item) => item.runId === runB))).toEqual({
      durationMs: 15_000,
      agentRunMs: 10_000,
      humanWaitMs: 0,
      otherWaitMs: 5_000,
    });
    const detailA = await getRun(ctx, runA);
    expect(timingOf(detailA.body)).toEqual(timingOf(items.find((item) => item.runId === runA)));
    const detailB = await getRun(ctx, runB);
    expect(timingOf(detailB.body)).toEqual(timingOf(items.find((item) => item.runId === runB)));

    setClock(35_000);
    await expectTiming(runA, {
      durationMs: 35_000,
      agentRunMs: 30_000,
      humanWaitMs: 0,
      otherWaitMs: 5_000,
    });
    await expectTiming(runB, {
      durationMs: 25_000,
      agentRunMs: 20_000,
      humanWaitMs: 0,
      otherWaitMs: 5_000,
    });
  });

  test("TC-RUN-081 单个 confirm 节点等待：进行中/决策后累计；auto_confirm=true 不计人工等待", async () => {
    const fixture = await createRunFixture(ctx, graphConfirm);
    setClock(0);
    const runId = await startRunAt(fixture, "/work/timing-confirm");
    setClock(10_000);
    const startTask = await pollTask(fixture);
    setClock(20_000);
    await completeTask(fixture, startTask);

    setClock(50_000);
    await expectTiming(runId, {
      durationMs: 50_000,
      agentRunMs: 10_000,
      humanWaitMs: 30_000,
      otherWaitMs: 10_000,
    });

    setClock(70_000);
    const passed = await decide(runId, "n2", "pass", "同意");
    expect(passed.status).toBe(200);
    setClock(80_000);
    await expectTiming(runId, {
      durationMs: 80_000,
      agentRunMs: 10_000,
      humanWaitMs: 50_000,
      otherWaitMs: 20_000,
    });

    // auto_confirm=true：confirm 节点自动通过，不计人工等待。
    const autoFixture = await createRunFixture(ctx, graphConfirm);
    setClock(90_000);
    const autoRun = await startRunAt(autoFixture, "/work/timing-confirm-auto", {
      autoConfirm: true,
    });
    setClock(100_000);
    const autoStartTask = await pollTask(autoFixture);
    setClock(120_000);
    await completeTask(autoFixture, autoStartTask);
    setClock(130_000);
    const autoItem = await expectTiming(autoRun, {
      durationMs: 40_000,
      agentRunMs: 20_000,
      humanWaitMs: 0,
      otherWaitMs: 20_000,
    });
    expect(autoItem.state).toBe("running");
  });

  test("TC-RUN-082 执行中确认点：等待中/决策后续跑新 task/多轮不重复/取消等待", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    setClock(0);
    const runId = await startRunAt(fixture, "/work/timing-confirm-point");
    setClock(10_000);
    const startTask = await pollTask(fixture);
    setClock(20_000);
    await completeTask(fixture, startTask);
    setClock(30_000);
    const firstAgentTask = await pollTask(fixture);
    setClock(50_000);
    await completeTask(fixture, firstAgentTask, {
      message: "需要确认",
      sessionId: "sess-cp",
      signals: confirmationSignal("第一轮确认？"),
    });
    expect((await getRun(ctx, runId)).body.state).toBe("waiting_confirm");

    setClock(65_000);
    await expectTiming(runId, {
      durationMs: 65_000,
      agentRunMs: 30_000,
      humanWaitMs: 15_000,
      otherWaitMs: 20_000,
    });

    setClock(80_000);
    const passed = await decide(runId, "n2", "pass", "允许");
    expect(passed.status).toBe(200);
    setClock(90_000);
    await expectTiming(runId, {
      durationMs: 90_000,
      agentRunMs: 30_000,
      humanWaitMs: 30_000,
      otherWaitMs: 30_000,
    });

    setClock(100_000);
    const continuationTask = await pollTask(fixture);
    expect(continuationTask.nodeId).toBe("n2");
    expect(continuationTask.taskId).not.toBe(firstAgentTask.taskId);
    setClock(110_000);
    await expectTiming(runId, {
      durationMs: 110_000,
      agentRunMs: 40_000,
      humanWaitMs: 30_000,
      otherWaitMs: 40_000,
    });

    // 第二轮确认：等待累计不重复，agent 继续累加新 task 的 attempt。
    setClock(130_000);
    await completeTask(fixture, continuationTask, {
      message: "再次确认",
      sessionId: "sess-cp",
      signals: confirmationSignal("第二轮确认？"),
    });
    setClock(150_000);
    await expectTiming(runId, {
      durationMs: 150_000,
      agentRunMs: 60_000,
      humanWaitMs: 50_000,
      otherWaitMs: 40_000,
    });

    // 等待确认期间取消：等待计到取消时刻，终态取 finished_at。
    setClock(160_000);
    const cancelled = await call(ctx.app, "POST", `/api/v1/runs/${runId}/cancel`, { body: {} });
    expect(cancelled.status).toBe(200);
    setClock(170_000);
    const item = await expectTiming(runId, {
      durationMs: 160_000,
      agentRunMs: 60_000,
      humanWaitMs: 60_000,
      otherWaitMs: 40_000,
    });
    expect(item.state).toBe("done");
    expect(item.outcome).toBe("cancelled");
  });

  test("TC-RUN-083 执行中确认点 reject：续跑新 task.answered_at 还原人工等待", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    setClock(0);
    const runId = await startRunAt(fixture, "/work/timing-confirm-reject");
    setClock(10_000);
    const startTask = await pollTask(fixture);
    setClock(20_000);
    await completeTask(fixture, startTask);
    setClock(30_000);
    const agentTask = await pollTask(fixture);
    setClock(40_000);
    await completeTask(fixture, agentTask, {
      message: "需要确认",
      sessionId: "sess-rej",
      signals: confirmationSignal("是否允许删除？"),
    });
    setClock(50_000);
    await expectTiming(runId, {
      durationMs: 50_000,
      agentRunMs: 20_000,
      humanWaitMs: 10_000,
      otherWaitMs: 20_000,
    });

    setClock(60_000);
    const rejected = await decide(runId, "n2", "reject", "不允许");
    expect(rejected.status).toBe(200);
    setClock(70_000);
    await expectTiming(runId, {
      durationMs: 70_000,
      agentRunMs: 20_000,
      humanWaitMs: 20_000,
      otherWaitMs: 30_000,
    });
  });

  test("TC-RUN-084 回退重入（confirm reject）：新 visit 任务计入 agent，预建行不计 human，重入 confirm wait_start 修正", async () => {
    const fixture = await createRunFixture(ctx, graphConfirmRollback);
    setClock(0);
    const runId = await startRunAt(fixture, "/work/timing-reentry");
    setClock(10_000);
    const startTask = await pollTask(fixture);
    setClock(20_000);
    await completeTask(fixture, startTask);
    setClock(30_000);
    const agentTask = await pollTask(fixture);
    setClock(50_000);
    await completeTask(fixture, agentTask, { sessionId: "sess-reentry" });

    setClock(60_000);
    await expectTiming(runId, {
      durationMs: 60_000,
      agentRunMs: 30_000,
      humanWaitMs: 10_000,
      otherWaitMs: 20_000,
    });

    // confirm reject → 回退重入 n2（visit 2）并预建 n3（visit 2）queued 行（created_at=80_000）。
    setClock(80_000);
    const rejected = await decide(runId, "n3", "reject", "重新实现");
    expect(rejected.status).toBe(200);
    setClock(90_000);
    await expectTiming(runId, {
      durationMs: 90_000,
      agentRunMs: 30_000,
      humanWaitMs: 30_000,
      otherWaitMs: 30_000,
    });

    setClock(100_000);
    const reentryTask = await pollTask(fixture);
    expect(reentryTask.nodeId).toBe("n2");
    expect(reentryTask.attempt).toBe(1);
    setClock(120_000);
    await completeTask(fixture, reentryTask);

    // n3 visit 2 实际到达时刻 = n2 visit 2 finished_at(120_000)，而非预建 created_at(80_000)。
    setClock(140_000);
    await expectTiming(runId, {
      durationMs: 140_000,
      agentRunMs: 50_000,
      humanWaitMs: 50_000,
      otherWaitMs: 40_000,
    });
  });

  test("TC-RUN-085 超时等待继续：等待中/恢复决策后两 attempt 累计；二次恢复后 humanWaitMs=null", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    setClock(0);
    const runId = await startRunAt(fixture, "/work/timing-timeout");
    setClock(10_000);
    const startTask = await pollTask(fixture);
    setClock(20_000);
    await completeTask(fixture, startTask);
    setClock(30_000);
    const agentTask = await pollTask(fixture);
    setClock(50_000);
    await reportTimeout(fixture, agentTask, "sess-timeout");
    expect((await getRun(ctx, runId)).body.state).toBe("waiting_resume");

    setClock(70_000);
    await expectTiming(runId, {
      durationMs: 70_000,
      agentRunMs: 30_000,
      humanWaitMs: 20_000,
      otherWaitMs: 20_000,
    });

    setClock(90_000);
    const resumed = await resumeNode(runId, "n2");
    expect(resumed.status).toBe(200);
    setClock(100_000);
    await expectTiming(runId, {
      durationMs: 100_000,
      agentRunMs: 30_000,
      humanWaitMs: 40_000,
      otherWaitMs: 30_000,
    });

    setClock(110_000);
    const attempt2Task = await pollTask(fixture);
    expect(attempt2Task.taskId).toBe(agentTask.taskId);
    expect(attempt2Task.attempt).toBe(2);
    setClock(130_000);
    await completeTask(fixture, attempt2Task);
    setClock(140_000);
    const item = await expectTiming(runId, {
      durationMs: 140_000,
      agentRunMs: 50_000,
      humanWaitMs: 40_000,
      otherWaitMs: 50_000,
    });
    expect(item.state).toBe("running");

    // 第二次超时恢复：k=3，前序已结算 attempt 为 2 个，早期恢复决策不可还原 → humanWaitMs=null。
    const secondFixture = await createRunFixture(ctx, graphLinear);
    setClock(150_000);
    const secondRun = await startRunAt(secondFixture, "/work/timing-timeout-twice");
    setClock(160_000);
    const secondStart = await pollTask(secondFixture);
    setClock(170_000);
    await completeTask(secondFixture, secondStart);
    setClock(180_000);
    const secondAgent = await pollTask(secondFixture);
    setClock(200_000);
    await reportTimeout(secondFixture, secondAgent, "sess-timeout-2");
    setClock(220_000);
    expect((await resumeNode(secondRun, "n2")).status).toBe(200);
    setClock(230_000);
    const secondAttempt2 = await pollTask(secondFixture);
    expect(secondAttempt2.attempt).toBe(2);
    setClock(250_000);
    await reportTimeout(secondFixture, secondAttempt2, "sess-timeout-2");
    setClock(280_000);
    expect((await resumeNode(secondRun, "n2")).status).toBe(200);
    setClock(300_000);
    await expectTiming(secondRun, {
      durationMs: 150_000,
      agentRunMs: 50_000,
      humanWaitMs: null,
      otherWaitMs: null,
    });
  });

  test("TC-RUN-086 排队：queued 尚无 task → agentRunMs=0；确认点决策后因工作区忙 queued 人工等待截止于 answered_at", async () => {
    const queueFixture = await createRunFixture(ctx, graphLinear);
    setClock(0);
    const runningRun = await startRunAt(queueFixture, "/work/timing-queue-shared");
    setClock(10_000);
    await pollTask(queueFixture);
    setClock(20_000);
    const queuedRun = await startRunAt(queueFixture, "/work/timing-queue-shared");
    setClock(30_000);
    const queuedItem = await expectTiming(queuedRun, {
      durationMs: 10_000,
      agentRunMs: 0,
      humanWaitMs: 0,
      otherWaitMs: 10_000,
    });
    expect(queuedItem.state).toBe("queued");
    await expectTiming(runningRun, {
      durationMs: 30_000,
      agentRunMs: 20_000,
      humanWaitMs: 0,
      otherWaitMs: 10_000,
    });

    // 确认点决策后工作区正忙：新 task 尚未创建，人工等待截止于 run.answered_at。
    const cpFixture = await createRunFixture(ctx, graphLinear);
    setClock(0);
    const cpRun = await startRunAt(cpFixture, "/work/timing-queue-cp");
    setClock(10_000);
    const cpStart = await pollTask(cpFixture);
    setClock(20_000);
    await completeTask(cpFixture, cpStart);
    setClock(30_000);
    const cpAgent = await pollTask(cpFixture);
    setClock(50_000);
    await completeTask(cpFixture, cpAgent, {
      message: "需要确认",
      sessionId: "sess-queue",
      signals: confirmationSignal("是否允许发布？"),
    });
    setClock(60_000);
    const blockerRun = await startRunAt(cpFixture, "/work/timing-queue-cp");
    setClock(70_000);
    const decided = await decide(cpRun, "n2", "pass", "允许发布");
    expect(decided.status).toBe(200);
    expect(decided.body.state).toBe("queued");

    setClock(80_000);
    const queuedCp = await expectTiming(cpRun, {
      durationMs: 80_000,
      agentRunMs: 30_000,
      humanWaitMs: 20_000,
      otherWaitMs: 30_000,
    });
    expect(queuedCp.state).toBe("queued");
    await expectTiming(blockerRun, {
      durationMs: 20_000,
      agentRunMs: 0,
      humanWaitMs: 0,
      otherWaitMs: 20_000,
    });
    const tasksBeforeDispatch = await ctx.db.query<{ count: number }>(
      "select count(*)::int as count from task where run_id = $1",
      [cpRun],
    );
    expect(tasksBeforeDispatch[0]?.count).toBe(2);

    // 占用工作区的运行完成首个节点后让出执行位 → cpRun（已答复优先）获得执行位并创建新 task，
    // answered_at 保留决策时刻，人工等待不再增长；后续排队/调度等待计入 otherWaitMs。
    setClock(90_000);
    const blockerTask = await pollTask(cpFixture);
    await completeTask(cpFixture, blockerTask);
    expect((await getRun(ctx, cpRun)).body.state).toBe("running");

    const cpTaskRows = await ctx.db.query<{ count: number }>(
      "select count(*)::int as count from task where run_id = $1",
      [cpRun],
    );
    expect(cpTaskRows[0]?.count).toBe(3);
    const latestTask = await ctx.db.query<{ answered_at: Date | string | null }>(
      `select answered_at from task where run_id = $1 and node_id = 'n2'
        order by created_at desc limit 1`,
      [cpRun],
    );
    expect(latestTask[0]?.answered_at == null ? null : new Date(latestTask[0]!.answered_at).getTime())
      .toBe(BASE_MS + 70_000);

    setClock(100_000);
    await expectTiming(cpRun, {
      durationMs: 100_000,
      agentRunMs: 30_000,
      humanWaitMs: 20_000,
      otherWaitMs: 50_000,
    });
  });

  test("TC-RUN-087 调度 requeue 未结算 attempt → agentRunMs=null，不估算", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    setClock(0);
    const runId = await startRunAt(fixture, "/work/timing-requeue");
    setClock(10_000);
    const startTask = await pollTask(fixture);

    // 超过 timeoutMs(60s)+resultGraceMs(60s) 后未回报：调度器 requeue，旧 attempt 未结算。
    setClock(150_000);
    await ctx.scheduler.poll(
      fixture.clientId,
      { free: 0, running: [], finished: [] },
      { holdMs: 0 },
    );
    const taskRows = await ctx.db.query<{ id: string; state: string; attempt: number }>(
      "select id, state, attempt from task where run_id = $1",
      [runId],
    );
    expect(taskRows).toHaveLength(1);
    expect(taskRows[0]?.state).toBe("queued");
    expect(taskRows[0]?.attempt).toBe(2);
    const attempts = await ctx.db.query<{ settled_at: Date | string | null }>(
      "select settled_at from task_attempt where task_id = $1 and attempt = 1",
      [taskRows[0]!.id],
    );
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.settled_at).toBeNull();

    setClock(160_000);
    const item = await expectTiming(runId, {
      durationMs: 160_000,
      agentRunMs: null,
      humanWaitMs: 0,
      otherWaitMs: null,
    });
    expect(item.state).toBe("running");
  });

  test("TC-RUN-088 历史缺失：节点显示执行过但无归属 task → agentRunMs=null；无执行证据 → agent=0", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    setClock(0);
    const runId = await startRunAt(fixture, "/work/timing-history-missing");
    setClock(10_000);
    const startTask = await pollTask(fixture);
    setClock(20_000);
    await completeTask(fixture, startTask);

    // 删除任务行，模拟历史 run_node 显示执行过但 task 归属缺失。
    await ctx.db.query("delete from task where run_id = $1", [runId]);
    setClock(30_000);
    await expectTiming(runId, {
      durationMs: 30_000,
      agentRunMs: null,
      humanWaitMs: 0,
      otherWaitMs: null,
    });

    // 无执行证据（刚创建/排队且尚未派发任何 task）→ agentRunMs=0。
    setClock(0);
    const idleFixture = await createRunFixture(ctx, graphLinear);
    setClock(0);
    const busyRun = await startRunAt(idleFixture, "/work/timing-idle");
    const blocked = await startRunAt(idleFixture, "/work/timing-idle");
    setClock(5_000);
    const blockedItem = await expectTiming(blocked, {
      durationMs: 5_000,
      agentRunMs: 0,
      humanWaitMs: 0,
      otherWaitMs: 5_000,
    });
    expect(blockedItem.state).toBe("queued");
    expect(typeof busyRun).toBe("string");
  });

  test("TC-RUN-089 列表/详情耗时按页批量查询，额外查询数与页大小无关（无 N+1）", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const runIds: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      setClock(index * 1_000);
      runIds.push(
        await startRunAt(fixture, `/work/timing-count-${index}`, {
          intentMarkdown: `耗时计数-${index}`,
        }),
      );
    }
    setClock(4_000);

    statements.length = 0;
    const all = await listRuns(ctx, "?hidden=all&limit=10&q=%E8%80%97%E6%97%B6%E8%AE%A1%E6%95%B0");
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(4);
    expect(all.body.items).toHaveLength(4);
    const allCount = statements.length;
    expect(allCount).toBe(6);
    expect(statements.filter((text) => text.includes("trigger_execution"))).toHaveLength(1);
    expect(statements.filter((text) => text.includes("from run_node"))).toHaveLength(1);
    expect(
      statements.filter((text) => text.includes("from task") && !text.includes("from task_attempt")),
    ).toHaveLength(1);
    expect(statements.filter((text) => text.includes("from task_attempt"))).toHaveLength(1);
    for (const item of all.body.items as any[]) {
      expect(typeof item.durationMs).toBe("number");
      expect(item.agentRunMs).toBe(0);
      expect(item.humanWaitMs).toBe(0);
      expect(item.otherWaitMs).toBe(item.durationMs);
    }

    statements.length = 0;
    const one = await listRuns(
      ctx,
      "?hidden=all&limit=10&q=%E8%80%97%E6%97%B6%E8%AE%A1%E6%95%B0-2",
    );
    expect(one.status).toBe(200);
    expect(one.body.total).toBe(1);
    expect(one.body.items[0].runId).toBe(runIds[2]!);
    expect(statements.length).toBe(allCount);

    statements.length = 0;
    const detail = await getRun(ctx, runIds[2]!);
    expect(detail.status).toBe(200);
    expect(timingOf(detail.body)).toEqual({
      durationMs: 2_000,
      agentRunMs: 0,
      humanWaitMs: 0,
      otherWaitMs: 2_000,
    });
    const detailCount = statements.length;
    expect(detailCount).toBe(5);
    statements.length = 0;
    const otherDetail = await getRun(ctx, runIds[0]!);
    expect(otherDetail.status).toBe(200);
    expect(statements.length).toBe(detailCount);
  });
});
