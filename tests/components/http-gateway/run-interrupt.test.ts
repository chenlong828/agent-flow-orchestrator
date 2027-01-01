import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, createTestContext, withRevision, type TestContext } from "../../helpers/app.ts";
import {
  completeNextTask,
  createRunFixture,
  getRun,
  listRuns,
  nextTask,
  reportTask,
  startRun,
  uploadSessionLog,
  type ExecutorTask,
  type RunFixture,
} from "../../helpers/run.ts";
import type { WorkflowGraph } from "../../../src/components/workflow/index.ts";
import { createHttpApp } from "../../../src/components/http-gateway/index.ts";
import { createHealth } from "../../../src/core/platform/index.ts";
import { DatabaseUnavailableError } from "../../../src/core/kernel/index.ts";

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

async function startToN2(
  fixture: RunFixture,
  workspacePath: string,
): Promise<{ runId: string; task: ExecutorTask }> {
  const started = await startRun(ctx, fixture, { workspacePath });
  expect(started.status).toBe(201);
  const runId = started.body.runId as string;
  await completeNextTask(ctx, fixture.token, "n1 完成");
  const task = await nextTask(ctx, fixture.token);
  if (task === null) throw new Error("没有可领取的 n2 任务");
  expect(task.nodeId).toBe("n2");
  return { runId, task };
}

async function uploadAndReport(
  fixture: RunFixture,
  task: ExecutorTask,
  status: "failed" | "timeout" | "cancelled" | "succeeded",
  message: string,
  options: {
    attempt?: number;
    sessionId?: string;
    error?: { class?: string; code: string; message: string };
    signals?: Array<{
      seq: number;
      at: string;
      kind: "review_verdict" | "confirmation_request";
      data: Record<string, unknown>;
    }>;
  } = {},
) {
  const attempt = options.attempt ?? task.attempt;
  const log = await uploadSessionLog(ctx, fixture.token, task.taskId, attempt);
  expect(log.status).toBe(200);
  return reportTask(
    ctx,
    fixture.token,
    { taskId: task.taskId, attempt },
    status,
    message,
    {
      ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
      ...(options.signals === undefined ? {} : { signals: options.signals }),
      ...(options.error === undefined ? {} : { error: options.error }),
    },
  );
}

function resumeCall(
  runId: string,
  nodeId: string,
  options: { body?: unknown; rawBody?: string; headers?: Record<string, string> } = {},
) {
  return call(ctx.app, "POST", `/api/v1/runs/${runId}/nodes/${nodeId}/resume`, options);
}

function cancelCall(
  runId: string,
  options: { body?: unknown; rawBody?: string; headers?: Record<string, string> } = {},
) {
  return call(ctx.app, "POST", `/api/v1/runs/${runId}/cancel`, options);
}

function confirmationSignal(question: string) {
  return [{
    seq: 1,
    at: "2026-11-18T00:00:00.000Z",
    kind: "confirmation_request" as const,
    data: { question },
  }];
}

async function assetRevisions(fixture: RunFixture) {
  const [workflow, expert, harness] = await Promise.all([
    call(ctx.app, "GET", `/api/v1/workflows/${fixture.workflowId}`),
    call(ctx.app, "GET", `/api/v1/experts/${fixture.expertId}`),
    call(ctx.app, "GET", `/api/v1/harnesses/${fixture.harnessId}`),
  ]);
  expect(workflow.status).toBe(200);
  expect(expert.status).toBe(200);
  expect(harness.status).toBe(200);
  return {
    workflowName: workflow.body.name as string,
    workflowRevision: workflow.body.revision as number,
    expertName: expert.body.name as string,
    expertRevision: expert.body.revision as number,
    harnessName: harness.body.name as string,
    harnessRevision: harness.body.revision as number,
  };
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

describe("外部可续跑中断与续跑提示词 API（REQ-0115）", () => {
  test("外部结果进入 waiting_resume(external)；无 session/未命中清单保持既有终态", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const { runId, task } = await startToN2(fixture, "/work/h-ext-route");
    const reported = await uploadAndReport(fixture, task, "failed", "模型网关认证失败", {
      sessionId: "session-ext",
      error: {
        class: "runtime",
        code: "external_gateway_auth_failed",
        message: "-32603: turn failed: 401: authentication_failed",
      },
    });
    expect(reported.status).toBe(200);
    expect(reported.body).toEqual({ taskId: task.taskId, accepted: true });

    const detail = await getRun(ctx, runId);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      state: "waiting_resume",
      outcome: null,
      finishedAt: null,
      error: null,
      interruptKind: "external",
    });
    const node = detail.body.nodes.find((item: any) => item.nodeId === "n2");
    expect(node).toMatchObject({
      state: "waiting_resume",
      interruptKind: "external",
      taskId: task.taskId,
      finishedAt: null,
      resumeCount: 0,
      error: {
        code: "external_gateway_auth_failed",
        message: "-32603: turn failed: 401: authentication_failed",
      },
    });
    expect(await nextTask(ctx, fixture.token)).toBeNull();

    const list = await listRuns(ctx, "?state=waiting_resume&limit=20");
    expect(list.status).toBe(200);
    const item = list.body.items.find((entry: any) => entry.runId === runId);
    expect(item).toMatchObject({ state: "waiting_resume", interruptKind: "external" });
    expect(typeof item.durationMs).toBe("number");
    expect(typeof item.agentRunMs).toBe("number");
    expect(typeof item.humanWaitMs).toBe("number");
    expect(typeof item.otherWaitMs).toBe("number");

    // 外部码但无 session：保持既有 failed 终态。
    const noSessionFixture = await createRunFixture(ctx, graphLinear);
    const noSession = await startToN2(noSessionFixture, "/work/h-ext-nosession");
    const noSessionReport = await uploadAndReport(
      noSessionFixture,
      noSession.task,
      "failed",
      "外部失败无会话",
      {
        error: {
          class: "runtime",
          code: "external_network_failed",
          message: "网络失败",
        },
      },
    );
    expect(noSessionReport.status).toBe(200);
    const noSessionDetail = await getRun(ctx, noSession.runId);
    expect(noSessionDetail.body).toMatchObject({
      state: "done",
      outcome: "failed",
      interruptKind: null,
    });
    expect(
      noSessionDetail.body.nodes.find((item: any) => item.nodeId === "n2"),
    ).toMatchObject({
      state: "failed",
      interruptKind: null,
      error: { code: "external_network_failed" },
    });

    // 未命中清单的 prompt_failed 即使带 session 也保持 failed 终态。
    const unlistedFixture = await createRunFixture(ctx, graphLinear);
    const unlisted = await startToN2(unlistedFixture, "/work/h-ext-unlisted");
    await uploadAndReport(unlistedFixture, unlisted.task, "failed", "内部失败", {
      sessionId: "session-unlisted",
      error: { class: "runtime", code: "prompt_failed", message: "内部失败" },
    });
    const unlistedDetail = await getRun(ctx, unlisted.runId);
    expect(unlistedDetail.body).toMatchObject({
      state: "done",
      outcome: "failed",
      interruptKind: null,
    });
    expect(
      unlistedDetail.body.nodes.find((item: any) => item.nodeId === "n2"),
    ).toMatchObject({ state: "failed", error: { code: "prompt_failed" } });

    // status=failed + class=timeout 的超时类失败也可续跑（interruptKind=timeout）。
    const timeoutFixture = await createRunFixture(ctx, graphLinear);
    const timeoutRun = await startToN2(timeoutFixture, "/work/h-ext-timeoutclass");
    await uploadAndReport(timeoutFixture, timeoutRun.task, "failed", "空闲超时", {
      sessionId: "session-timeoutclass",
      error: { class: "timeout", code: "idle_timeout", message: "空闲超时" },
    });
    const timeoutDetail = await getRun(ctx, timeoutRun.runId);
    expect(timeoutDetail.body).toMatchObject({
      state: "waiting_resume",
      interruptKind: "timeout",
    });
    expect(
      timeoutDetail.body.nodes.find((item: any) => item.nodeId === "n2"),
    ).toMatchObject({
      state: "waiting_resume",
      interruptKind: "timeout",
      error: { code: "idle_timeout", message: "空闲超时" },
    });
  });

  test("续跑提示词：请求体校验、trim/空值、持久化下发、幂等、多次续跑与节点 prompt 追溯", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const { runId, task } = await startToN2(fixture, "/work/h-resume-prompt");
    const originalPrompt = task.prompt;
    await uploadAndReport(fixture, task, "failed", "外部中断", {
      sessionId: "session-h2",
      error: { class: "runtime", code: "external_network_failed", message: "网络失败" },
    });
    expect((await getRun(ctx, runId)).body.state).toBe("waiting_resume");

    const invalidCases: { name: string; options: Parameters<typeof resumeCall>[2]; field: string; reason?: string }[] = [
      {
        name: "非字符串",
        options: { body: { prompt: 123 } },
        field: "prompt",
        reason: "必须是字符串",
      },
      {
        name: "null",
        options: { body: { prompt: null } },
        field: "prompt",
        reason: "必须是字符串",
      },
      {
        name: "对象",
        options: { body: { prompt: { text: "x" } } },
        field: "prompt",
        reason: "必须是字符串",
      },
      {
        name: "超长多字节",
        options: { body: { prompt: "中".repeat(5462) } },
        field: "prompt",
        reason: "不能超过 16384 字节",
      },
      {
        name: "未知字段",
        options: { body: { foo: "bar" } },
        field: "body",
      },
      {
        name: "非法 JSON",
        options: { rawBody: "{bad" },
        field: "body",
      },
      {
        name: "非对象 JSON",
        options: { rawBody: "[]" },
        field: "body",
      },
    ];
    for (const item of invalidCases) {
      const response = await resumeCall(runId, "n2", item.options);
      expect(response.status, item.name).toBe(400);
      expect(response.body.error.code, item.name).toBe("validation_error");
      expect(response.body.error.details.field, item.name).toBe(item.field);
      if (item.reason !== undefined) {
        expect(response.body.error.details.reason, item.name).toBe(item.reason);
      }
    }
    const waitingRow = await ctx.db.one<{
      state: string;
      resume_prompt: string | null;
      attempt: number;
    }>("select state, resume_prompt, attempt from task where id = $1", [task.taskId]);
    expect(waitingRow).toEqual({ state: "done", resume_prompt: null, attempt: 1 });

    const resumed = await resumeCall(runId, "n2", {
      body: { prompt: "  多行提示\n第二行  " },
      headers: { "x-actor": "alice" },
    });
    expect(resumed.status).toBe(200);
    expect(resumed.body.state).toBe("running");
    expect(resumed.body.nodes.find((item: any) => item.nodeId === "n2")).toMatchObject({
      state: "dispatched",
      interruptKind: null,
      resumeCount: 1,
      taskId: task.taskId,
    });

    const continuation = await nextTask(ctx, fixture.token);
    if (continuation === null) throw new Error("没有续跑任务");
    expect(continuation).toMatchObject({
      taskId: task.taskId,
      attempt: 2,
      resumeSessionId: "session-h2",
      resumePrompt: "多行提示\n第二行",
    });
    expect(continuation.prompt).toBe(originalPrompt);
    const taskRow = await ctx.db.one<{
      prompt: string;
      resume_prompt: string | null;
      attempt: number;
      state: string;
    }>("select prompt, resume_prompt, attempt, state from task where id = $1", [task.taskId]);
    expect(taskRow).toEqual({
      prompt: originalPrompt,
      resume_prompt: "多行提示\n第二行",
      attempt: 2,
      state: "dispatched",
    });
    const attemptRows = await ctx.db.query<{
      attempt: number;
      resume_prompt: string | null;
    }>(
      "select attempt, resume_prompt from task_attempt where task_id = $1 order by attempt",
      [task.taskId],
    );
    expect(attemptRows).toEqual([
      { attempt: 1, resume_prompt: null },
      { attempt: 2, resume_prompt: "多行提示\n第二行" },
    ]);

    const prompts = await call(ctx.app, "GET", `/api/v1/runs/${runId}/nodes/n2/prompts`);
    expect(prompts.status).toBe(200);
    expect(prompts.body.items).toHaveLength(1);
    expect(prompts.body.items[0]).toMatchObject({
      visit: 1,
      taskId: task.taskId,
      attempt: 2,
      state: "dispatched",
      prompt: originalPrompt,
      resumePrompt: "多行提示\n第二行",
    });

    // 已派发状态重复续跑幂等：不同提示词不覆盖，不重复重开；非法提示词仍先 400。
    const duplicate = await resumeCall(runId, "n2", { body: { prompt: "应被忽略" } });
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.state).toBe("running");
    expect(duplicate.body.nodes.find((item: any) => item.nodeId === "n2").resumeCount).toBe(1);
    const afterDuplicate = await ctx.db.one<{ resume_prompt: string | null; attempt: number }>(
      "select resume_prompt, attempt from task where id = $1",
      [task.taskId],
    );
    expect(afterDuplicate).toEqual({ resume_prompt: "多行提示\n第二行", attempt: 2 });
    const invalidDispatched = await resumeCall(runId, "n2", { body: { prompt: { x: 1 } } });
    expect(invalidDispatched.status).toBe(400);
    expect(invalidDispatched.body.error).toMatchObject({
      code: "validation_error",
      details: { field: "prompt", reason: "必须是字符串" },
    });

    // 第二次外部中断 + 空请求体：默认继续，清空当前提示词但保留历史 attempt 快照。
    const failed2 = await uploadAndReport(fixture, task, "failed", "上游不可用", {
      attempt: 2,
      sessionId: "session-h2",
      error: {
        class: "runtime",
        code: "external_upstream_unavailable",
        message: "503",
      },
    });
    expect(failed2.status).toBe(200);
    const waiting2 = await getRun(ctx, runId);
    expect(waiting2.body).toMatchObject({
      state: "waiting_resume",
      interruptKind: "external",
    });
    expect(
      waiting2.body.nodes.find((item: any) => item.nodeId === "n2"),
    ).toMatchObject({
      state: "waiting_resume",
      interruptKind: "external",
      resumeCount: 1,
      error: { code: "external_upstream_unavailable", message: "503" },
    });

    const secondResume = await resumeCall(runId, "n2", { body: {} });
    expect(secondResume.status).toBe(200);
    const continuation2 = await nextTask(ctx, fixture.token);
    if (continuation2 === null) throw new Error("没有第二次续跑任务");
    expect(continuation2.taskId).toBe(task.taskId);
    expect(continuation2.attempt).toBe(3);
    expect(continuation2.resumeSessionId).toBe("session-h2");
    expect(Object.hasOwn(continuation2, "resumePrompt")).toBe(false);
    expect(continuation2.prompt).toBe(originalPrompt);
    const taskRow2 = await ctx.db.one<{ resume_prompt: string | null; attempt: number }>(
      "select resume_prompt, attempt from task where id = $1",
      [task.taskId],
    );
    expect(taskRow2).toEqual({ resume_prompt: null, attempt: 3 });
    const attemptRows2 = await ctx.db.query<{ attempt: number; resume_prompt: string | null }>(
      "select attempt, resume_prompt from task_attempt where task_id = $1 order by attempt",
      [task.taskId],
    );
    expect(attemptRows2).toEqual([
      { attempt: 1, resume_prompt: null },
      { attempt: 2, resume_prompt: "多行提示\n第二行" },
      { attempt: 3, resume_prompt: null },
    ]);
    const prompts2 = await call(ctx.app, "GET", `/api/v1/runs/${runId}/nodes/n2/prompts`);
    expect(prompts2.body.items[0]).toMatchObject({
      attempt: 3,
      prompt: originalPrompt,
      resumePrompt: null,
    });
    const detail2 = await getRun(ctx, runId);
    expect(detail2.body.nodes.find((item: any) => item.nodeId === "n2")).toMatchObject({
      state: "dispatched",
      resumeCount: 2,
      interruptKind: null,
    });

    // 第三次外部中断 + 16384 字节边界提示词：可接受并精确下发。
    await uploadAndReport(fixture, task, "failed", "网络失败", {
      attempt: 3,
      sessionId: "session-h2",
      error: { class: "runtime", code: "external_network_failed", message: "网络失败" },
    });
    const boundary = "a".repeat(16384);
    const thirdResume = await resumeCall(runId, "n2", { body: { prompt: boundary } });
    expect(thirdResume.status).toBe(200);
    const continuation3 = await nextTask(ctx, fixture.token);
    if (continuation3 === null) throw new Error("没有第三次续跑任务");
    expect(continuation3).toMatchObject({
      taskId: task.taskId,
      attempt: 4,
      resumeSessionId: "session-h2",
      resumePrompt: boundary,
    });
    expect(continuation3.prompt).toBe(originalPrompt);
    expect(
      (await getRun(ctx, runId)).body.nodes.find((item: any) => item.nodeId === "n2").resumeCount,
    ).toBe(3);
  });

  test("人工暂停运行中：waiting_resume(manual_pause)、actor/timeout、幂等、释放执行位与续跑", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const workspace = "/work/h-pause-running";
    const started = await startRun(ctx, fixture, { workspacePath: workspace });
    const runId = started.body.runId as string;
    const startTask = await nextTask(ctx, fixture.token);
    if (startTask === null) throw new Error("没有 n1 任务");
    expect(startTask.nodeId).toBe("n1");
    const other = await startRun(ctx, fixture, {
      workspacePath: workspace,
      intentMarkdown: "乙",
    });
    expect(other.status).toBe(201);
    expect((await getRun(ctx, other.body.runId)).body.state).toBe("queued");

    const paused = await cancelCall(runId, {
      body: { mode: "pause" },
      headers: { "x-actor": "alice" },
    });
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({
      state: "waiting_resume",
      outcome: null,
      finishedAt: null,
      error: null,
      interruptKind: "manual_pause",
    });
    expect(paused.body.nodes.find((item: any) => item.nodeId === "n1")).toMatchObject({
      state: "waiting_resume",
      interruptKind: "manual_pause",
      taskId: startTask.taskId,
      finishedAt: null,
      resumeCount: 0,
      error: { code: "manual_pause", message: "人工暂停（alice）" },
    });
    const pausedTaskRow = await ctx.db.one<{
      state: string;
      pause_requested_at: string | null;
      cancel_requested_at: string | null;
    }>(
      `select state, pause_requested_at::text, cancel_requested_at::text
         from task where id = $1`,
      [startTask.taskId],
    );
    expect(pausedTaskRow?.state).toBe("dispatched");
    expect(pausedTaskRow?.pause_requested_at).not.toBeNull();
    expect(pausedTaskRow?.cancel_requested_at).not.toBeNull();
    // 暂停任务未结算期间 humanWaitMs 证据不足为 null。
    const pausedDetail = await getRun(ctx, runId);
    expect(pausedDetail.body.humanWaitMs).toBeNull();
    expect(pausedDetail.body.otherWaitMs).toBeNull();

    // 暂停释放执行位：同工作区 queued 运行立即被选中。
    expect((await getRun(ctx, other.body.runId)).body.state).toBe("running");

    const repeated = await cancelCall(runId, {
      body: { mode: "pause" },
      headers: { "x-actor": "bob" },
    });
    expect(repeated.status).toBe(200);
    expect(repeated.body.state).toBe("waiting_resume");
    expect(
      repeated.body.nodes.find((item: any) => item.nodeId === "n1").error.message,
    ).toBe("人工暂停（alice）");
    const repeatedTaskRow = await ctx.db.one<{ pause_requested_at: string | null }>(
      "select pause_requested_at::text from task where id = $1",
      [startTask.taskId],
    );
    expect(repeatedTaskRow?.pause_requested_at).toBe(pausedTaskRow?.pause_requested_at);

    // 在途任务尚未结算前续跑：409 task_not_resumable。
    const tooEarly = await resumeCall(runId, "n1", { body: {} });
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body.error).toMatchObject({
      code: "invalid_state",
      details: { reason: "task_not_resumable" },
    });
    expect((await getRun(ctx, runId)).body.state).toBe("waiting_resume");

    // 迟到 cancelled 结果：保持 waiting_resume(manual_pause)，补写 session。
    const cancelled = await uploadAndReport(fixture, startTask, "cancelled", "已取消", {
      sessionId: "session-h-pause",
      error: { class: "cancelled", code: "manual_pause", message: "人工暂停" },
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toEqual({ taskId: startTask.taskId, accepted: true });
    const afterCancel = await getRun(ctx, runId);
    expect(afterCancel.body).toMatchObject({
      state: "waiting_resume",
      outcome: null,
      finishedAt: null,
      interruptKind: "manual_pause",
    });
    expect(afterCancel.body.nodes.find((item: any) => item.nodeId === "n1")).toMatchObject({
      state: "waiting_resume",
      interruptKind: "manual_pause",
      finishedAt: null,
      error: { code: "manual_pause", message: "人工暂停（alice）" },
    });
    const nodeRow = await ctx.db.one<{ session_id: string | null }>(
      "select session_id from run_node where run_id = $1 and node_id = 'n1' and visit = 1",
      [runId],
    );
    expect(nodeRow?.session_id).toBe("session-h-pause");
    const settledTaskRow = await ctx.db.one<{
      state: string;
      outcome: string;
      pause_requested_at: string | null;
    }>(
      "select state, outcome, pause_requested_at::text from task where id = $1",
      [startTask.taskId],
    );
    expect(settledTaskRow?.state).toBe("done");
    expect(settledTaskRow?.outcome).toBe("cancelled");
    expect(settledTaskRow?.pause_requested_at).not.toBeNull();

    // 续跑先排队（执行位被 other 占用），other 终止后按提示词重开同一 task/session。
    const resumed = await resumeCall(runId, "n1", { body: { prompt: "继续" } });
    expect(resumed.status).toBe(200);
    expect(resumed.body.state).toBe("queued");
    expect(resumed.body.nodes.find((item: any) => item.nodeId === "n1").state).toBe("queued");

    const terminatedOther = await cancelCall(other.body.runId, { body: {} });
    expect(terminatedOther.status).toBe(200);
    expect(terminatedOther.body.state).toBe("done");
    expect(terminatedOther.body.outcome).toBe("cancelled");

    const running = await getRun(ctx, runId);
    expect(running.body).toMatchObject({ state: "running", interruptKind: null });
    expect(running.body.nodes.find((item: any) => item.nodeId === "n1")).toMatchObject({
      state: "dispatched",
      interruptKind: null,
      resumeCount: 1,
      taskId: startTask.taskId,
    });
    const continuation = await nextTask(ctx, fixture.token);
    if (continuation === null) throw new Error("没有暂停后的续跑任务");
    expect(continuation).toMatchObject({
      taskId: startTask.taskId,
      attempt: 2,
      resumeSessionId: "session-h-pause",
      resumePrompt: "继续",
    });
    expect(continuation.prompt).toBe(startTask.prompt);
  });

  test("暂停 no-op 状态矩阵、queued 无任务 409 与 mode 参数校验", async () => {
    // waiting_resume 上暂停 no-op：保留外部原因/错误/任务。
    const extFixture = await createRunFixture(ctx, graphLinear);
    const ext = await startToN2(extFixture, "/work/h-pause-noop-ext");
    await uploadAndReport(extFixture, ext.task, "failed", "外部中断", {
      sessionId: "session-noop-ext",
      error: {
        class: "runtime",
        code: "external_gateway_auth_failed",
        message: "认证失败",
      },
    });
    const pausedExternal = await cancelCall(ext.runId, {
      body: { mode: "pause" },
      headers: { "x-actor": "bob" },
    });
    expect(pausedExternal.status).toBe(200);
    expect(pausedExternal.body).toMatchObject({
      state: "waiting_resume",
      interruptKind: "external",
    });
    expect(
      pausedExternal.body.nodes.find((item: any) => item.nodeId === "n2"),
    ).toMatchObject({
      state: "waiting_resume",
      interruptKind: "external",
      taskId: ext.task.taskId,
      error: { code: "external_gateway_auth_failed", message: "认证失败" },
    });
    const noPauseTask = await ctx.db.one<{ pause_requested_at: string | null }>(
      "select pause_requested_at::text from task where id = $1",
      [ext.task.taskId],
    );
    expect(noPauseTask?.pause_requested_at).toBeNull();

    // 参数校验：mode 非法/未知字段/非 JSON/非对象均 400，状态不变。
    const invalidCancelCases: {
      name: string;
      options: Parameters<typeof cancelCall>[1];
      field: string;
      reason?: string;
    }[] = [
      { name: "非法 mode", options: { body: { mode: "stop" } }, field: "mode" },
      { name: "null mode", options: { body: { mode: null } }, field: "mode" },
      { name: "空串 mode", options: { body: { mode: "" } }, field: "mode" },
      { name: "未知字段", options: { body: { foo: 1 } }, field: "body" },
      { name: "非法 JSON", options: { rawBody: "{oops" }, field: "body" },
      { name: "非对象 JSON", options: { rawBody: "1" }, field: "body" },
    ];
    for (const item of invalidCancelCases) {
      const response = await cancelCall(ext.runId, item.options);
      expect(response.status, item.name).toBe(400);
      expect(response.body.error.code, item.name).toBe("validation_error");
      expect(response.body.error.details.field, item.name).toBe(item.field);
    }
    expect((await getRun(ctx, ext.runId)).body).toMatchObject({
      state: "waiting_resume",
      interruptKind: "external",
    });

    // waiting_confirm 上暂停 no-op：保留确认请求/session，之后仍可提交决策。
    const confirmFixture = await createRunFixture(ctx, graphLinear);
    const confirm = await startToN2(confirmFixture, "/work/h-pause-noop-confirm");
    await uploadAndReport(confirmFixture, confirm.task, "succeeded", "需要确认", {
      sessionId: "session-noop-confirm",
      signals: confirmationSignal("是否继续？"),
    });
    const beforeConfirm = await getRun(ctx, confirm.runId);
    expect(beforeConfirm.body.state).toBe("waiting_confirm");
    const pausedConfirm = await cancelCall(confirm.runId, {
      body: { mode: "pause" },
      headers: { "x-actor": "bob" },
    });
    expect(pausedConfirm.status).toBe(200);
    expect(pausedConfirm.body.state).toBe("waiting_confirm");
    expect(
      pausedConfirm.body.nodes.find((item: any) => item.nodeId === "n2"),
    ).toMatchObject({
      state: "waiting_confirm",
      taskId: confirm.task.taskId,
      verdict: { kind: "confirmation_request", question: "是否继续？" },
    });
    const decided = await call(
      ctx.app,
      "POST",
      `/api/v1/runs/${confirm.runId}/nodes/n2/decision`,
      { body: { decision: "pass", comment: "继续" } },
    );
    expect(decided.status).toBe(200);
    expect(decided.body.state).toBe("running");

    // done 上暂停 no-op。
    const doneFixture = await createRunFixture(ctx, graphLinear);
    const doneStarted = await startRun(ctx, doneFixture, {
      workspacePath: "/work/h-pause-noop-done",
    });
    const doneRunId = doneStarted.body.runId as string;
    await completeNextTask(ctx, doneFixture.token, "n1");
    await completeNextTask(ctx, doneFixture.token, "n2");
    await completeNextTask(ctx, doneFixture.token, "n3");
    expect((await getRun(ctx, doneRunId)).body.state).toBe("done");
    const pausedDone = await cancelCall(doneRunId, {
      body: { mode: "pause" },
      headers: { "x-actor": "bob" },
    });
    expect(pausedDone.status).toBe(200);
    expect(pausedDone.body).toMatchObject({ state: "done", outcome: "succeeded" });

    // queued 且当前节点无 task：409 pause_not_supported，不改状态。
    const queueFixture = await createRunFixture(ctx, graphLinear);
    const workspace = "/work/h-pause-queued-empty";
    const first = await startRun(ctx, queueFixture, { workspacePath: workspace });
    expect(first.status).toBe(201);
    const second = await startRun(ctx, queueFixture, {
      workspacePath: workspace,
      intentMarkdown: "乙",
    });
    expect(second.status).toBe(201);
    const queuedDetail = await getRun(ctx, second.body.runId);
    expect(queuedDetail.body.state).toBe("queued");
    expect(queuedDetail.body.nodes[0]).toMatchObject({ state: "queued", taskId: null });
    const rejected = await cancelCall(second.body.runId, {
      body: { mode: "pause" },
      headers: { "x-actor": "alice" },
    });
    expect(rejected.status).toBe(409);
    expect(rejected.body.error).toMatchObject({
      code: "invalid_state",
      details: { reason: "pause_not_supported" },
    });
    const stillQueued = await getRun(ctx, second.body.runId);
    expect(stillQueued.body.state).toBe("queued");
    expect(stillQueued.body.nodes[0]).toMatchObject({ state: "queued", taskId: null });
    const tasksForSecond = await ctx.db.query<{ id: string }>(
      "select id from task where run_id = $1",
      [second.body.runId],
    );
    expect(tasksForSecond).toEqual([]);
    const terminatedQueued = await cancelCall(second.body.runId, { body: {} });
    expect(terminatedQueued.status).toBe(200);
    expect(terminatedQueued.body).toMatchObject({ state: "done", outcome: "cancelled" });
  });

  test("排队窗口暂停：续跑排队撤回为 waiting_resume、确认答复排队退回 waiting_confirm", async () => {
    // 续跑排队窗口撤回：恢复原 timeout 原因/error，丢弃待下发提示词，续跑次数不增。
    const fixture = await createRunFixture(ctx, graphLinear);
    const workspace = "/work/h-pause-queued-resume";
    const { runId, task } = await startToN2(fixture, workspace);
    const timedOut = await uploadAndReport(fixture, task, "timeout", "执行超时", {
      sessionId: "session-h-queue",
    });
    expect(timedOut.status).toBe(200);
    expect((await getRun(ctx, runId)).body).toMatchObject({
      state: "waiting_resume",
      interruptKind: "timeout",
    });
    const busy = await startRun(ctx, fixture, {
      workspacePath: workspace,
      intentMarkdown: "占用",
    });
    expect(busy.status).toBe(201);
    expect((await getRun(ctx, busy.body.runId)).body.state).toBe("running");

    const queuedResume = await resumeCall(runId, "n2", { body: { prompt: "待下发" } });
    expect(queuedResume.status).toBe(200);
    expect(queuedResume.body.state).toBe("queued");
    const queuedRow = await ctx.db.one<{
      state: string;
      interrupt_kind: string | null;
      resume_prompt: string | null;
      task_id: string | null;
    }>(
      `select state, interrupt_kind, resume_prompt, task_id
         from run_node where run_id = $1 and node_id = 'n2' and visit = 1`,
      [runId],
    );
    expect(queuedRow).toEqual({
      state: "queued",
      interrupt_kind: "timeout",
      resume_prompt: "待下发",
      task_id: task.taskId,
    });

    const invalidQueued = await resumeCall(runId, "n2", { body: { prompt: 123 } });
    expect(invalidQueued.status).toBe(400);
    expect(invalidQueued.body.error).toMatchObject({
      code: "validation_error",
      details: { field: "prompt" },
    });
    // 已排队幂等：不同提示词不覆盖已持久化的待下发值，不重复入队。
    const duplicateQueued = await resumeCall(runId, "n2", {
      body: { prompt: "覆盖尝试" },
    });
    expect(duplicateQueued.status).toBe(200);
    expect(duplicateQueued.body.state).toBe("queued");
    const stillPrompt = await ctx.db.one<{ resume_prompt: string | null }>(
      "select resume_prompt from run_node where run_id = $1 and node_id = 'n2' and visit = 1",
      [runId],
    );
    expect(stillPrompt?.resume_prompt).toBe("待下发");

    const withdrawn = await cancelCall(runId, {
      body: { mode: "pause" },
      headers: { "x-actor": "carol" },
    });
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body).toMatchObject({
      state: "waiting_resume",
      interruptKind: "timeout",
    });
    expect(withdrawn.body.nodes.find((item: any) => item.nodeId === "n2")).toMatchObject({
      state: "waiting_resume",
      interruptKind: "timeout",
      taskId: task.taskId,
      finishedAt: null,
      resumeCount: 0,
      error: { code: "timeout", message: "执行超时" },
    });
    const withdrawnRow = await ctx.db.one<{
      resume_prompt: string | null;
      interrupt_kind: string | null;
      task_id: string | null;
    }>(
      `select task_id, interrupt_kind, resume_prompt
         from run_node where run_id = $1 and node_id = 'n2' and visit = 1`,
      [runId],
    );
    expect(withdrawnRow).toEqual({
      task_id: task.taskId,
      interrupt_kind: "timeout",
      resume_prompt: null,
    });
    const taskRow = await ctx.db.one<{
      state: string;
      outcome: string;
      pause_requested_at: string | null;
    }>(
      "select state, outcome, pause_requested_at::text from task where id = $1",
      [task.taskId],
    );
    expect(taskRow).toEqual({ state: "done", outcome: "failed", pause_requested_at: null });
    expect((await getRun(ctx, busy.body.runId)).body.state).toBe("running");

    // 重新续跑并按持久化提示词在 busy 终止后重开。
    const requeued = await resumeCall(runId, "n2", { body: { prompt: "新提示" } });
    expect(requeued.status).toBe(200);
    expect(requeued.body.state).toBe("queued");
    await ctx.runService.resumePending();
    expect((await getRun(ctx, runId)).body.state).toBe("queued");
    const terminatedBusy = await cancelCall(busy.body.runId, { body: {} });
    expect(terminatedBusy.status).toBe(200);
    const resumed = await getRun(ctx, runId);
    expect(resumed.body).toMatchObject({ state: "running", interruptKind: null });
    expect(resumed.body.nodes.find((item: any) => item.nodeId === "n2")).toMatchObject({
      state: "dispatched",
      resumeCount: 1,
      taskId: task.taskId,
    });
    const continuation = await nextTask(ctx, fixture.token);
    if (continuation === null) throw new Error("没有续跑任务");
    expect(continuation).toMatchObject({
      taskId: task.taskId,
      attempt: 2,
      resumeSessionId: "session-h-queue",
      resumePrompt: "新提示",
    });

    // 确认答复排队退回 waiting_confirm：丢弃待派发答复，保留问题/session，需重新提交决定。
    const confirmFixture = await createRunFixture(ctx, graphLinear);
    const confirmWorkspace = "/work/h-pause-queued-confirm";
    const confirm = await startToN2(confirmFixture, confirmWorkspace);
    await uploadAndReport(confirmFixture, confirm.task, "succeeded", "需要确认", {
      sessionId: "session-h-confirm-queue",
      signals: confirmationSignal("是否修改？"),
    });
    expect((await getRun(ctx, confirm.runId)).body.state).toBe("waiting_confirm");
    const confirmBusy = await startRun(ctx, confirmFixture, {
      workspacePath: confirmWorkspace,
      intentMarkdown: "占用",
    });
    expect(confirmBusy.status).toBe(201);
    expect((await getRun(ctx, confirmBusy.body.runId)).body.state).toBe("running");

    const queuedAnswer = await call(
      ctx.app,
      "POST",
      `/api/v1/runs/${confirm.runId}/nodes/n2/decision`,
      { body: { decision: "pass", comment: "允许" } },
    );
    expect(queuedAnswer.status).toBe(200);
    expect(queuedAnswer.body.state).toBe("queued");
    const answerRow = await ctx.db.one<{
      pending_answer: unknown;
      verdict: unknown;
      session_id: string | null;
      task_id: string | null;
    }>(
      `select pending_answer, verdict, session_id, task_id
         from run_node where run_id = $1 and node_id = 'n2' and visit = 1`,
      [confirm.runId],
    );
    expect(answerRow?.pending_answer).not.toBeNull();
    expect(answerRow?.verdict).toMatchObject({ kind: "confirmation_request", question: "是否修改？" });
    expect(answerRow?.session_id).toBe("session-h-confirm-queue");
    expect(answerRow?.task_id).toBe(confirm.task.taskId);

    const reverted = await cancelCall(confirm.runId, {
      body: { mode: "pause" },
      headers: { "x-actor": "dave" },
    });
    expect(reverted.status).toBe(200);
    expect(reverted.body.state).toBe("waiting_confirm");
    expect(
      reverted.body.nodes.find((item: any) => item.nodeId === "n2"),
    ).toMatchObject({
      state: "waiting_confirm",
      taskId: confirm.task.taskId,
      verdict: { kind: "confirmation_request", question: "是否修改？" },
    });
    const revertedRow = await ctx.db.one<{
      pending_answer: unknown;
      verdict: unknown;
      session_id: string | null;
      task_id: string | null;
      interrupt_kind: string | null;
      resume_prompt: string | null;
    }>(
      `select pending_answer, verdict, session_id, task_id, interrupt_kind, resume_prompt
         from run_node where run_id = $1 and node_id = 'n2' and visit = 1`,
      [confirm.runId],
    );
    expect(revertedRow).toEqual({
      pending_answer: null,
      verdict: { kind: "confirmation_request", question: "是否修改？" },
      session_id: "session-h-confirm-queue",
      task_id: confirm.task.taskId,
      interrupt_kind: null,
      resume_prompt: null,
    });

    const decidedAgain = await call(
      ctx.app,
      "POST",
      `/api/v1/runs/${confirm.runId}/nodes/n2/decision`,
      { body: { decision: "pass", comment: "允许" } },
    );
    expect(decidedAgain.status).toBe(200);
    expect(decidedAgain.body.state).toBe("queued");
    const terminatedConfirmBusy = await cancelCall(confirmBusy.body.runId, { body: {} });
    expect(terminatedConfirmBusy.status).toBe(200);
    const dispatchedConfirm = await getRun(ctx, confirm.runId);
    expect(dispatchedConfirm.body.state).toBe("running");
    const newTask = await nextTask(ctx, confirmFixture.token);
    if (newTask === null) throw new Error("没有确认续跑任务");
    expect(newTask.taskId).not.toBe(confirm.task.taskId);
    expect(newTask.resumeSessionId).toBe("session-h-confirm-queue");
    expect(newTask.prompt).toContain("[人工确认]");
    expect(newTask.prompt).toContain("是否修改？");
    expect(newTask.prompt).toContain("允许");
    expect(
      dispatchedConfirm.body.nodes.find((item: any) => item.nodeId === "n2"),
    ).toMatchObject({ state: "dispatched", taskId: newTask.taskId, resumeCount: 0 });
  });

  test("暂停无会话保持等待、resume 409 session_missing；彻底终止覆盖暂停意图并清标记", async () => {
    // 无会话暂停：保持 waiting_resume(manual_pause)，resume 返回 session_missing，可彻底终止。
    const noSessionFixture = await createRunFixture(ctx, graphLinear);
    const noSession = await startRun(ctx, noSessionFixture, {
      workspacePath: "/work/h-pause-nosession",
    });
    const noSessionRunId = noSession.body.runId as string;
    const noSessionTask = await nextTask(ctx, noSessionFixture.token);
    if (noSessionTask === null) throw new Error("没有任务");
    const pausedNoSession = await cancelCall(noSessionRunId, {
      body: { mode: "pause" },
      headers: { "x-actor": "eve" },
    });
    expect(pausedNoSession.status).toBe(200);
    expect(pausedNoSession.body).toMatchObject({
      state: "waiting_resume",
      interruptKind: "manual_pause",
    });
    const cancelledNoSession = await uploadAndReport(
      noSessionFixture,
      noSessionTask,
      "cancelled",
      "已取消",
      { error: { class: "cancelled", code: "manual_pause", message: "人工暂停" } },
    );
    expect(cancelledNoSession.status).toBe(200);
    const waitingNoSession = await getRun(ctx, noSessionRunId);
    expect(waitingNoSession.body).toMatchObject({
      state: "waiting_resume",
      outcome: null,
      finishedAt: null,
      interruptKind: "manual_pause",
    });
    const noSessionRow = await ctx.db.one<{ session_id: string | null }>(
      "select session_id from run_node where run_id = $1 and node_id = 'n1' and visit = 1",
      [noSessionRunId],
    );
    expect(noSessionRow?.session_id).toBeNull();
    const missingSession = await resumeCall(noSessionRunId, "n1", { body: {} });
    expect(missingSession.status).toBe(409);
    expect(missingSession.body.error).toMatchObject({
      code: "invalid_state",
      details: { reason: "session_missing" },
    });
    const terminatedNoSession = await cancelCall(noSessionRunId, {
      body: { mode: "terminate" },
    });
    expect(terminatedNoSession.status).toBe(200);
    expect(terminatedNoSession.body).toMatchObject({
      state: "done",
      outcome: "cancelled",
    });
    expect(
      terminatedNoSession.body.nodes.find((item: any) => item.nodeId === "n1"),
    ).toMatchObject({
      state: "failed",
      error: { code: "cancelled", message: "运行已取消" },
    });
    const afterTerminate = await resumeCall(noSessionRunId, "n1", { body: {} });
    expect(afterTerminate.status).toBe(409);
    expect(afterTerminate.body.error).toMatchObject({
      code: "invalid_state",
      details: { reason: "node_not_waiting_resume" },
    });

    // 暂停已收到 cancelled 且带会话，再彻底终止：清掉 task 暂停标记，任务不可再重开。
    const withSessionFixture = await createRunFixture(ctx, graphLinear);
    const withSession = await startRun(ctx, withSessionFixture, {
      workspacePath: "/work/h-terminate-over-pause",
    });
    const withSessionRunId = withSession.body.runId as string;
    const withSessionTask = await nextTask(ctx, withSessionFixture.token);
    if (withSessionTask === null) throw new Error("没有任务");
    await cancelCall(withSessionRunId, {
      body: { mode: "pause" },
      headers: { "x-actor": "eve" },
    });
    await uploadAndReport(withSessionFixture, withSessionTask, "cancelled", "已取消", {
      sessionId: "session-h-terminate",
      error: { class: "cancelled", code: "manual_pause", message: "人工暂停" },
    });
    const beforeTerminate = await ctx.db.one<{ pause_requested_at: string | null }>(
      "select pause_requested_at::text from task where id = $1",
      [withSessionTask.taskId],
    );
    expect(beforeTerminate?.pause_requested_at).not.toBeNull();
    const terminated = await cancelCall(withSessionRunId, {
      body: { mode: "terminate" },
      headers: { "x-actor": "frank" },
    });
    expect(terminated.status).toBe(200);
    expect(terminated.body).toMatchObject({ state: "done", outcome: "cancelled" });
    expect(
      terminated.body.nodes.find((item: any) => item.nodeId === "n1"),
    ).toMatchObject({
      state: "failed",
      error: { code: "cancelled", message: "运行已取消" },
    });
    const afterTerminateTask = await ctx.db.one<{
      state: string;
      outcome: string;
      pause_requested_at: string | null;
    }>(
      "select state, outcome, pause_requested_at::text from task where id = $1",
      [withSessionTask.taskId],
    );
    expect(afterTerminateTask).toEqual({
      state: "done",
      outcome: "cancelled",
      pause_requested_at: null,
    });
    await expect(
      ctx.scheduler.resumeTask(withSessionFixture.clientId, withSessionTask.taskId, "session-h-terminate"),
    ).rejects.toMatchObject({
      code: "invalid_state",
      details: { reason: "task_not_resumable" },
    });
    const donePause = await cancelCall(withSessionRunId, { body: { mode: "pause" } });
    expect(donePause.status).toBe(200);
    expect(donePause.body).toMatchObject({ state: "done", outcome: "cancelled" });
    const doneTerminate = await cancelCall(withSessionRunId, { body: {} });
    expect(doneTerminate.status).toBe(200);
    expect(doneTerminate.body).toMatchObject({ state: "done", outcome: "cancelled" });
  });

  test("重启恢复：waiting_resume 不自动续跑/终止；queued 续跑提示词持久化可恢复", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const { runId, task } = await startToN2(fixture, "/work/h-restart-waiting");
    await uploadAndReport(fixture, task, "failed", "外部中断", {
      sessionId: "session-h-restart",
      error: {
        class: "runtime",
        code: "external_upstream_unavailable",
        message: "503",
      },
    });
    expect((await getRun(ctx, runId)).body.state).toBe("waiting_resume");
    await ctx.runService.resumePending();
    const stillWaiting = await getRun(ctx, runId);
    expect(stillWaiting.body).toMatchObject({
      state: "waiting_resume",
      interruptKind: "external",
    });
    expect(await nextTask(ctx, fixture.token)).toBeNull();
    const waitingTask = await ctx.db.one<{ resume_prompt: string | null; state: string }>(
      "select resume_prompt, state from task where id = $1",
      [task.taskId],
    );
    expect(waitingTask).toEqual({ resume_prompt: null, state: "done" });

    // 人工暂停等待继续同样不自动续跑/终止。
    const pauseFixture = await createRunFixture(ctx, graphLinear);
    const pauseStarted = await startRun(ctx, pauseFixture, {
      workspacePath: "/work/h-restart-pause",
    });
    const pauseRunId = pauseStarted.body.runId as string;
    const pauseTask = await nextTask(ctx, pauseFixture.token);
    if (pauseTask === null) throw new Error("没有任务");
    await cancelCall(pauseRunId, { body: { mode: "pause" } });
    await uploadAndReport(pauseFixture, pauseTask, "cancelled", "已取消", {
      sessionId: "session-h-restart-pause",
      error: { class: "cancelled", code: "manual_pause", message: "人工暂停" },
    });
    expect((await getRun(ctx, pauseRunId)).body.state).toBe("waiting_resume");
    await ctx.runService.resumePending();
    const pauseAfterRestart = await getRun(ctx, pauseRunId);
    expect(pauseAfterRestart.body).toMatchObject({
      state: "waiting_resume",
      outcome: null,
      interruptKind: "manual_pause",
    });
  });

  test("等待期活跃引用/归档脱钩与计时字段回归", async () => {
    // 外部中断等待期：活跃引用阻止删除，不归档；终止后脱钩并可归档。
    const extFixture = await createRunFixture(ctx, graphLinear);
    const extAssets = await assetRevisions(extFixture);
    const ext = await startToN2(extFixture, "/work/h-refs-ext");
    await uploadAndReport(extFixture, ext.task, "failed", "外部中断", {
      sessionId: "session-h-refs",
      error: {
        class: "runtime",
        code: "external_gateway_auth_failed",
        message: "认证失败",
      },
    });
    const extDetail = await getRun(ctx, ext.runId);
    expect(extDetail.body).toMatchObject({
      state: "waiting_resume",
      interruptKind: "external",
      archiveState: "none",
    });
    expect(typeof extDetail.body.humanWaitMs).toBe("number");
    expect(extDetail.body.humanWaitMs).toBeGreaterThanOrEqual(0);
    expect(await ctx.runService.archiveRequestsFor(extFixture.clientId)).toEqual([]);

    for (const [path, revision] of [
      [`/api/v1/workflows/${extFixture.workflowId}`, extAssets.workflowRevision],
      [`/api/v1/harnesses/${extFixture.harnessId}`, extAssets.harnessRevision],
      [`/api/v1/experts/${extFixture.expertId}`, extAssets.expertRevision],
    ] as const) {
      const blocked = await call(ctx.app, "DELETE", path, { headers: withRevision(revision) });
      expect(blocked.status).toBe(409);
      expect(blocked.body.error.code).toBe("referenced");
      expect(blocked.body.error.details.references).toContainEqual(
        expect.objectContaining({ type: "run", id: ext.runId }),
      );
    }

    const terminatedExt = await cancelCall(ext.runId, { body: { mode: "terminate" } });
    expect(terminatedExt.status).toBe(200);
    expect(terminatedExt.body).toMatchObject({
      state: "done",
      outcome: "cancelled",
      archiveState: "pending",
    });
    const archiveRequests = await ctx.runService.archiveRequestsFor(extFixture.clientId);
    expect(archiveRequests.map((item: { runId: string }) => item.runId)).toContain(ext.runId);
    for (const [path, revision] of [
      [`/api/v1/workflows/${extFixture.workflowId}`, extAssets.workflowRevision],
      [`/api/v1/harnesses/${extFixture.harnessId}`, extAssets.harnessRevision],
      [`/api/v1/experts/${extFixture.expertId}`, extAssets.expertRevision],
    ] as const) {
      const deleted = await call(ctx.app, "DELETE", path, { headers: withRevision(revision) });
      expect(deleted.status).toBe(204);
    }
    const detached = await getRun(ctx, ext.runId);
    expect(detached.status).toBe(200);
    expect(detached.body.workflowName).toBe(extAssets.workflowName);
    expect(detached.body.harnessName).toBe(extAssets.harnessName);
    expect(detached.body.nodes.every((node: any) => node.expertName === extAssets.expertName)).toBe(true);

    // 人工暂停等待期同样是活跃运行：阻止删除，终止后脱钩。
    const pauseFixture = await createRunFixture(ctx, graphLinear);
    const pauseAssets = await assetRevisions(pauseFixture);
    const pauseStarted = await startRun(ctx, pauseFixture, {
      workspacePath: "/work/h-refs-pause",
    });
    const pauseRunId = pauseStarted.body.runId as string;
    const pauseTask = await nextTask(ctx, pauseFixture.token);
    if (pauseTask === null) throw new Error("没有任务");
    const paused = await cancelCall(pauseRunId, {
      body: { mode: "pause" },
      headers: { "x-actor": "alice" },
    });
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({
      state: "waiting_resume",
      interruptKind: "manual_pause",
      archiveState: "none",
    });
    expect(paused.body.humanWaitMs).toBeNull();
    const blockedPause = await call(
      ctx.app,
      "DELETE",
      `/api/v1/harnesses/${pauseFixture.harnessId}`,
      { headers: withRevision(pauseAssets.harnessRevision) },
    );
    expect(blockedPause.status).toBe(409);
    expect(blockedPause.body.error.details.references).toContainEqual(
      expect.objectContaining({ type: "run", id: pauseRunId }),
    );
    const terminatedPause = await cancelCall(pauseRunId, { body: { mode: "terminate" } });
    expect(terminatedPause.status).toBe(200);
    expect(terminatedPause.body).toMatchObject({ state: "done", outcome: "cancelled" });
    const deletedPauseHarness = await call(
      ctx.app,
      "DELETE",
      `/api/v1/harnesses/${pauseFixture.harnessId}`,
      { headers: withRevision(pauseAssets.harnessRevision) },
    );
    expect(deletedPauseHarness.status).toBe(204);
  });

  test("404 与 503 错误映射：未知运行 404、数据库不可用 503 service_unavailable", async () => {
    const unknownRunId = "0191f2f0-0000-7000-8000-000000000000";
    const missingCancel = await cancelCall(unknownRunId, { body: { mode: "pause" } });
    expect(missingCancel.status).toBe(404);
    expect(missingCancel.body.error.code).toBe("run_not_found");
    const missingResume = await resumeCall(unknownRunId, "n1", { body: { prompt: "继续" } });
    expect(missingResume.status).toBe(404);
    expect(missingResume.body.error.code).toBe("run_not_found");

    const brokenRunService = {
      ...ctx.runService,
      cancel: async () => {
        throw new DatabaseUnavailableError("连接池耗尽");
      },
      resumeNode: async () => {
        throw new DatabaseUnavailableError("连接池耗尽");
      },
    };
    const brokenApp = createHttpApp({
      catalog: ctx.catalog,
      backend: ctx.backend,
      executorPollHoldMs: 20,
      executorAuth: "on",
      harnessService: ctx.harnessService,
      toolService: ctx.toolService,
      skillDraftService: ctx.skillDraftService,
      skillImportService: ctx.skillImportService,
      expertService: ctx.expertService,
      workflowService: ctx.workflowService,
      bundleService: ctx.bundleService,
      runService: brokenRunService,
      triggerService: ctx.triggerService,
      predefinedTaskService: ctx.predefinedTaskService,
      health: createHealth(ctx.db),
      actor: "tester",
    });
    const unavailableCancel = await call(
      brokenApp,
      "POST",
      `/api/v1/runs/${unknownRunId}/cancel`,
      { body: { mode: "pause" } },
    );
    expect(unavailableCancel.status).toBe(503);
    expect(unavailableCancel.body.error).toMatchObject({
      code: "service_unavailable",
      message: "连接池耗尽",
    });
    const unavailableResume = await call(
      brokenApp,
      "POST",
      `/api/v1/runs/${unknownRunId}/nodes/n1/resume`,
      { body: { prompt: "继续" } },
    );
    expect(unavailableResume.status).toBe(503);
    expect(unavailableResume.body.error).toMatchObject({
      code: "service_unavailable",
      message: "连接池耗尽",
    });
  });
});
