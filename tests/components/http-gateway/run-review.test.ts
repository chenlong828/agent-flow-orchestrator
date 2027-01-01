import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { createTestContext, type TestContext } from "../../helpers/app.ts";
import {
  completeNextTask,
  createRunFixture,
  getRun,
  gzipLog,
  nextTask,
  readSessionLog,
  reportTask,
  startRun,
  uploadSessionLog,
  driveRun,
} from "../../helpers/run.ts";
import type { WorkflowGraph } from "../../../src/components/workflow/index.ts";

let ctx: TestContext;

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
      { id: "n3", type: "review", name: "审核", stageId: "s1", expertId, resetContextOnReentry: false },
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

function reviewSignal(verdict: "pass" | "fail", reason: string) {
  return [{
    seq: 1,
    at: "2026-11-18T00:00:00.000Z",
    kind: "review_verdict" as const,
    data: { verdict, reason },
  }];
}

async function driveToReview(
  fixture: Awaited<ReturnType<typeof createRunFixture>>,
  runId: string,
): Promise<void> {
  await completeNextTask(ctx, fixture.token, "step-n1");
  await completeNextTask(ctx, fixture.token, "step-n2");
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

describe("SCN-0302 判定、回退与会话日志", () => {
  test("TC-RUN-005 日志上传后可回读，重复上传按后到覆盖返回 created/unchanged/replaced", async () => {
    const fixture = await createRunFixture(ctx, graphReview);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/log-read" });
    const runId = started.body.runId as string;
    const task = (await nextTask(ctx, fixture.token))!;

    const first = gzipLog(['{"type":"message","text":"一"}', '{"type":"result"}']);
    const uploaded = await uploadSessionLog(ctx, fixture.token, task.taskId, 1, first);
    expect(uploaded.status).toBe(200);
    expect(uploaded.body).toMatchObject({
      taskId: task.taskId,
      attempt: 1,
      bytes: first.byteLength,
      stored: "created",
    });

    const read = await readSessionLog(ctx, runId, "n1");
    expect(read.status).toBe(200);
    expect(read.headers.get("content-type")).toBe("application/x-ndjson");
    expect(read.headers.get("content-encoding")).toBe("gzip");
    expect(read.headers.get("content-length")).toBe(String(first.byteLength));
    expect(read.headers.get("x-checksum-sha256")).toBe(uploaded.body.sha256);
    const bytes = new Uint8Array(await read.arrayBuffer());
    expect(new TextDecoder().decode(Bun.gunzipSync(bytes))).toBe(
      '{"type":"message","text":"一"}\n{"type":"result"}\n',
    );

    const again = await uploadSessionLog(ctx, fixture.token, task.taskId, 1, first);
    expect(again.status).toBe(200);
    expect(again.body.stored).toBe("unchanged");

    const second = gzipLog(['{"type":"message","text":"二"}']);
    const replaced = await uploadSessionLog(ctx, fixture.token, task.taskId, 1, second);
    expect(replaced.status).toBe(200);
    expect(replaced.body.stored).toBe("replaced");
    const reread = await readSessionLog(ctx, runId, "n1", "?visit=1&attempt=1");
    expect(reread.status).toBe(200);
    expect(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await reread.arrayBuffer())))).toBe(
      '{"type":"message","text":"二"}\n',
    );
  });

  test("TC-RUN-006 review 返回 pass 继续 seq，返回 fail 沿回退边以 visit+1 重跑目标", async () => {
    const passFixture = await createRunFixture(ctx, graphReview);
    const passRun = await startRun(ctx, passFixture, { workspacePath: "/work/review-pass" });
    await driveToReview(passFixture, passRun.body.runId);
    const passTask = (await nextTask(ctx, passFixture.token))!;
    expect(passTask.nodeId).toBe("n3");
    await uploadSessionLog(ctx, passFixture.token, passTask.taskId, 1);
    const passed = await reportTask(
      ctx,
      passFixture.token,
      passTask,
      "succeeded",
      "审核意见：可以",
      { sessionId: "session-review-pass", signals: reviewSignal("pass", "可以") },
    );
    expect(passed.status).toBe(200);
    let detail = await getRun(ctx, passRun.body.runId);
    expect(detail.body.nodes.find((node: any) => node.nodeId === "n3").state).toBe("succeeded");
    expect(detail.body.nodes.find((node: any) => node.nodeId === "n3").verdict).toMatchObject({
      verdict: "pass",
    });
    expect(detail.body.nodes.find((node: any) => node.nodeId === "n3").sessionId).toBeUndefined();
    expect(detail.body.nodes.find((node: any) => node.nodeId === "n4").state).toBe("dispatched");
    expect(detail.body.state).toBe("running");
    const passSession = await ctx.db.query<{ session_id: string | null }>(
      "select session_id from run_node where run_id = $1 and node_id = $2 and visit = 1",
      [passRun.body.runId, "n3"],
    );
    expect(passSession[0]?.session_id).toBe("session-review-pass");

    const failFixture = await createRunFixture(ctx, graphReview);
    const failRun = await startRun(ctx, failFixture, { workspacePath: "/work/review-fail" });
    await driveToReview(failFixture, failRun.body.runId);
    const failTask = (await nextTask(ctx, failFixture.token))!;
    await uploadSessionLog(ctx, failFixture.token, failTask.taskId, 1);
    const failed = await reportTask(
      ctx,
      failFixture.token,
      failTask,
      "succeeded",
      "审核意见：需要修改",
      { sessionId: "session-review-fail", signals: reviewSignal("fail", "需要修改") },
    );
    expect(failed.status).toBe(200);
    detail = await getRun(ctx, failRun.body.runId);
    const reviews = detail.body.nodes.filter((node: any) => node.nodeId === "n3");
    expect(reviews).toHaveLength(2);
    expect(reviews.find((node: any) => node.visit === 1).state).toBe("rejected");
    expect(reviews.find((node: any) => node.visit === 2).state).toBe("queued");
    const agents = detail.body.nodes.filter((node: any) => node.nodeId === "n2");
    expect(agents).toHaveLength(2);
    expect(agents.find((node: any) => node.visit === 2).state).toBe("dispatched");
    expect(detail.body.state).toBe("running");
    const failSession = await ctx.db.query<{ session_id: string | null }>(
      "select session_id from run_node where run_id = $1 and node_id = $2 and visit = 1",
      [failRun.body.runId, "n3"],
    );
    expect(failSession[0]?.session_id).toBe("session-review-fail");

    const retryTask = (await nextTask(ctx, failFixture.token))!;
    expect(retryTask.nodeId).toBe("n2");
    const n2Session = await ctx.db.query<{ session_id: string | null }>(
      "select session_id from run_node where run_id = $1 and node_id = $2 and visit = 1",
      [failRun.body.runId, "n2"],
    );
    expect(retryTask.resumeSessionId).toBe(n2Session[0]?.session_id ?? undefined);
    expect(retryTask.prompt).toContain(
      "[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。",
    );
    expect(retryTask.prompt).not.toContain("[专家]");
  });

  test("TC-RUN-054 回退重入开启重置上下文：新任务无 resumeSessionId 且含专家块，旧行不变，混合配置逐节点生效", async () => {
    const fixture = await createRunFixture(ctx, graphReviewReset);
    const started = await startRun(ctx, fixture, {
      workspacePath: "/work/review-reset",
      intentMarkdown: "x",
    });
    const runId = started.body.runId as string;
    await completeNextTask(ctx, fixture.token, "step-n1");
    const firstN2 = await completeNextTask(ctx, fixture.token, "step-n2");
    const reviewTask = (await nextTask(ctx, fixture.token))!;
    expect(reviewTask.nodeId).toBe("n3");
    await uploadSessionLog(ctx, fixture.token, reviewTask.taskId, 1);
    const failed = await reportTask(
      ctx,
      fixture.token,
      reviewTask,
      "succeeded",
      "审核意见：需要修改",
      { sessionId: "session-review-1", signals: reviewSignal("fail", "需要修改") },
    );
    expect(failed.status).toBe(200);

    const retryTask = (await nextTask(ctx, fixture.token))!;
    expect(retryTask.nodeId).toBe("n2");
    expect(retryTask.resumeSessionId).toBeUndefined();
    expect(retryTask.prompt).toContain(
      "[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。",
    );
    expect(retryTask.prompt).toContain("驳回理由：需要修改\n\n[专家]\n名称：");
    expect(retryTask.prompt).toContain("[确认通道]");
    expect(retryTask.prompt).toContain("[输出要求]");
    expect(retryTask.prompt).not.toContain("[人工确认]");

    const beforeReport = await ctx.db.query<{ visit: number; session_id: string | null }>(
      "select visit, session_id from run_node where run_id = $1 and node_id = $2 order by visit",
      [runId, "n2"],
    );
    expect(beforeReport).toEqual([
      { visit: 1, session_id: `session-${firstN2.taskId}` },
      { visit: 2, session_id: null },
    ]);

    await uploadSessionLog(ctx, fixture.token, retryTask.taskId, retryTask.attempt);
    const rerun = await reportTask(ctx, fixture.token, retryTask, "succeeded", "返工完成", {
      sessionId: "session-n2-v2",
    });
    expect(rerun.status).toBe(200);
    const afterReport = await ctx.db.query<{ visit: number; session_id: string | null }>(
      "select visit, session_id from run_node where run_id = $1 and node_id = $2 order by visit",
      [runId, "n2"],
    );
    expect(afterReport).toEqual([
      { visit: 1, session_id: `session-${firstN2.taskId}` },
      { visit: 2, session_id: "session-n2-v2" },
    ]);

    // 回退路径混合配置：review 节点未开启重置，仍续跑自己的上一轮 session 且无专家块。
    const reviewRetry = (await nextTask(ctx, fixture.token))!;
    expect(reviewRetry.nodeId).toBe("n3");
    expect(reviewRetry.resumeSessionId).toBe("session-review-1");
    expect(reviewRetry.prompt).toContain("[本次进入]");
    expect(reviewRetry.prompt).not.toContain("[专家]");
    expect(reviewRetry.resultSignal?.kind).toBe("review_verdict");
  });

  test("TC-RUN-007 节点超过 5 次回退重入仍继续派发，不因轮次上限失败", async () => {
    const fixture = await createRunFixture(ctx, graphReview);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/visit-no-limit" });
    const runId = started.body.runId as string;
    await completeNextTask(ctx, fixture.token, "n1");
    await completeNextTask(ctx, fixture.token, "n2");

    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const reviewTask = (await nextTask(ctx, fixture.token))!;
      expect(reviewTask.nodeId).toBe("n3");
      await uploadSessionLog(ctx, fixture.token, reviewTask.taskId, 1);
      const report = await reportTask(
        ctx,
        fixture.token,
        reviewTask,
        "succeeded",
        `审核意见：第 ${attempt} 次不通过`,
        { sessionId: `session-review-${attempt}`, signals: reviewSignal("fail", `第 ${attempt} 次不通过`) },
      );
      expect(report.status).toBe(200);
      const running = await getRun(ctx, runId);
      expect(running.body.state).toBe("running");
      expect(running.body.error ?? null).toBeNull();
      await completeNextTask(ctx, fixture.token, `n2-${attempt}`);
    }

    const passingTask = (await nextTask(ctx, fixture.token))!;
    expect(passingTask.nodeId).toBe("n3");
    await uploadSessionLog(ctx, fixture.token, passingTask.taskId, 1);
    const passed = await reportTask(
      ctx,
      fixture.token,
      passingTask,
      "succeeded",
      "审核通过",
      { sessionId: "session-review-pass", signals: reviewSignal("pass", "审核通过") },
    );
    expect(passed.status).toBe(200);
    await completeNextTask(ctx, fixture.token, "n4-完成");

    const detail = await getRun(ctx, runId);
    expect(detail.body.state).toBe("done");
    expect(detail.body.outcome).toBe("succeeded");
    expect(detail.body.error ?? null).toBeNull();
    const reviews = detail.body.nodes.filter((node: any) => node.nodeId === "n3");
    expect(
      reviews.map((node: any) => node.visit).sort((a: number, b: number) => a - b),
    ).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(reviews.filter((node: any) => node.state === "rejected")).toHaveLength(6);
    expect(reviews.find((node: any) => node.visit === 7)?.state).toBe("succeeded");
    expect(await nextTask(ctx, fixture.token)).toBeNull();
  });

  test("TC-RUN-008 缺日志报结果 409 且不结算；补传后成功；没有 review_verdict 信号时失败，不再解析 message JSON", async () => {
    const fixture = await createRunFixture(ctx, graphReview);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/log-missing" });
    const runId = started.body.runId as string;
    await completeNextTask(ctx, fixture.token, "n1");
    const task = (await nextTask(ctx, fixture.token))!;
    const rejected = await reportTask(ctx, fixture.token, task, "succeeded", "没有日志");
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe("session_log_missing");
    let detail = await getRun(ctx, runId);
    expect(detail.body.nodes.find((node: any) => node.nodeId === "n2").state).toBe("dispatched");

    await uploadSessionLog(ctx, fixture.token, task.taskId, 1);
    const retried = await reportTask(ctx, fixture.token, task, "succeeded", "补传后成功");
    expect(retried.status).toBe(200);
    expect(retried.body).toEqual({ taskId: task.taskId, accepted: true });
    detail = await getRun(ctx, runId);
    expect(detail.body.nodes.find((node: any) => node.nodeId === "n2").state).toBe("succeeded");
    const noSession = await ctx.db.query<{ session_id: string | null }>(
      "select session_id from run_node where run_id = $1 and node_id = $2 and visit = 1",
      [runId, "n2"],
    );
    expect(noSession[0]?.session_id).toBeNull();

    const badFixture = await createRunFixture(ctx, graphReview);
    const badRun = await startRun(ctx, badFixture, { workspacePath: "/work/verdict-invalid" });
    await driveRun(ctx, badFixture, badRun.body.runId, { steps: 2 });
    const reviewTask = (await nextTask(ctx, badFixture.token))!;
    await uploadSessionLog(ctx, badFixture.token, reviewTask.taskId, 1);
    const badReport = await reportTask(
      ctx,
      badFixture.token,
      reviewTask,
      "succeeded",
      '审核意见：{"verdict":"pass","reason":"message 里的旧出口"}',
    );
    expect(badReport.status).toBe(200);
    const badDetail = await getRun(ctx, badRun.body.runId);
    expect(badDetail.body.outcome).toBe("failed");
    expect(badDetail.body.error.code).toBe("verdict_invalid");
    expect(badDetail.body.nodes.find((node: any) => node.nodeId === "n3").state).toBe("failed");
  });
});
