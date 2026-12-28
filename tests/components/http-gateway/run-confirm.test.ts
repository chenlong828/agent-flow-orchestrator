import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, createTestContext, type TestContext } from "../../helpers/app.ts";
import {
  completeNextTask,
  createRunFixture,
  getRun,
  nextTask,
  pollExecutor,
  reportTask,
  startRun,
  uploadSessionLog,
} from "../../helpers/run.ts";
import type { WorkflowGraph } from "../../../src/components/workflow/index.ts";

let ctx: TestContext;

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

function graphConfirmRollbackReset(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "agent", name: "实现", stageId: "s1", expertId, resetContextOnReentry: true },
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

function graphReviewRollbackThroughConfirm(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "agent", name: "实现", stageId: "s1", expertId },
      { id: "n3", type: "confirm", name: "确认", stageId: "s1", expertId: null },
      { id: "n4", type: "review", name: "审核", stageId: "s1", expertId },
      { id: "n5", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n4", to: "n5", kind: "seq" },
      { id: "e5", from: "n4", to: "n2", kind: "rollback" },
    ],
  };
}

function reviewSignal(verdict: "pass" | "fail", reason: string) {
  return [{
    seq: 1,
    at: "2026-12-13T00:00:00.000Z",
    kind: "review_verdict" as const,
    data: { verdict, reason },
  }];
}

function decide(
  runId: string,
  nodeId: string,
  decision: "pass" | "reject",
  comment?: string,
) {
  return call(ctx.app, "POST", `/api/v1/runs/${runId}/nodes/${nodeId}/decision`, {
    body: { decision, ...(comment === undefined ? {} : { comment }) },
  });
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

describe("SCN-0303 人工确认与运行控制", () => {
  test("TC-RUN-009 confirm 节点不产生任务并等待决策，pass 后推进 seq", async () => {
    const fixture = await createRunFixture(ctx, graphConfirm);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/confirm-pass" });
    const runId = started.body.runId as string;
    await completeNextTask(ctx, fixture.token, "n1 完成");

    let detail = await getRun(ctx, runId);
    expect(detail.body.state).toBe("waiting_confirm");
    expect(detail.body.currentNodeId).toBe("n2");
    expect(detail.body.nodes.find((node: any) => node.nodeId === "n2").state).toBe(
      "waiting_confirm",
    );
    expect(detail.body.nodes.find((node: any) => node.nodeId === "n2").taskId).toBeNull();
    expect(await nextTask(ctx, fixture.token)).toBeNull();

    const passed = await decide(runId, "n2", "pass", "同意继续");
    expect(passed.status).toBe(200);
    expect(passed.body.state).toBe("running");
    expect(passed.body.nodes.find((node: any) => node.nodeId === "n2").state).toBe("succeeded");
    expect(passed.body.nodes.find((node: any) => node.nodeId === "n3").state).toBe("dispatched");

    const task = await nextTask(ctx, fixture.token);
    expect(task?.nodeId).toBe("n3");
  });

  test("TC-RUN-010 autoConfirm=true 时 confirm 不等待，直接 approved 并推进", async () => {
    const fixture = await createRunFixture(ctx, graphConfirm);
    const started = await startRun(ctx, fixture, {
      workspacePath: "/work/confirm-auto",
      autoConfirm: true,
    });
    const runId = started.body.runId as string;
    await completeNextTask(ctx, fixture.token, "n1 完成");

    const detail = await getRun(ctx, runId);
    expect(detail.body.state).toBe("running");
    expect(detail.body.autoConfirm).toBe(true);
    const confirmNode = detail.body.nodes.find((node: any) => node.nodeId === "n2");
    expect(confirmNode.state).toBe("succeeded");
    expect(confirmNode.message).toBe("auto");
    expect(detail.body.nodes.find((node: any) => node.nodeId === "n3").state).toBe("dispatched");

    // review 驳回的回退路径也会预建 confirm 行；再次进入时同样自动通过，不派发任务。
    const rollbackFixture = await createRunFixture(ctx, graphReviewRollbackThroughConfirm);
    const rollbackRun = await startRun(ctx, rollbackFixture, {
      workspacePath: "/work/confirm-auto-revisit",
      autoConfirm: true,
    });
    await completeNextTask(ctx, rollbackFixture.token, "n1 完成");
    await completeNextTask(ctx, rollbackFixture.token, "n2 完成");
    expect((await getRun(ctx, rollbackRun.body.runId)).body.currentNodeId).toBe("n4");

    const review = (await nextTask(ctx, rollbackFixture.token))!;
    expect(review.nodeId).toBe("n4");
    await uploadSessionLog(ctx, rollbackFixture.token, review.taskId, review.attempt);
    const reviewFailed = await reportTask(
      ctx,
      rollbackFixture.token,
      review,
      "succeeded",
      "审核不通过",
      { sessionId: "session-review-1", signals: reviewSignal("fail", "需要补充") },
    );
    expect(reviewFailed.status).toBe(200);

    const retry = (await nextTask(ctx, rollbackFixture.token))!;
    expect(retry.nodeId).toBe("n2");
    await uploadSessionLog(ctx, rollbackFixture.token, retry.taskId, retry.attempt);
    const rerun = await reportTask(ctx, rollbackFixture.token, retry, "succeeded", "返工完成", {
      sessionId: retry.resumeSessionId ?? "session-2",
    });
    expect(rerun.status).toBe(200);
    expect(rerun.body).toEqual({ taskId: retry.taskId, accepted: true });

    const revisit = await getRun(ctx, rollbackRun.body.runId);
    const autoConfirm = revisit.body.nodes.find(
      (node: any) => node.nodeId === "n3" && node.visit === 2,
    );
    expect(autoConfirm.state).toBe("succeeded");
    expect(autoConfirm.message).toBe("auto");
    expect(revisit.body.currentNodeId).toBe("n4");

    const secondReview = (await nextTask(ctx, rollbackFixture.token))!;
    expect(secondReview.nodeId).toBe("n4");
    await uploadSessionLog(ctx, rollbackFixture.token, secondReview.taskId, secondReview.attempt);
    const reviewPassed = await reportTask(
      ctx,
      rollbackFixture.token,
      secondReview,
      "succeeded",
      "审核通过",
      { sessionId: "session-review-2", signals: reviewSignal("pass", "通过") },
    );
    expect(reviewPassed.status).toBe(200);
    await completeNextTask(ctx, rollbackFixture.token, "n5 完成");
    const finished = await getRun(ctx, rollbackRun.body.runId);
    expect(finished.body.state).toBe("done");
    expect(finished.body.outcome).toBe("succeeded");
  });

  test("TC-RUN-011 confirm 提交 reject 后节点 rejected，回退边目标以 visit+1 重跑", async () => {
    const fixture = await createRunFixture(ctx, graphConfirmRollback);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/confirm-reject" });
    const runId = started.body.runId as string;
    await completeNextTask(ctx, fixture.token, "n1 完成");
    await completeNextTask(ctx, fixture.token, "n2 完成");

    let detail = await getRun(ctx, runId);
    expect(detail.body.state).toBe("waiting_confirm");

    const rejected = await decide(runId, "n3", "reject", "返工");
    expect(rejected.status).toBe(200);
    expect(rejected.body.state).toBe("running");
    const confirms = rejected.body.nodes.filter((node: any) => node.nodeId === "n3");
    expect(confirms.find((node: any) => node.visit === 1).state).toBe("rejected");
    const agents = rejected.body.nodes.filter((node: any) => node.nodeId === "n2");
    expect(agents.find((node: any) => node.visit === 2).state).toBe("dispatched");

    detail = await getRun(ctx, runId);
    expect(detail.body.currentNodeId).toBe("n2");

    const retryTask = (await nextTask(ctx, fixture.token))!;
    expect(retryTask.nodeId).toBe("n2");
    expect(typeof retryTask.resumeSessionId).toBe("string");
    expect(retryTask.prompt).toContain(
      "[本次进入] 人工在「确认」节点驳回，本节点第 2 次进入（被回退重跑）。",
    );
    expect(retryTask.prompt).not.toContain("[专家]");

    // 回退时确认节点被预建为 queued；重跑完成后必须回到 waiting_confirm 等第二次决策。
    await uploadSessionLog(ctx, fixture.token, retryTask.taskId, retryTask.attempt);
    const rerun = await reportTask(ctx, fixture.token, retryTask, "succeeded", "返工完成", {
      sessionId: retryTask.resumeSessionId ?? "session-1",
    });
    expect(rerun.status).toBe(200);
    expect(rerun.body).toEqual({ taskId: retryTask.taskId, accepted: true });

    detail = await getRun(ctx, runId);
    expect(detail.body.state).toBe("waiting_confirm");
    expect(detail.body.currentNodeId).toBe("n3");
    const secondConfirm = detail.body.nodes.find(
      (node: any) => node.nodeId === "n3" && node.visit === 2,
    );
    expect(secondConfirm.state).toBe("waiting_confirm");
    expect(secondConfirm.taskId).toBeNull();
    expect(secondConfirm.enterReason).toMatchObject({ kind: "confirm_reject", fromVisit: 1 });
    expect(await nextTask(ctx, fixture.token)).toBeNull();

    const passed = await decide(runId, "n3", "pass", "同意返工结果");
    expect(passed.status).toBe(200);
    expect(passed.body.nodes.find((node: any) => node.nodeId === "n4").state).toBe("dispatched");
    await completeNextTask(ctx, fixture.token, "n4 完成");
    const done = await getRun(ctx, runId);
    expect(done.body.state).toBe("done");
    expect(done.body.outcome).toBe("succeeded");
  });

  test("TC-RUN-055 confirm 驳回回退路径：开启重置的节点新 session + 专家块，confirm 不派发且不得配置 true", async () => {
    const fixture = await createRunFixture(ctx, graphConfirmRollbackReset);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/confirm-reject-reset" });
    const runId = started.body.runId as string;
    await completeNextTask(ctx, fixture.token, "n1 完成");
    await completeNextTask(ctx, fixture.token, "n2 完成");
    let detail = await getRun(ctx, runId);
    expect(detail.body.state).toBe("waiting_confirm");
    expect(
      detail.body.nodes.find((node: any) => node.nodeId === "n3" && node.visit === 1).taskId,
    ).toBeNull();
    expect(await nextTask(ctx, fixture.token)).toBeNull();

    const rejected = await decide(runId, "n3", "reject", "返工");
    expect(rejected.status).toBe(200);
    expect(rejected.body.state).toBe("running");
    expect(
      rejected.body.nodes.find((node: any) => node.nodeId === "n3" && node.visit === 1),
    ).toMatchObject({ state: "rejected", taskId: null });

    const retryTask = (await nextTask(ctx, fixture.token))!;
    expect(retryTask.nodeId).toBe("n2");
    expect(retryTask.resumeSessionId).toBeUndefined();
    expect(retryTask.prompt).toContain(
      "[本次进入] 人工在「确认」节点驳回，本节点第 2 次进入（被回退重跑）。",
    );
    expect(retryTask.prompt).toContain("驳回意见：返工\n\n[专家]\n名称：");
    expect(retryTask.prompt).not.toContain("[人工确认]");

    await uploadSessionLog(ctx, fixture.token, retryTask.taskId, retryTask.attempt);
    const rerun = await reportTask(ctx, fixture.token, retryTask, "succeeded", "返工完成", {
      sessionId: "session-n2-v2",
    });
    expect(rerun.status).toBe(200);
    detail = await getRun(ctx, runId);
    expect(detail.body.state).toBe("waiting_confirm");
    expect(detail.body.currentNodeId).toBe("n3");
    const secondConfirm = detail.body.nodes.find(
      (node: any) => node.nodeId === "n3" && node.visit === 2,
    );
    expect(secondConfirm.state).toBe("waiting_confirm");
    expect(secondConfirm.taskId).toBeNull();
    expect(secondConfirm.enterReason).toMatchObject({ kind: "confirm_reject", fromVisit: 1 });
    expect(await nextTask(ctx, fixture.token)).toBeNull();

    // confirm 节点不允许配置 resetContextOnReentry=true（定义校验拒绝）。
    const badGraph = graphConfirmRollbackReset(fixture.expertId);
    badGraph.nodes[2] = { ...badGraph.nodes[2]!, resetContextOnReentry: true };
    const bad = await call(ctx.app, "POST", "/api/v1/workflows", {
      body: {
        name: `非法确认重置-${Date.now()}`,
        type: "研发",
        description: "",
        graph: badGraph,
      },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.details.issues).toEqual(
      expect.arrayContaining([
        {
          code: "reset_context_not_applicable",
          path: "graph.nodes[2].resetContextOnReentry",
          message: "confirm 节点不支持重入重置上下文",
        },
      ]),
    );
  });

  test("TC-RUN-012 取消下发 cancelInstances 电平、重复取消幂等，非 waiting_confirm 决策 409", async () => {
    const fixture = await createRunFixture(ctx, graphConfirmRollback);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/run-cancel" });
    const runId = started.body.runId as string;
    await completeNextTask(ctx, fixture.token, "n1 完成");
    const inflight = (await nextTask(ctx, fixture.token))!;
    expect(inflight.nodeId).toBe("n2");

    const cancelled = await call(ctx.app, "POST", `/api/v1/runs/${runId}/cancel`, {
      body: {},
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.state).toBe("done");
    expect(cancelled.body.outcome).toBe("cancelled");
    expect(cancelled.body.error.code).toBe("cancelled");
    const cancelledNode = cancelled.body.nodes.find((node: any) => node.nodeId === "n2");
    expect(cancelledNode.state).toBe("failed");
    expect(cancelledNode.error.code).toBe("cancelled");

    const again = await call(ctx.app, "POST", `/api/v1/runs/${runId}/cancel`, { body: {} });
    expect(again.status).toBe(200);
    expect(again.body.outcome).toBe("cancelled");

    const polled = await pollExecutor(ctx, fixture.token);
    expect(polled.body.cancelInstances).toContain(cancelled.body.instanceId);

    await uploadSessionLog(ctx, fixture.token, inflight.taskId, inflight.attempt);
    const settled = await reportTask(ctx, fixture.token, inflight, "cancelled", "已取消");
    expect(settled.status).toBe(200);
    expect(settled.body.accepted).toBe(true);
    expect(await nextTask(ctx, fixture.token)).toBeNull();

    const rejectedDecision = await decide(runId, "n2", "pass");
    expect(rejectedDecision.status).toBe(409);
    expect(rejectedDecision.body.error.code).toBe("invalid_state");

    expect((await getRun(ctx, runId)).body.nodes).toHaveLength(2);
  });

  test("TC-RUN-049 取消运行中的 run 只影响目标，同工作区排队 run 继续被选中", async () => {
    const fixture = await createRunFixture(ctx, graphConfirmRollback);
    const first = await startRun(ctx, fixture, { workspacePath: "/work/cancel-target" });
    const second = await startRun(ctx, fixture, {
      workspacePath: "/work/cancel-target",
      intentMarkdown: "第二个运行",
    });
    const secondDetail = await getRun(ctx, second.body.runId);
    expect(secondDetail.body.state).toBe("queued");

    const cancelled = await call(ctx.app, "POST", `/api/v1/runs/${first.body.runId}/cancel`, {
      body: {},
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.state).toBe("done");
    expect(cancelled.body.outcome).toBe("cancelled");
    const next = await getRun(ctx, second.body.runId);
    expect(next.body.state).toBe("running");
    expect(next.body.nodes[0].state).toBe("dispatched");
  });
});
