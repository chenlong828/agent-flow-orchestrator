import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createRunFixture } from "../../helpers/run.ts";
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
const UUID = "0191f2f0-0000-7000-8000-0000000000aa";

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

function triggerBody(name: string, recurrence: TimerRecurrence): Record<string, unknown> {
  return {
    name,
    type: "timer",
    config: { timezone: "Asia/Shanghai", recurrence },
  };
}

async function createTrigger(
  name: string,
  recurrence: TimerRecurrence,
): Promise<{ id: string; revision: number }> {
  const response = await call(ctx.app, "POST", "/api/v1/triggers", {
    body: triggerBody(name, recurrence),
  });
  expect(response.status).toBe(201);
  return response.body as { id: string; revision: number };
}

async function triggerDetail(id: string): Promise<any> {
  const response = await call(ctx.app, "GET", `/api/v1/triggers/${id}`);
  expect(response.status).toBe(200);
  return response.body;
}

async function createPredefinedTask(input: {
  name: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentTemplate: string;
}): Promise<{ id: string; revision: number }> {
  const response = await call(ctx.app, "POST", "/api/v1/predefined-tasks", { body: input });
  expect(response.status).toBe(201);
  return response.body as { id: string; revision: number };
}

async function predefinedTaskDetail(id: string): Promise<any> {
  const response = await call(ctx.app, "GET", `/api/v1/predefined-tasks/${id}`);
  expect(response.status).toBe(200);
  return response.body;
}

async function bindTask(
  triggerId: string,
  predefinedTaskId: string,
  enabled?: boolean,
): Promise<{ id: string; revision: number }> {
  const response = await call(ctx.app, "POST", `/api/v1/triggers/${triggerId}/tasks`, {
    body: {
      predefinedTaskId,
      ...(enabled === undefined ? {} : { enabled }),
    },
  });
  expect(response.status).toBe(201);
  return response.body as { id: string; revision: number };
}

async function triggerTasks(triggerId: string): Promise<any> {
  const response = await call(ctx.app, "GET", `/api/v1/triggers/${triggerId}/tasks`);
  expect(response.status).toBe(200);
  return response.body;
}

async function referenceItems(response: any): Promise<any[]> {
  return response.body?.error?.details?.references ?? [];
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

describe("SCN-0314 定时触发器、预定义任务与绑定管理", () => {
  test("TC-SCH-001 五种周期按触发时区计算下一次，停用与启用跳过错过，一次性触发完成", async () => {
    const once = await createTrigger("一次巡检", {
      kind: "once",
      date: "2026-02-02",
      time: "09:00",
    });
    const daily = await createTrigger("每日巡检", { kind: "daily", time: "09:00" });
    const weekly = await createTrigger("每周巡检", {
      kind: "weekly",
      weekdays: [1],
      time: "08:30",
    });
    const biweekly = await createTrigger("双周巡检", {
      kind: "biweekly",
      weekdays: [1],
      time: "08:00",
      anchorDate: "2026-01-19",
    });
    const monthly = await createTrigger("月度巡检", {
      kind: "monthly",
      dayOfMonth: 31,
      time: "09:00",
    });

    expect(once.revision).toBe(1);
    expect((await triggerDetail(once.id)).nextFireAt).toBe("2026-02-02T01:00:00.000Z");
    expect((await triggerDetail(daily.id)).nextFireAt).toBe("2026-02-01T01:00:00.000Z");
    expect((await triggerDetail(weekly.id)).nextFireAt).toBe("2026-02-02T00:30:00.000Z");
    expect((await triggerDetail(biweekly.id)).nextFireAt).toBe("2026-02-02T00:00:00.000Z");
    expect((await triggerDetail(monthly.id)).nextFireAt).toBe("2026-03-31T01:00:00.000Z");

    const list = await call(ctx.app, "GET", "/api/v1/triggers");
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(5);

    clock.set("2026-02-02T01:00:00.000Z");
    await ctx.triggerService.tick();
    const completed = await triggerDetail(once.id);
    expect(completed.enabled).toBe(false);
    expect(completed.nextFireAt).toBeNull();
    const reenabledOnce = await call(
      ctx.app,
      "PATCH",
      `/api/v1/triggers/${once.id}/enabled`,
      { headers: withRevision(once.revision), body: { enabled: true } },
    );
    expect(reenabledOnce.status).toBe(409);
    expect(reenabledOnce.body.error.code).toBe("invalid_state");

    const disabled = await call(
      ctx.app,
      "PATCH",
      `/api/v1/triggers/${daily.id}/enabled`,
      { headers: withRevision(daily.revision), body: { enabled: false } },
    );
    expect(disabled.status).toBe(200);
    expect(disabled.body.revision).toBe(2);
    expect((await triggerDetail(daily.id)).nextFireAt).toBeNull();

    clock.set("2026-02-05T03:00:00.000Z"); // 本地 11:00，已错过 2/3–2/5
    const enabled = await call(
      ctx.app,
      "PATCH",
      `/api/v1/triggers/${daily.id}/enabled`,
      { headers: withRevision(2), body: { enabled: true } },
    );
    expect(enabled.status).toBe(200);
    const detail = await triggerDetail(daily.id);
    expect(detail.enabled).toBe(true);
    expect(detail.nextFireAt).toBe("2026-02-06T01:00:00.000Z");
  });

  test("TC-SCH-002 预定义任务独立可复用，触发器绑定多任务并可启停，名称唯一", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const firstTrigger = await createTrigger("早间触发器", { kind: "daily", time: "09:00" });
    const secondTrigger = await createTrigger("晚间触发器", { kind: "daily", time: "21:00" });
    const first = await createPredefinedTask({
      name: "任务一",
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/predefined-one",
      intentTemplate: "任务一 {{date}} {{workspacePath}}",
    });
    const second = await createPredefinedTask({
      name: "任务二",
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/predefined-two",
      intentTemplate: "任务二",
    });

    expect(first.revision).toBe(1);
    const list = await call(
      ctx.app,
      "GET",
      `/api/v1/predefined-tasks?workflowId=${fixture.workflowId}&harnessId=${fixture.harnessId}`,
    );
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(2);
    expect(Object.keys(list.body.items[0])).not.toContain("intentTemplate");

    const detail = await predefinedTaskDetail(first.id);
    expect(detail.intentTemplate).toBe("任务一 {{date}} {{workspacePath}}");
    expect(detail).not.toHaveProperty("enabled");
    expect(detail).not.toHaveProperty("triggerId");

    const firstBinding = await bindTask(firstTrigger.id, first.id);
    const secondBinding = await bindTask(firstTrigger.id, second.id);
    const reusedBinding = await bindTask(secondTrigger.id, first.id);
    expect(reusedBinding.revision).toBe(1);
    expect((await triggerTasks(firstTrigger.id)).total).toBe(2);
    expect((await triggerTasks(secondTrigger.id)).total).toBe(1);
    expect((await triggerTasks(firstTrigger.id)).items.map(
      (item: any) => item.predefinedTaskId,
    )).toEqual([first.id, second.id]);

    const updated = await call(ctx.app, "PATCH", `/api/v1/predefined-tasks/${first.id}`, {
      headers: withRevision(1),
      body: {
        name: "任务一改",
        workspacePath: "/work/predefined-one-new",
        intentTemplate: "改后的任务一 {{workspacePath}}",
      },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.revision).toBe(2);
    expect((await predefinedTaskDetail(first.id)).intentTemplate).toBe(
      "改后的任务一 {{workspacePath}}",
    );
    expect((await triggerTasks(firstTrigger.id)).items[0].predefinedTaskId).toBe(first.id);

    const disabled = await call(
      ctx.app,
      "PATCH",
      `/api/v1/trigger-tasks/${firstBinding.id}/enabled`,
      { headers: withRevision(firstBinding.revision), body: { enabled: false } },
    );
    expect(disabled.status).toBe(200);
    expect(disabled.body.revision).toBe(2);
    const disabledList = await triggerTasks(firstTrigger.id);
    expect(disabledList.items.find((item: any) => item.id === firstBinding.id).enabled).toBe(false);
    const enabled = await call(
      ctx.app,
      "PATCH",
      `/api/v1/trigger-tasks/${firstBinding.id}/enabled`,
      { headers: withRevision(2), body: { enabled: true } },
    );
    expect(enabled.status).toBe(200);
    expect(enabled.body.revision).toBe(3);

    const duplicate = await call(ctx.app, "POST", "/api/v1/predefined-tasks", {
      body: {
        name: "任务二",
        workflowId: fixture.workflowId,
        harnessId: fixture.harnessId,
        workspacePath: "/work/predefined-dup",
        intentTemplate: "重复名称",
      },
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("name_conflict");

    const duplicateBinding = await call(
      ctx.app,
      "POST",
      `/api/v1/triggers/${firstTrigger.id}/tasks`,
      { body: { predefinedTaskId: first.id } },
    );
    expect(duplicateBinding.status).toBe(400);
    expect(duplicateBinding.body.error.details.field).toBe("predefinedTaskId");
    expect((await triggerTasks(firstTrigger.id)).total).toBe(2);
    expect(secondBinding.revision).toBe(1);
  });

  test("TC-SCH-003 预定义任务与绑定引用阻止删除，停用仍阻止，解绑后可删", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const trigger = await createTrigger("引用触发器", { kind: "daily", time: "09:00" });
    const task = await createPredefinedTask({
      name: "引用任务",
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/predefined-ref",
      intentTemplate: "引用检查",
    });
    const binding = await bindTask(trigger.id, task.id);
    const workflow = await ctx.workflowRead.get(fixture.workflowId);
    const harness = await ctx.harnessRead.get(fixture.harnessId);

    const workflowBlocked = await call(ctx.app, "DELETE", `/api/v1/workflows/${fixture.workflowId}`, {
      headers: withRevision(workflow.revision),
    });
    expect(workflowBlocked.status).toBe(409);
    expect(workflowBlocked.body.error.code).toBe("referenced");
    expect((await referenceItems(workflowBlocked)).some(
      (item) => item.type === "predefined_task",
    )).toBe(true);
    const harnessBlocked = await call(ctx.app, "DELETE", `/api/v1/harnesses/${fixture.harnessId}`, {
      headers: withRevision(harness.revision),
    });
    expect(harnessBlocked.status).toBe(409);
    const triggerBlocked = await call(ctx.app, "DELETE", `/api/v1/triggers/${trigger.id}`, {
      headers: withRevision(trigger.revision),
    });
    expect(triggerBlocked.status).toBe(409);
    expect((await referenceItems(triggerBlocked)).some(
      (item) => item.type === "predefined_task",
    )).toBe(true);
    const taskBlocked = await call(ctx.app, "DELETE", `/api/v1/predefined-tasks/${task.id}`, {
      headers: withRevision(task.revision),
    });
    expect(taskBlocked.status).toBe(409);
    expect(taskBlocked.body.error.code).toBe("referenced");
    expect((await referenceItems(taskBlocked)).some((item) => item.type === "trigger")).toBe(true);

    const disabled = await call(
      ctx.app,
      "PATCH",
      `/api/v1/trigger-tasks/${binding.id}/enabled`,
      { headers: withRevision(binding.revision), body: { enabled: false } },
    );
    expect(disabled.status).toBe(200);
    expect((await call(ctx.app, "DELETE", `/api/v1/workflows/${fixture.workflowId}`, {
      headers: withRevision(workflow.revision),
    })).status).toBe(409);
    expect((await call(ctx.app, "DELETE", `/api/v1/triggers/${trigger.id}`, {
      headers: withRevision(trigger.revision),
    })).status).toBe(409);
    expect((await call(ctx.app, "DELETE", `/api/v1/predefined-tasks/${task.id}`, {
      headers: withRevision(task.revision),
    })).status).toBe(409);

    expect((await call(ctx.app, "DELETE", `/api/v1/trigger-tasks/${binding.id}`, {
      headers: withRevision(2),
    })).status).toBe(204);
    expect((await call(ctx.app, "DELETE", `/api/v1/triggers/${trigger.id}`, {
      headers: withRevision(trigger.revision),
    })).status).toBe(204);
    expect((await call(ctx.app, "DELETE", `/api/v1/predefined-tasks/${task.id}`, {
      headers: withRevision(task.revision),
    })).status).toBe(204);
    expect((await call(ctx.app, "DELETE", `/api/v1/workflows/${fixture.workflowId}`, {
      headers: withRevision(workflow.revision),
    })).status).toBe(204);
    expect((await call(ctx.app, "DELETE", `/api/v1/harnesses/${fixture.harnessId}`, {
      headers: withRevision(harness.revision),
    })).status).toBe(204);
  });

  test("TC-SCH-004 非法周期、时区、路径、模板、未知目标、字段覆盖、重复绑定、旧入口与 If-Match 被拒绝", async () => {
    const trigger = await createTrigger("校验触发器", { kind: "daily", time: "09:00" });
    const badType = await call(ctx.app, "POST", "/api/v1/triggers", {
      body: {
        name: "非法类型",
        type: "cron",
        config: { timezone: "Asia/Shanghai", recurrence: { kind: "daily", time: "09:00" } },
      },
    });
    expect(badType.status).toBe(400);
    const invalidTimezone = await call(ctx.app, "POST", "/api/v1/triggers", {
      body: {
        name: "非法时区二",
        type: "timer",
        config: { timezone: "No/Such", recurrence: { kind: "daily", time: "09:00" } },
      },
    });
    expect(invalidTimezone.status).toBe(400);
    const invalidTime = await call(ctx.app, "POST", "/api/v1/triggers", {
      body: triggerBody("非法时刻", { kind: "daily", time: "24:00" }),
    });
    expect(invalidTime.status).toBe(400);
    const pastOnce = await call(ctx.app, "POST", "/api/v1/triggers", {
      body: triggerBody("过期一次", {
        kind: "once",
        date: "2026-01-31",
        time: "09:00",
      }),
    });
    expect(pastOnce.status).toBe(400);

    const fixture = await createRunFixture(ctx, graphLinear);
    const taskBody = {
      name: "校验用任务",
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/predefined-invalid",
      intentTemplate: "非法检查",
    };
    expect((await call(ctx.app, "POST", "/api/v1/predefined-tasks", {
      body: { ...taskBody, workflowId: UUID },
    })).status).toBe(404);
    expect((await call(ctx.app, "POST", "/api/v1/predefined-tasks", {
      body: { ...taskBody, harnessId: UUID },
    })).status).toBe(404);
    expect((await call(ctx.app, "POST", "/api/v1/predefined-tasks", {
      body: { ...taskBody, workspacePath: "relative/path" },
    })).status).toBe(400);
    expect((await call(ctx.app, "POST", "/api/v1/predefined-tasks", {
      body: { ...taskBody, intentTemplate: "   " },
    })).status).toBe(400);

    const task = await createPredefinedTask(taskBody);
    expect((await call(ctx.app, "POST", `/api/v1/triggers/${UUID}/tasks`, {
      body: { predefinedTaskId: task.id },
    })).status).toBe(404);
    expect((await call(ctx.app, "POST", `/api/v1/triggers/${trigger.id}/tasks`, {
      body: { predefinedTaskId: UUID },
    })).status).toBe(404);
    const override = await call(ctx.app, "POST", `/api/v1/triggers/${trigger.id}/tasks`, {
      body: { predefinedTaskId: task.id, intentTemplate: "不允许覆盖" },
    });
    expect(override.status).toBe(400);
    expect(override.body.error.code).toBe("validation_error");
    expect((await call(ctx.app, "POST", "/api/v1/scheduled-tasks", {
      body: { name: "旧入口" },
    })).status).toBe(404);

    const duplicate = await call(ctx.app, "POST", "/api/v1/triggers", {
      body: triggerBody("校验触发器", { kind: "daily", time: "10:00" }),
    });
    expect(duplicate.status).toBe(409);
    const missing = await call(ctx.app, "PATCH", `/api/v1/triggers/${trigger.id}`, {
      body: { name: "没有条件头" },
    });
    expect(missing.status).toBe(428);
    const stale = await call(ctx.app, "PATCH", `/api/v1/triggers/${trigger.id}`, {
      headers: withRevision(99),
      body: { name: "旧修订" },
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe("revision_conflict");
    const missingTaskCondition = await call(
      ctx.app,
      "PATCH",
      `/api/v1/predefined-tasks/${task.id}`,
      { body: { name: "无条件头" } },
    );
    expect(missingTaskCondition.status).toBe(428);
  });

  test("TC-SCH-009 触发器名称冲突与配置更新重算下一次触发时间", async () => {
    const trigger = await createTrigger("待更新触发器", { kind: "daily", time: "09:00" });
    const duplicate = await call(ctx.app, "POST", "/api/v1/triggers", {
      body: triggerBody("待更新触发器", { kind: "daily", time: "10:00" }),
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("name_conflict");

    const updated = await call(ctx.app, "PATCH", `/api/v1/triggers/${trigger.id}`, {
      headers: withRevision(1),
      body: {
        name: "已更新触发器",
        config: {
          timezone: "Asia/Shanghai",
          recurrence: { kind: "daily", time: "10:00" },
        },
      },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.revision).toBe(2);
    const detail = await triggerDetail(trigger.id);
    expect(detail.name).toBe("已更新触发器");
    expect(detail.nextFireAt).toBe("2026-02-01T02:00:00.000Z");
  });
});
