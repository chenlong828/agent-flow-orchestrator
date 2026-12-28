import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, createTestContext, type TestContext } from "../../helpers/app.ts";
import {
  createRunFixture,
  getRun,
  listRuns,
  nextTask,
  reportTask,
  startRun,
  uploadSessionLog,
} from "../../helpers/run.ts";
import type { ExecutorTask } from "../../helpers/run.ts";
import type { WorkflowGraph } from "../../../src/components/workflow/index.ts";

let ctx: TestContext;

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

function graphReview(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "agent", name: "实现", stageId: "s1", expertId },
      { id: "n3", type: "review", name: "审核", stageId: "s1", expertId },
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

function graphReviewReset(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "agent", name: "实现", stageId: "s1", expertId, resetContextOnReentry: true },
      { id: "n3", type: "review", name: "审核", stageId: "s1", expertId },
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

function reviewSignal(verdict: "pass" | "fail", reason: string) {
  return [
    {
      seq: 1,
      at: new Date().toISOString(),
      kind: "review_verdict" as const,
      data: { verdict, reason },
    },
  ];
}

function confirmationSignal(question: string) {
  return [
    {
      seq: 1,
      at: new Date().toISOString(),
      kind: "confirmation_request" as const,
      data: { question },
    },
  ];
}

function prompts(runId: string, nodeId: string) {
  return call(ctx.app, "GET", `/api/v1/runs/${runId}/nodes/${nodeId}/prompts`);
}

/** 领取一个任务、上传日志并回报成功；sessionId 供回退/确认续跑。 */
async function completeTask(
  fixture: Awaited<ReturnType<typeof createRunFixture>>,
  options: { signals?: ReturnType<typeof confirmationSignal> } = {},
): Promise<ExecutorTask> {
  const task = await nextTask(ctx, fixture.token);
  if (task === null) throw new Error("没有可领取的任务");
  const log = await uploadSessionLog(ctx, fixture.token, task.taskId, task.attempt);
  expect(log.status).toBe(200);
  const reported = await reportTask(ctx, fixture.token, task, "succeeded", "完成", {
    sessionId: `session-${task.taskId}`,
    ...(options.signals === undefined ? {} : { signals: options.signals }),
  });
  expect(reported.status).toBe(200);
  return task;
}

beforeAll(async () => {
  ctx = await createTestContext();
});

beforeEach(async () => {
  await resetBusinessData();
});

afterAll(async () => {
  await closeTestDb();
});

describe("SCN-0309 启动诉求与节点历次提示词", () => {
  test("TC-RUN-033 详情返回 intentMarkdown；提示词按 visit 返回下发原文", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const intentMarkdown = "# 启动诉求\n\n实现登录接口，保留原有校验。\n";
    const started = await startRun(ctx, fixture, {
      workspacePath: "/work/prompts-basic",
      intentMarkdown,
    });
    expect(started.status).toBe(201);
    const runId = started.body.runId as string;

    const detail = await getRun(ctx, runId);
    expect(detail.body.intentMarkdown).toBe(intentMarkdown);
    const list = await listRuns(ctx);
    const listed = list.body.items.find((item: { runId: string }) => item.runId === runId);
    expect(listed?.runId).toBe(runId);
    expect(Object.hasOwn(listed ?? {}, "intentMarkdown")).toBe(false);
    expect(listed?.intentPreview).toBe("启动诉求 实现登录接口，保留原有校验。");

    const startTask = await completeTask(fixture);
    const agentTask = await completeTask(fixture);
    const endTask = await completeTask(fixture);
    expect(endTask.nodeId).toBe("n3");
    expect((await getRun(ctx, runId)).body.state).toBe("done");

    const first = await prompts(runId, "n1");
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ runId, nodeId: "n1" });
    expect(first.body.items).toHaveLength(1);
    expect(first.body.items[0]).toMatchObject({
      visit: 1,
      taskId: startTask.taskId,
      attempt: 1,
      state: "done",
      prompt: startTask.prompt,
    });
    expect(first.body.items[0].prompt).toContain("[启动诉求原文]");
    expect(first.body.items[0].prompt).toContain(intentMarkdown);
    expect(first.body.items[0].createdAt).toMatch(/\.\d{3}Z$/);
    expect(first.body.items[0].dispatchedAt).toMatch(/\.\d{3}Z$/);
    expect(first.body.items[0].finishedAt).toMatch(/\.\d{3}Z$/);
    expect(first.body.items[0]).not.toHaveProperty("sessionId");
    expect(first.body.items[0]).not.toHaveProperty("attemptId");

    const second = await prompts(runId, "n2");
    expect(second.body.items).toHaveLength(1);
    expect(second.body.items[0]).toMatchObject({
      visit: 1,
      taskId: agentTask.taskId,
      prompt: agentTask.prompt,
    });
    expect(second.body.items[0].prompt).not.toContain("[启动诉求原文]");

    const third = await prompts(runId, "n3");
    expect(third.body.items).toHaveLength(1);
    expect(third.body.items[0].taskId).toBe(endTask.taskId);
  });

  test("TC-RUN-034 确认点续跑：同一 visit 两条，初始下发不因 taskId 被替换而丢失", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/prompts-confirm" });
    const runId = started.body.runId as string;

    await completeTask(fixture);
    const initial = await nextTask(ctx, fixture.token);
    if (initial === null) throw new Error("没有可领取的任务");
    expect(initial.nodeId).toBe("n2");
    const log = await uploadSessionLog(ctx, fixture.token, initial.taskId, initial.attempt);
    expect(log.status).toBe(200);
    const reported = await reportTask(ctx, fixture.token, initial, "succeeded", "需要确认", {
      sessionId: "session-confirm",
      signals: confirmationSignal("是否允许修改契约？"),
    });
    expect(reported.status).toBe(200);
    expect((await getRun(ctx, runId)).body.state).toBe("waiting_confirm");

    const decided = await call(ctx.app, "POST", `/api/v1/runs/${runId}/nodes/n2/decision`, {
      body: { decision: "pass", comment: "允许，按最小改动" },
    });
    expect(decided.status).toBe(200);
    const resumedTaskId = decided.body.nodes.find(
      (node: { nodeId: string }) => node.nodeId === "n2",
    ).taskId as string;
    expect(resumedTaskId).not.toBe(initial.taskId);

    const result = await prompts(runId, "n2");
    expect(result.status).toBe(200);
    expect(result.body.items).toHaveLength(2);
    expect(result.body.items.map((item: { visit: number }) => item.visit)).toEqual([1, 1]);
    expect(result.body.items[0]).toMatchObject({
      taskId: initial.taskId,
      prompt: initial.prompt,
    });
    expect(result.body.items[0].prompt).not.toContain("[人工确认]");
    expect(result.body.items[1].taskId).toBe(resumedTaskId);
    expect(result.body.items[1].prompt).toContain("[人工确认]");
    expect(result.body.items[1].prompt).toContain("是否允许修改契约？");
    expect(result.body.items[1].prompt).toContain("人工决定：通过");
    expect(result.body.items[1].prompt).toContain("允许，按最小改动");
    expect(result.body.items[1].state).toBe("queued");
    expect(
      result.body.items[1].createdAt >= result.body.items[0].createdAt,
    ).toBe(true);
  });

  test("TC-RUN-035 回退重跑产生新 visit；同一 instance 的连续两次 run 不串数据", async () => {
    const fixture = await createRunFixture(ctx, graphReview);
    const first = await startRun(ctx, fixture, { workspacePath: "/work/prompts-seq" });
    const runId = first.body.runId as string;

    await completeTask(fixture);
    await completeTask(fixture);
    const review = await nextTask(ctx, fixture.token);
    if (review === null) throw new Error("没有可领取的任务");
    expect(review.nodeId).toBe("n3");
    const log = await uploadSessionLog(ctx, fixture.token, review.taskId, review.attempt);
    expect(log.status).toBe(200);
    const failed = await reportTask(ctx, fixture.token, review, "succeeded", "需要修改", {
      sessionId: "session-review",
      signals: reviewSignal("fail", "方案不完整"),
    });
    expect(failed.status).toBe(200);

    const replay = await nextTask(ctx, fixture.token);
    if (replay === null) throw new Error("没有可领取的任务");
    expect(replay.nodeId).toBe("n2");
    expect(replay.prompt).toContain("[本次进入]");

    const firstRunPrompts = await prompts(runId, "n2");
    expect(firstRunPrompts.status).toBe(200);
    expect(firstRunPrompts.body.items.map((item: { visit: number }) => item.visit)).toEqual([1, 2]);
    expect(firstRunPrompts.body.items[0].prompt).not.toContain("[本次进入]");
    expect(firstRunPrompts.body.items[1].prompt).toContain("[本次进入]");
    expect(firstRunPrompts.body.items[1].prompt).not.toBe(firstRunPrompts.body.items[0].prompt);

    const cancelled = await call(ctx.app, "POST", `/api/v1/runs/${runId}/cancel`, {});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.state).toBe("done");
    // 模拟 client 收到取消信号后回报：同一工作区的下一任务要等被取消任务结算后才能执行。
    await uploadSessionLog(ctx, fixture.token, replay.taskId, replay.attempt);
    const cancelReport = await reportTask(ctx, fixture.token, replay, "cancelled", "已取消");
    expect(cancelReport.status).toBe(200);

    const second = await startRun(ctx, fixture, {
      workspacePath: "/work/prompts-seq",
      intentMarkdown: "第二次诉求",
    });
    expect(second.status).toBe(201);
    const secondRunId = second.body.runId as string;
    const firstDetail = await getRun(ctx, runId);
    const secondDetail = await getRun(ctx, secondRunId);
    expect(secondDetail.body.instanceId).toBe(firstDetail.body.instanceId);
    expect(secondDetail.body.intentMarkdown).toBe("第二次诉求");

    await completeTask(fixture);
    await completeTask(fixture);
    const secondRunPrompts = await prompts(secondRunId, "n2");
    expect(secondRunPrompts.status).toBe(200);
    expect(secondRunPrompts.body.items).toHaveLength(1);
    expect(secondRunPrompts.body.items[0].visit).toBe(1);
    expect(secondRunPrompts.body.items[0].prompt).toContain(secondDetail.body.taskSpacePath);
    expect(secondRunPrompts.body.items[0].prompt).not.toBe(firstRunPrompts.body.items[0].prompt);
    const firstRunTaskIds = new Set(
      firstRunPrompts.body.items.map((item: { taskId: string }) => item.taskId),
    );
    expect(firstRunTaskIds.has(secondRunPrompts.body.items[0].taskId)).toBe(false);
  });

  test("TC-RUN-056 回退重入重置与继续的提示词历史可观察差异：新 visit 含 [本次进入]+[专家] vs 不含专家块", async () => {
    const resetFixture = await createRunFixture(ctx, graphReviewReset);
    const resetStarted = await startRun(ctx, resetFixture, {
      workspacePath: "/work/prompts-reset",
      intentMarkdown: "重置诉求",
    });
    const resetRunId = resetStarted.body.runId as string;
    await completeTask(resetFixture);
    await completeTask(resetFixture);
    const review = await nextTask(ctx, resetFixture.token);
    if (review === null) throw new Error("没有可领取的任务");
    expect(review.nodeId).toBe("n3");
    const reviewLog = await uploadSessionLog(ctx, resetFixture.token, review.taskId, review.attempt);
    expect(reviewLog.status).toBe(200);
    const failed = await reportTask(ctx, resetFixture.token, review, "succeeded", "需要修改", {
      sessionId: "session-review",
      signals: reviewSignal("fail", "方案不完整"),
    });
    expect(failed.status).toBe(200);

    const resetReplay = await nextTask(ctx, resetFixture.token);
    if (resetReplay === null) throw new Error("没有可领取的任务");
    expect(resetReplay.nodeId).toBe("n2");
    expect(resetReplay.resumeSessionId).toBeUndefined();
    expect(resetReplay.prompt).toContain("[本次进入]");
    expect(resetReplay.prompt).toContain("驳回理由：方案不完整\n\n[专家]\n名称：");
    const resetPrompts = await prompts(resetRunId, "n2");
    expect(resetPrompts.status).toBe(200);
    expect(resetPrompts.body.items.map((item: { visit: number }) => item.visit)).toEqual([1, 2]);
    expect(resetPrompts.body.items[0].prompt).not.toContain("[本次进入]");
    expect(resetPrompts.body.items[0].prompt).toContain("[专家]");
    expect(resetPrompts.body.items[1].prompt).toBe(resetReplay.prompt);
    expect(resetPrompts.body.items[1].prompt).toContain("[本次进入]");
    expect(resetPrompts.body.items[1].prompt).toContain("[专家]");

    const continueFixture = await createRunFixture(ctx, graphReview);
    const continueStarted = await startRun(ctx, continueFixture, {
      workspacePath: "/work/prompts-continue",
      intentMarkdown: "继续诉求",
    });
    const continueRunId = continueStarted.body.runId as string;
    await completeTask(continueFixture);
    await completeTask(continueFixture);
    const continueReview = await nextTask(ctx, continueFixture.token);
    if (continueReview === null) throw new Error("没有可领取的任务");
    const continueLog = await uploadSessionLog(
      ctx,
      continueFixture.token,
      continueReview.taskId,
      continueReview.attempt,
    );
    expect(continueLog.status).toBe(200);
    const continueFailed = await reportTask(
      ctx,
      continueFixture.token,
      continueReview,
      "succeeded",
      "需要修改",
      { sessionId: "session-review", signals: reviewSignal("fail", "方案不完整") },
    );
    expect(continueFailed.status).toBe(200);
    const continueReplay = await nextTask(ctx, continueFixture.token);
    if (continueReplay === null) throw new Error("没有可领取的任务");
    expect(continueReplay.nodeId).toBe("n2");
    expect(typeof continueReplay.resumeSessionId).toBe("string");
    expect(continueReplay.prompt).toContain("[本次进入]");
    expect(continueReplay.prompt).not.toContain("[专家]");
    const continuePrompts = await prompts(continueRunId, "n2");
    expect(continuePrompts.status).toBe(200);
    expect(continuePrompts.body.items.map((item: { visit: number }) => item.visit)).toEqual([1, 2]);
    expect(continuePrompts.body.items[1].prompt).toBe(continueReplay.prompt);
    expect(continuePrompts.body.items[1].prompt).not.toContain("[专家]");
    expect(resetPrompts.body.items[1].prompt).not.toBe(continuePrompts.body.items[1].prompt);
  });

  test("TC-RUN-045 同工作区时间重叠的两个运行提示词互不串数据", async () => {
    const fixture = await createRunFixture(ctx, graphConfirm);
    const first = await startRun(ctx, fixture, {
      workspacePath: "/work/prompts-overlap",
      intentMarkdown: "第一次诉求",
    });
    const firstRunId = first.body.runId as string;
    await completeTask(fixture);
    expect((await getRun(ctx, firstRunId)).body.state).toBe("waiting_confirm");

    const second = await startRun(ctx, fixture, {
      workspacePath: "/work/prompts-overlap",
      intentMarkdown: "第二次诉求",
    });
    const secondRunId = second.body.runId as string;
    await completeTask(fixture);
    expect((await getRun(ctx, secondRunId)).body.state).toBe("waiting_confirm");

    const firstPrompts = await prompts(firstRunId, "n1");
    const secondPrompts = await prompts(secondRunId, "n1");
    expect(firstPrompts.status).toBe(200);
    expect(secondPrompts.status).toBe(200);
    expect(firstPrompts.body.items).toHaveLength(1);
    expect(secondPrompts.body.items).toHaveLength(1);
    expect(firstPrompts.body.items[0].prompt).toContain("第一次诉求");
    expect(firstPrompts.body.items[0].prompt).not.toContain("第二次诉求");
    expect(secondPrompts.body.items[0].prompt).toContain("第二次诉求");
    expect(secondPrompts.body.items[0].prompt).not.toContain("第一次诉求");
    expect(firstPrompts.body.items[0].taskId).not.toBe(secondPrompts.body.items[0].taskId);
  });

  test("TC-RUN-036 confirm 与未派发节点返回空列表；404/400；查询只读", async () => {
    const fixture = await createRunFixture(ctx, graphConfirm);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/prompts-empty" });
    const runId = started.body.runId as string;
    await completeTask(fixture);
    expect((await getRun(ctx, runId)).body.state).toBe("waiting_confirm");

    const confirmNode = await prompts(runId, "n2");
    expect(confirmNode.status).toBe(200);
    expect(confirmNode.body).toEqual({ runId, nodeId: "n2", items: [] });
    const neverDispatched = await prompts(runId, "n3");
    expect(neverDispatched.status).toBe(200);
    expect(neverDispatched.body.items).toEqual([]);

    expect((await prompts(runId, "n9")).status).toBe(404);
    expect(
      (await prompts("0191f2f0-0000-7000-8000-000000000000", "n1")).status,
    ).toBe(404);
    expect((await prompts(runId, encodeURIComponent("节点"))).status).toBe(400);
    expect(
      (await call(ctx.app, "POST", `/api/v1/runs/${runId}/nodes/n1/prompts`, {})).status,
    ).toBe(404);

    const stateBefore = await readState(runId);
    const read = await prompts(runId, "n1");
    expect(read.status).toBe(200);
    expect(read.body.items).toHaveLength(1);
    expect(await readState(runId)).toEqual(stateBefore);
  });
});

async function readState(runId: string) {
  const run = await ctx.db.query<{ updated_at: string }>(
    "select updated_at::text from workflow_run where id = $1",
    [runId],
  );
  const nodes = await ctx.db.query<Record<string, unknown>>(
    `select node_id, visit, state, task_id, updated_at::text
       from run_node where run_id = $1 order by node_id, visit`,
    [runId],
  );
  const tasks = await ctx.db.query<Record<string, unknown>>(
    "select id, state, attempt from task order by id",
  );
  return { run: run[0]?.updated_at, nodes, tasks };
}
