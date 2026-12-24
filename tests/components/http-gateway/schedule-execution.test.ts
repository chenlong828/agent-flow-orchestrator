import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  completeNextTask,
  createRunFixture,
  driveRun,
  getRun,
} from "../../helpers/run.ts";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import {
  call,
  createTestContext,
  withRevision,
  type TestContext,
} from "../../helpers/app.ts";
import { mutableClock } from "../../helpers/fakes.ts";
import type { TimerRecurrence } from "../../../src/components/trigger/index.ts";
import type { WorkflowGraph } from "../../../src/components/workflow/index.ts";

const BASE = "2026-02-01T00:00:00.000Z";
let ctx: TestContext;
const clock = mutableClock(BASE);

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

async function createTrigger(
  name: string,
  recurrence: TimerRecurrence,
): Promise<{ id: string; revision: number }> {
  const response = await call(ctx.app, "POST", "/api/v1/triggers", {
    body: {
      name,
      type: "timer",
      config: { timezone: "Asia/Shanghai", recurrence },
    },
  });
  expect(response.status).toBe(201);
  return response.body as { id: string; revision: number };
}

async function createTask(input: {
  name: string;
  triggerId: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentTemplate: string;
  enabled?: boolean;
}): Promise<{ id: string; revision: number }> {
  const response = await call(ctx.app, "POST", "/api/v1/scheduled-tasks", {
    body: {
      name: input.name,
      triggerId: input.triggerId,
      workflowId: input.workflowId,
      harnessId: input.harnessId,
      workspacePath: input.workspacePath,
      intentTemplate: input.intentTemplate,
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    },
  });
  expect(response.status).toBe(201);
  return response.body as { id: string; revision: number };
}

async function fireDue(): Promise<void> {
  await ctx.triggerService.tick();
  await ctx.scheduleTaskService.tick();
}

async function executionsOf(taskId: string): Promise<any> {
  const response = await call(ctx.app, "GET", `/api/v1/scheduled-tasks/${taskId}/executions`);
  expect(response.status).toBe(200);
  return response.body;
}

async function triggerDetail(id: string): Promise<any> {
  const response = await call(ctx.app, "GET", `/api/v1/triggers/${id}`);
  expect(response.status).toBe(200);
  return response.body;
}

async function runsOf(workflowId: string): Promise<any> {
  const response = await call(ctx.app, "GET", `/api/v1/runs?workflowId=${workflowId}`);
  expect(response.status).toBe(200);
  return response.body;
}

beforeAll(async () => {
  ctx = await createTestContext({ clock });
});

beforeEach(async () => {
  await resetBusinessData();
  clock.set(BASE);
});

afterAll(async () => {
  await closeTestDb();
});

describe("SCN-0315 计划任务触发、手动执行与结果查看", () => {
  test("TC-SCH-005 到期触发按启用任务建执行记录并启动运行，宏按预定时刻渲染", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const trigger = await createTrigger("自动触发", { kind: "daily", time: "09:00" });
    const first = await createTask({
      name: "自动任务一",
      triggerId: trigger.id,
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/schedule-a",
      intentTemplate: "日期 {{date}} 时间 {{time}} 日期时间 {{datetime}} 目录 {{workspacePath}} 未知 {{unknown}}",
    });
    const second = await createTask({
      name: "自动任务二",
      triggerId: trigger.id,
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/schedule-b",
      intentTemplate: "第二任务 {{workspacePath}}",
    });
    const disabled = await createTask({
      name: "停用任务",
      triggerId: trigger.id,
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/schedule-disabled",
      intentTemplate: "不应启动",
      enabled: false,
    });

    clock.set("2026-02-01T01:00:00.000Z");
    await fireDue();

    const firstExecutions = await executionsOf(first.id);
    expect(firstExecutions.total).toBe(1);
    expect(firstExecutions.items[0].scheduledFor).toBe("2026-02-01T01:00:00.000Z");
    expect(firstExecutions.items[0].state).toBe("started");
    const secondExecutions = await executionsOf(second.id);
    expect(secondExecutions.total).toBe(1);
    expect(secondExecutions.items[0].state).toBe("started");
    expect((await executionsOf(disabled.id)).total).toBe(0);

    const firstRun = await getRun(ctx, firstExecutions.items[0].runId);
    expect(firstRun.status).toBe(200);
    expect(firstRun.body.autoConfirm).toBe(false);
    expect(firstRun.body.workspacePath).toBe("/work/schedule-a");
    expect(firstRun.body.workflowId).toBe(fixture.workflowId);
    expect(firstRun.body.harnessId).toBe(fixture.harnessId);
    expect(firstRun.body.intentMarkdown).toBe(
      "日期 2026-02-01 时间 09:00:00 日期时间 2026-02-01T09:00:00+08:00 目录 /work/schedule-a 未知 {{unknown}}",
    );
    const secondRun = await getRun(ctx, secondExecutions.items[0].runId);
    expect(secondRun.status).toBe(200);
    expect(secondRun.body.intentMarkdown).toBe("第二任务 /work/schedule-b");

    expect((await runsOf(fixture.workflowId)).total).toBe(2);
    expect((await triggerDetail(trigger.id)).nextFireAt).toBe("2026-02-02T01:00:00.000Z");
  });

  test("TC-SCH-006 上一轮等待人工时下一次触发仍新建运行，且使用释放的执行位", async () => {
    const fixture = await createRunFixture(ctx, graphConfirm);
    const trigger = await createTrigger("人工等待触发", { kind: "daily", time: "09:00" });
    const task = await createTask({
      name: "人工等待任务",
      triggerId: trigger.id,
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/schedule-human",
      intentTemplate: "人工等待 {{date}}",
    });

    clock.set("2026-02-01T01:00:00.000Z");
    await fireDue();
    const firstExecutions = await executionsOf(task.id);
    const firstRunId = firstExecutions.items[0].runId as string;
    await completeNextTask(ctx, fixture.token, "n1 完成");
    const waiting = await getRun(ctx, firstRunId);
    expect(waiting.body.state).toBe("waiting_confirm");

    clock.set("2026-02-02T01:00:00.000Z");
    await fireDue();
    const executions = await executionsOf(task.id);
    expect(executions.total).toBe(2);
    const second = executions.items.find(
      (item: any) => item.scheduledFor === "2026-02-02T01:00:00.000Z",
    );
    expect(second?.scheduledFor).toBe("2026-02-02T01:00:00.000Z");
    if (second?.runId === undefined || second.runId === null) {
      throw new Error("第二次触发没有 runId");
    }
    const secondRun = await getRun(ctx, second.runId);
    expect(secondRun.body.state).toBe("running");
    expect(secondRun.body.autoConfirm).toBe(false);
    expect((await getRun(ctx, firstRunId)).body.state).toBe("waiting_confirm");
  });

  test("TC-SCH-007 手动执行传宏时间立即启动、不写执行记录，停用状态仍可执行并可查看结果", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const trigger = await createTrigger("手动触发", { kind: "daily", time: "09:00" });
    const disabledTrigger = await call(
      ctx.app,
      "PATCH",
      `/api/v1/triggers/${trigger.id}/enabled`,
      { headers: withRevision(trigger.revision), body: { enabled: false } },
    );
    expect(disabledTrigger.status).toBe(200);
    const task = await createTask({
      name: "手动任务",
      triggerId: trigger.id,
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/schedule-manual",
      intentTemplate: "手动 {{date}} {{time}} {{datetime}} {{workspacePath}}",
      enabled: false,
    });

    const executed = await call(ctx.app, "POST", `/api/v1/scheduled-tasks/${task.id}/execute`, {
      body: { macroTime: "2026-01-15T09:30:00+08:00" },
    });
    expect(executed.status).toBe(201);
    const runId = executed.body.runId as string;
    expect(executed.headers.get("location")).toBe(`/api/v1/runs/${runId}`);
    expect((await executionsOf(task.id)).total).toBe(0);

    const started = await getRun(ctx, runId);
    expect(started.status).toBe(200);
    expect(started.body.autoConfirm).toBe(false);
    expect(started.body.intentMarkdown).toBe(
      "手动 2026-01-15 09:30:00 2026-01-15T09:30:00+08:00 /work/schedule-manual",
    );
    await driveRun(ctx, fixture, runId, {
      messageOf: (taskValue) => (taskValue.nodeId === "n3" ? "手动结果" : `step-${taskValue.nodeId}`),
    });
    const done = await getRun(ctx, runId);
    expect(done.body.state).toBe("done");
    expect(done.body.outcome).toBe("succeeded");
    expect(done.body.finalMessage).toBe("手动结果");
  });

  test("TC-SCH-008 启动时错过触发不补跑，下一次到点启动失败并记录错误", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const trigger = await createTrigger("错过触发", { kind: "daily", time: "09:00" });
    const task = await createTask({
      name: "错过任务",
      triggerId: trigger.id,
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/schedule-missed",
      intentTemplate: "错过检查",
    });

    clock.set("2026-02-03T02:00:00.000Z"); // 本地 2/3 10:00，错过 2/1、2/2、2/3 09:00
    await ctx.triggerService.start();
    ctx.triggerService.stop();
    await fireDue();
    expect((await runsOf(fixture.workflowId)).total).toBe(0);
    expect((await executionsOf(task.id)).total).toBe(0);
    expect((await triggerDetail(trigger.id)).nextFireAt).toBe("2026-02-04T01:00:00.000Z");

    const harness = await ctx.harnessRead.get(fixture.harnessId);
    const disabled = await call(
      ctx.app,
      "PATCH",
      `/api/v1/harnesses/${fixture.harnessId}/enabled`,
      { headers: withRevision(harness.revision), body: { enabled: false } },
    );
    expect(disabled.status).toBe(200);

    clock.set("2026-02-04T01:00:00.000Z");
    await fireDue();
    const executions = await executionsOf(task.id);
    expect(executions.total).toBe(1);
    expect(executions.items[0].state).toBe("failed");
    expect(executions.items[0].runId).toBeNull();
    expect(executions.items[0].error.code).toBe("validation_error");
    expect((await runsOf(fixture.workflowId)).total).toBe(0);
  });

  test("TC-SCH-010 启动中记录恢复最多重试一次，无法确认时标记失败", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const trigger = await createTrigger("恢复触发", { kind: "daily", time: "09:00" });
    const task = await createTask({
      name: "恢复任务",
      triggerId: trigger.id,
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/schedule-recover",
      intentTemplate: "恢复检查",
    });
    const stored = await ctx.scheduleTaskService.get(task.id);
    const now = clock.now();
    const retryId = crypto.randomUUID();
    const exhaustedId = crypto.randomUUID();
    const insert = `insert into scheduled_execution
      (id, task_id, trigger_id, trigger_occurrence_id, scheduled_for, workflow_id,
       harness_id, workspace_path, intent_markdown, state, attempts, created_at, updated_at)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'starting', $10, $11, $11)`;
    for (const [id, attempts] of [[retryId, 1], [exhaustedId, 2]] as const) {
      await ctx.db.query(insert, [
        id,
        task.id,
        trigger.id,
        crypto.randomUUID(),
        now,
        stored.workflowId,
        stored.harnessId,
        stored.workspacePath,
        "恢复检查",
        attempts,
        now,
      ]);
    }

    await ctx.scheduleTaskService.tick();
    const retried = await ctx.db.one<{
      state: string;
      attempts: number;
      run_id: string | null;
      error: { code: string } | null;
    }>("select state, attempts, run_id, error from scheduled_execution where id = $1", [retryId]);
    expect(retried).toEqual({
      state: "started",
      attempts: 2,
      run_id: expect.any(String),
      error: null,
    });
    const exhausted = await ctx.db.one<{
      state: string;
      attempts: number;
      run_id: string | null;
      error: { code: string } | null;
    }>("select state, attempts, run_id, error from scheduled_execution where id = $1", [exhaustedId]);
    expect(exhausted).toEqual({
      state: "failed",
      attempts: 2,
      run_id: null,
      error: expect.objectContaining({ code: "start_unknown" }),
    });
  });

  test("TC-SCH-011 重复消费同一触发事实不重复创建执行记录", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const trigger = await createTrigger("幂等触发", { kind: "daily", time: "09:00" });
    const first = await createTask({
      name: "幂等任务一",
      triggerId: trigger.id,
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/schedule-idem-a",
      intentTemplate: "幂等一",
    });
    const second = await createTask({
      name: "幂等任务二",
      triggerId: trigger.id,
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/schedule-idem-b",
      intentTemplate: "幂等二",
    });

    clock.set("2026-02-01T01:00:00.000Z");
    await fireDue();
    expect((await executionsOf(first.id)).total).toBe(1);
    expect((await executionsOf(second.id)).total).toBe(1);
    expect((await runsOf(fixture.workflowId)).total).toBe(2);

    await ctx.db.query("update trigger_occurrence set processed_at = null where trigger_id = $1", [
      trigger.id,
    ]);
    await ctx.scheduleTaskService.tick();
    expect((await executionsOf(first.id)).total).toBe(1);
    expect((await executionsOf(second.id)).total).toBe(1);
    expect((await runsOf(fixture.workflowId)).total).toBe(2);
  });
});
