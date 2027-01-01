import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { InvalidStateError, TaskNotFoundError, ValidationError, type Clock } from "../../../src/core/kernel/index.ts";
import { createHarnessNodeDirectory } from "../../../src/components/harness/index.ts";
import { createScheduler } from "../../../src/components/scheduler/index.ts";
import type { TaskDraft, TaskError, TaskResult } from "../../../src/components/scheduler/index.ts";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { createTestContext, type TestContext } from "../../helpers/app.ts";

let ctx: TestContext;

beforeEach(async () => {
  await resetBusinessData();
  ctx = await createTestContext();
});

afterAll(async () => {
  await closeTestDb();
});

function uuidFactory(prefix: string) {
  let count = 0;
  return () => {
    count += 1;
    return `${prefix}-7000-8000-${String(count).padStart(12, "0")}`;
  };
}

const nextInstanceId = uuidFactory("0191f2f0-3333");
const nextTaskId = uuidFactory("0191f2f0-5555");

async function bindNode(clientId: string): Promise<void> {
  const created = await ctx.harnessService.create({
    name: `node-${clientId}`,
    kind: "container",
    address: "127.0.0.1:7800",
    accessMode: "agent",
    concurrencyMax: 4,
    queuePolicy: "fifo",
  });
  await ctx.harnessService.bindClient(created.id, 1, {
    clientId,
    token: `token-${clientId}`,
  });
}

async function enroll(clientId: string): Promise<string> {
  const instanceId = nextInstanceId();
  await ctx.instanceService.enroll({
    instanceId,
    clientId,
    workspacePath: `/work/${instanceId}`,
  });
  return instanceId;
}

function taskSpaceOf(instanceId: string): string {
  return `/work/${instanceId}/.agent-flow/task/0191f2f0-7777-7000-8000-000000000001`;
}

async function createSkill(name: string): Promise<string> {
  const skill = await ctx.skillService.create({
    name,
    categoryCode: "coding",
    description: "执行面调度测试用技能",
  });
  return skill.id;
}

function mutableClock(): { clock: Clock; advance(ms: number): void } {
  let current = new Date("2026-11-11T00:00:00.000Z");
  return {
    clock: { now: () => new Date(current) },
    advance(ms: number) {
      current = new Date(current.getTime() + ms);
    },
  };
}

function schedulerWith(
  clock: Clock,
  options: { maxAttempts?: number; retryDelayMs?: number; cancelSettleMs?: number } = {},
) {
  return createScheduler({
    db: ctx.db,
    clock,
    ids: { next: nextTaskId },
    instance: ctx.instanceService,
    packages: ctx.packages,
    node: createHarnessNodeDirectory(ctx.harnessRead),
    maxAttempts: options.maxAttempts ?? 3,
    retryDelayMs: options.retryDelayMs ?? 0,
    ...(options.cancelSettleMs === undefined ? {} : { cancelSettleMs: options.cancelSettleMs }),
  });
}

type Running = { taskId: string; instanceId: string; startedAt: string };
type Finished = { taskId: string; attempt: number; finishedAt: string };

function report(free: number, running: Running[] = [], finished: Finished[] = []) {
  return { free, running, finished };
}

function poll(
  scheduler: ReturnType<typeof createScheduler>,
  clientId: string,
  free: number,
  extra: { running?: Running[]; finished?: Finished[] } = {},
) {
  return scheduler.poll(clientId, report(free, extra.running ?? [], extra.finished ?? []), {
    holdMs: 0,
  });
}

async function readTaskRow(taskId: string) {
  const row = await ctx.db.one<{
    prompt: string;
    state: string;
    outcome: string | null;
    error: unknown;
    resume_prompt: string | null;
    cancel_requested_at: string | null;
    pause_requested_at: string | null;
  }>(
    `select prompt, state, outcome, error, resume_prompt, cancel_requested_at, pause_requested_at
       from task where id = $1`,
    [taskId],
  );
  if (row === null) throw new Error(`task ${taskId} not found`);
  return row;
}

async function readAttemptResumePrompts(taskId: string) {
  const rows = await ctx.db.query<{ attempt: number; resume_prompt: string | null }>(
    `select attempt, resume_prompt from task_attempt where task_id = $1 order by attempt`,
    [taskId],
  );
  return rows.map((row) => ({ attempt: row.attempt, resume_prompt: row.resume_prompt }));
}

async function enqueueSingleTask(
  env: { instanceId: string; skillId: string },
  prompt: string,
  options: { runId?: string; nodeId?: string; scheduler?: ReturnType<typeof createScheduler> } = {},
): Promise<string> {
  const scheduler = options.scheduler ?? ctx.scheduler;
  const enqueued = await scheduler.enqueue({
    tasks: [{
      instanceId: env.instanceId,
      taskSpacePath: taskSpaceOf(env.instanceId),
      nodeId: options.nodeId ?? "n1",
      prompt,
      timeoutMs: 1000,
      skillIds: [env.skillId],
      ...(options.runId === undefined ? {} : { runId: options.runId }),
    }],
  });
  return enqueued.taskIds[0]!;
}

async function prepareResumeClient(clientId: string): Promise<{ instanceId: string; skillId: string }> {
  await bindNode(clientId);
  const instanceId = await enroll(clientId);
  const skillId = await createSkill(`续跑技能-${clientId}`);
  return { instanceId, skillId };
}

describe("任务派发与容量（S-01/S-04/S-05/S-06）", () => {
  test("TC-EXD-001 按容量批量下发，任务快照字段完整", async () => {
    const clientId = "node-dispatch";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("派发技能");
    const taskSpacePath = taskSpaceOf(instanceId);
    const enqueued = await ctx.scheduler.enqueue({
      tasks: [
        { instanceId, nodeId: "n1", prompt: "任务一", taskSpacePath, timeoutMs: 1800000, skillIds: [skillId] },
        { instanceId, nodeId: "n2", prompt: "任务二", taskSpacePath, timeoutMs: 1800000, skillIds: [skillId] },
        { instanceId, nodeId: "n3", prompt: "任务三", taskSpacePath, timeoutMs: 1800000, skillIds: [skillId] },
      ],
    });
    expect(enqueued.taskIds).toHaveLength(3);
    expect(enqueued.skillSets[0]!.skillSet.packages[0]!.packageId).toBe(`${skillId}.1`);

    const decision = await poll(ctx.scheduler, clientId, 2);
    expect(decision.tasks).toHaveLength(2);
    expect(decision.stop).toBe(false);
    expect(decision.nextPollAfterMs).toBe(0);
    expect(decision.tasks[0]).toMatchObject({
      instanceId,
      nodeId: "n1",
      attempt: 1,
      prompt: "任务一",
      workspacePath: `/work/${instanceId}`,
      taskSpacePath,
      timeoutMs: 1800000,
    });
    expect(decision.tasks[0]!.skillSet.digest).toBe(enqueued.skillSets[0]!.skillSet.digest);
    expect(decision.tasks[1]!.taskId).not.toBe(decision.tasks[0]!.taskId);
  });

  test("TC-EXD-008 入队拒绝缺失、空串或非绝对的 taskSpacePath", async () => {
    const clientId = "node-task-space-guard";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("task-space 校验技能");
    const missing = {
      instanceId,
      nodeId: "n1",
      prompt: "缺少 task-space",
      timeoutMs: 1000,
      skillIds: [skillId],
    } as unknown as TaskDraft;
    await expect(ctx.scheduler.enqueue({ tasks: [missing] })).rejects.toMatchObject({
      details: { field: "taskSpacePath" },
    });
    for (const taskSpacePath of ["", " ", "relative/task"]) {
      await expect(
        ctx.scheduler.enqueue({
          tasks: [
            {
              instanceId,
              nodeId: "n1",
              prompt: "非法 task-space",
              taskSpacePath,
              timeoutMs: 1000,
              skillIds: [skillId],
            },
          ],
        }),
      ).rejects.toMatchObject({ details: { field: "taskSpacePath" } });
    }
    expect((await poll(ctx.scheduler, clientId, 1)).tasks).toEqual([]);
  });

  test("TC-EXD-002 容量 0 不下发；超过上限时截断到 10", async () => {
    const clientId = "node-capacity";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("容量技能");
    await ctx.scheduler.enqueue({
      tasks: Array.from({ length: 12 }, (_, index) => ({
        instanceId,
        taskSpacePath: taskSpaceOf(instanceId),
        nodeId: `n${index}`,
        prompt: `任务${index}`,
        timeoutMs: 1000,
        skillIds: [skillId],
      })),
    });

    expect((await poll(ctx.scheduler, clientId, 0)).tasks).toEqual([]);
    expect((await poll(ctx.scheduler, clientId, 3)).tasks).toHaveLength(3);
    expect((await poll(ctx.scheduler, clientId, 50)).tasks).toHaveLength(10);
  });

  test("TC-EXD-003 同实例技能集不一致时入队拒绝，一致时派发同一 digest", async () => {
    const clientId = "node-digest";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const first = await createSkill("技能一");
    const second = await createSkill("技能二");

    await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "一", timeoutMs: 1000, skillIds: [first] }],
    });
    const decision = await poll(ctx.scheduler, clientId, 1);
    expect(decision.tasks[0]!.skillSet.packages[0]!.skillId).toBe(first);

    await expect(
      ctx.scheduler.enqueue({
        tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n2", prompt: "二", timeoutMs: 1000, skillIds: [second] }],
      }),
    ).rejects.toBeInstanceOf(ValidationError);

    await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n3", prompt: "三", timeoutMs: 1000, skillIds: [first] }],
    });
    const same = await poll(ctx.scheduler, clientId, 1);
    expect(same.tasks[0]!.skillSet.digest).toBe(decision.tasks[0]!.skillSet.digest);
  });

  test("TC-EXD-004 未确认重发：既不在 running 也不在 finished 且无结果时原样重发", async () => {
    const clientId = "node-resend";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("重发技能");
    const enqueued = await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "重发", timeoutMs: 1000, skillIds: [skillId] }],
    });
    const taskId = enqueued.taskIds[0]!;

    expect((await poll(ctx.scheduler, clientId, 1)).tasks[0]).toMatchObject({ taskId, attempt: 1 });
    expect((await poll(ctx.scheduler, clientId, 1)).tasks[0]).toMatchObject({ taskId, attempt: 1 });

    const running = [{ taskId, instanceId, startedAt: "2026-11-11T00:00:00.000Z" }];
    expect((await poll(ctx.scheduler, clientId, 0, { running })).tasks).toEqual([]);
    expect(
      (
        await poll(ctx.scheduler, clientId, 1, {
          finished: [{ taskId, attempt: 1, finishedAt: "2026-11-11T00:00:01.000Z" }],
        })
      ).tasks,
    ).toEqual([]);
  });

  test("TC-EXD-010 一天上界在 12h 内不回队，client 静默仍回队", async () => {
    const clientId = "node-no-timeout";
    const otherClient = "node-no-timeout-other";
    await bindNode(clientId);
    await bindNode(otherClient);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("无超时技能");
    const { clock, advance } = mutableClock();
    const scheduler = schedulerWith(clock, { maxAttempts: 3 });

    const enqueued = await scheduler.enqueue({
      tasks: [{
        instanceId,
        taskSpacePath: taskSpaceOf(instanceId),
        nodeId: "n1",
        prompt: "无总超时",
        timeoutMs: 86400000,
        skillIds: [skillId],
      }],
    });
    const taskId = enqueued.taskIds[0]!;
    expect((await poll(scheduler, clientId, 1)).tasks[0]).toMatchObject({ taskId, attempt: 1, timeoutMs: 86400000 });

    // 12 小时后 client 仍活着：一天上界未到，不判过期，也不重新入队。
    advance(12 * 60 * 60 * 1000);
    const resent = await poll(scheduler, clientId, 1);
    expect(resent.tasks[0]).toMatchObject({ taskId, attempt: 1 });
    expect(await scheduler.inspect(taskId)).toMatchObject({ state: "dispatched", attempt: 1 });

    // client 停止 poll 后，仍由静默判定回队（不依赖总超时）。
    advance(120000 + 1);
    await poll(scheduler, otherClient, 0);
    expect(await scheduler.inspect(taskId)).toMatchObject({ state: "queued", attempt: 2 });
  });

  test("TC-EXD-009 结果与确认两个契约一起冻结，重派 attempt+1 原样下发（S-05）", async () => {
    const clientId = "node-bundle";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("双契约技能");
    const { clock, advance } = mutableClock();
    const scheduler = schedulerWith(clock);
    const resultSignal = {
      version: 1,
      kind: "review_verdict" as const,
      required: true,
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["verdict"],
        properties: { verdict: { type: "string" } },
      },
    };
    const confirmation = {
      version: 1,
      kind: "confirmation_request" as const,
      required: false,
      schema: {
        type: "object",
        additionalProperties: false,
        required: ["question"],
        properties: { question: { type: "string" } },
      },
    };
    await scheduler.enqueue({
      tasks: [{
        instanceId,
        taskSpacePath: taskSpaceOf(instanceId),
        nodeId: "n1",
        prompt: "双契约",
        timeoutMs: 1000,
        skillIds: [skillId],
        resultSignal,
        confirmation,
      }],
    });

    const first = (await poll(scheduler, clientId, 1)).tasks[0]!;
    expect(first.resultSignal).toEqual(resultSignal);
    expect(first.confirmation).toEqual(confirmation);

    advance(1000 + 60000 + 1);
    const second = (await poll(scheduler, clientId, 1)).tasks[0]!;
    expect(second.taskId).toBe(first.taskId);
    expect(second.attempt).toBe(2);
    expect(second.resultSignal).toEqual(resultSignal);
    expect(second.confirmation).toEqual(confirmation);
  });
});

describe("结果结算（S-08：失败不自动重派）", () => {
  test("TC-EXR-001 首份结果为准；重复上报 accepted=false；未知 taskId 404", async () => {
    const clientId = "node-result";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("结果技能");
    const enqueued = await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "结果", timeoutMs: 1000, skillIds: [skillId] }],
    });
    const taskId = enqueued.taskIds[0]!;
    await poll(ctx.scheduler, clientId, 1);

    expect(
      await ctx.scheduler.acceptResult(clientId, {
        taskId,
        attempt: 1,
        status: "succeeded",
        message: "完成",
        truncated: false,
        stopReason: "end_turn",
        usage: { inputTokens: 1, outputTokens: 2 },
        error: null,
      }),
    ).toEqual({ taskId, accepted: true });

    expect(
      await ctx.scheduler.acceptResult(clientId, {
        taskId,
        attempt: 1,
        status: "succeeded",
        message: "再次",
        truncated: false,
        stopReason: "end_turn",
        usage: null,
        error: null,
      }),
    ).toEqual({ taskId, accepted: false });

    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
      state: "done",
      outcome: "succeeded",
    });
    await expect(
      ctx.scheduler.acceptResult(clientId, {
        taskId: "0191f2f0-6666-7000-8000-000000000001",
        attempt: 1,
        status: "succeeded",
        message: "x",
        truncated: false,
        stopReason: null,
        usage: null,
        error: null,
      }),
    ).rejects.toBeInstanceOf(TaskNotFoundError);
  });

  test("TC-EXR-002 失败与超时结果直接结算，不自动回队", async () => {
    const clientId = "node-fail";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("失败技能");
    const cases = [
      { status: "timeout" as const, error: { class: "timeout" as const, code: "idle_timeout", message: "卡住" } },
      { status: "timeout" as const, error: { class: "timeout" as const, code: "prompt_timeout", message: "太大" } },
      { status: "failed" as const, error: { class: "runtime" as const, code: "runtime_error", message: "崩" } },
      { status: "failed" as const, error: { class: "asset" as const, code: "asset_missing", message: "缺包" } },
      { status: "failed" as const, error: { class: "scheduler" as const, code: "rejected", message: "拒绝" } },
    ];
    for (const item of cases) {
      const enqueued = await ctx.scheduler.enqueue({
        tasks: [
          { instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: item.error.code, timeoutMs: 1000, skillIds: [skillId] },
        ],
      });
      const taskId = enqueued.taskIds[0]!;
      await poll(ctx.scheduler, clientId, 1);
      await ctx.scheduler.acceptResult(clientId, {
        taskId,
        attempt: 1,
        ...item,
        message: "",
        truncated: false,
        stopReason: null,
        usage: null,
      });
      expect(await ctx.scheduler.inspect(taskId)).toMatchObject({ state: "done", outcome: "failed" });
      expect((await poll(ctx.scheduler, clientId, 1)).tasks).toEqual([]);
    }
  });

  test("TC-EXR-003 未回报才回队：超时回队 attempt 递增，用尽后失败", async () => {
    const clientId = "node-unreported";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("未回报技能");
    const { clock, advance } = mutableClock();
    const scheduler = schedulerWith(clock, { maxAttempts: 2 });

    const enqueued = await scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "未回报", timeoutMs: 1000, skillIds: [skillId] }],
    });
    const taskId = enqueued.taskIds[0]!;

    expect((await poll(scheduler, clientId, 1)).tasks[0]).toMatchObject({ taskId, attempt: 1 });

    advance(1000 + 60000 + 1);
    expect((await poll(scheduler, clientId, 1)).tasks[0]).toMatchObject({ taskId, attempt: 2 });
    expect((await scheduler.inspect(taskId)).state).toBe("dispatched");

    advance(1000 + 60000 + 1);
    expect((await poll(scheduler, clientId, 1)).tasks).toEqual([]);
    expect(await scheduler.inspect(taskId)).toMatchObject({ state: "done", outcome: "failed" });
  });

  test("TC-EXR-005 静默回队：其他 client 的 poll 触发失联 client 的任务回队；旧副本结果仍算首份", async () => {
    const silentClient = "node-silent";
    const otherClient = "node-other";
    await bindNode(silentClient);
    await bindNode(otherClient);
    const instanceId = await enroll(silentClient);
    const skillId = await createSkill("静默技能");
    const { clock, advance } = mutableClock();
    const scheduler = schedulerWith(clock, { maxAttempts: 3 });

    const enqueued = await scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "静默", timeoutMs: 600000, skillIds: [skillId] }],
    });
    const taskId = enqueued.taskIds[0]!;
    expect((await poll(scheduler, silentClient, 1)).tasks[0]).toMatchObject({ taskId, attempt: 1 });

    advance(120000 + 1);
    await poll(scheduler, otherClient, 0);
    expect(await scheduler.inspect(taskId)).toMatchObject({ state: "queued", attempt: 2 });

    expect((await poll(scheduler, silentClient, 1)).tasks[0]).toMatchObject({ taskId, attempt: 2 });

    const late = await scheduler.acceptResult(silentClient, {
      taskId,
      attempt: 1,
      status: "succeeded",
      message: "旧副本结果",
      truncated: false,
      stopReason: "end_turn",
      usage: null,
      error: null,
    });
    expect(late).toEqual({ taskId, accepted: true });
    expect(await scheduler.inspect(taskId)).toMatchObject({ state: "done", outcome: "succeeded" });
    expect((await poll(scheduler, silentClient, 1)).tasks).toEqual([]);
  });

  test("TC-EXR-006 done(timeout) 可被 resumeTask 重开；旧 attempt 结果被拒绝", async () => {
    const clientId = "node-resume";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("续跑技能");
    const enqueued = await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "续跑", timeoutMs: 1000, skillIds: [skillId] }],
    });
    const taskId = enqueued.taskIds[0]!;
    expect((await poll(ctx.scheduler, clientId, 1)).tasks[0]).toMatchObject({ taskId, attempt: 1 });

    const timeout = {
      taskId,
      attempt: 1,
      status: "timeout" as const,
      sessionId: "session-resume-1",
      message: "超时",
      truncated: false,
      stopReason: null,
      usage: null,
      error: { class: "timeout" as const, code: "prompt_timeout", message: "prompt 超时" },
    };
    expect(await ctx.scheduler.acceptResult(clientId, timeout)).toEqual({ taskId, accepted: true });
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({ state: "done", outcome: "failed" });

    expect(await ctx.scheduler.resumeTask(clientId, taskId, "session-resume-1")).toMatchObject({
      taskId,
      state: "queued",
      attempt: 2,
    });
    // 幂等：重复调用不再递增 attempt。
    expect(await ctx.scheduler.resumeTask(clientId, taskId, "session-resume-1")).toMatchObject({
      taskId,
      state: "queued",
      attempt: 2,
    });

    const reopened = (await poll(ctx.scheduler, clientId, 1)).tasks[0]!;
    expect(reopened).toMatchObject({ taskId, attempt: 2, resumeSessionId: "session-resume-1" });

    // 旧 attempt 的迟到结果不能结算重开后的任务。
    expect(await ctx.scheduler.acceptResult(clientId, timeout)).toEqual({ taskId, accepted: false });
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({ state: "dispatched", attempt: 2 });

    expect(
      await ctx.scheduler.acceptResult(clientId, {
        taskId,
        attempt: 2,
        status: "succeeded",
        message: "继续完成",
        truncated: false,
        stopReason: "end_turn",
        usage: null,
        error: null,
      }),
    ).toEqual({ taskId, accepted: true });
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({ state: "done", outcome: "succeeded" });
  });

  test("TC-EXR-007 非 timeout 的 done 任务不可重开", async () => {
    const clientId = "node-no-resume";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("不可续跑技能");
    const enqueued = await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "不可续跑", timeoutMs: 1000, skillIds: [skillId] }],
    });
    const taskId = enqueued.taskIds[0]!;
    await poll(ctx.scheduler, clientId, 1);
    await ctx.scheduler.acceptResult(clientId, {
      taskId,
      attempt: 1,
      status: "succeeded",
      message: "完成",
      truncated: false,
      stopReason: "end_turn",
      usage: null,
      error: null,
    });
    await expect(
      ctx.scheduler.resumeTask(clientId, taskId, "session-resume-1"),
    ).rejects.toBeInstanceOf(InvalidStateError);
  });

  test("TC-EXR-004 workspace 失败只结算同一 run/手工任务的其余任务，实例保持可派发（无 blocked）", async () => {
    const clientId = "node-workspace";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("实例失败技能");
    const enqueued = await ctx.scheduler.enqueue({
      tasks: [
        { instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "一", timeoutMs: 1000, skillIds: [skillId] },
        { instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n2", prompt: "二", timeoutMs: 1000, skillIds: [skillId] },
      ],
    });
    await poll(ctx.scheduler, clientId, 2);
    const [first, second] = enqueued.taskIds;

    await ctx.scheduler.acceptResult(clientId, {
      taskId: first!,
      attempt: 1,
      status: "failed",
      message: "",
      truncated: false,
      stopReason: null,
      usage: null,
      error: { class: "workspace", code: "workspace_missing", message: "目录不可写" },
    });

    expect((await ctx.instanceService.get(instanceId))?.state).toBe("active");
    expect(await ctx.scheduler.inspect(second!)).toMatchObject({ state: "done", outcome: "failed" });
    // 不再摘除实例：同工作区下一次显式启动能重新派发，失败会直接暴露在节点上。
    expect((await poll(ctx.scheduler, clientId, 1)).tasks).toEqual([]);
    const retry = await ctx.scheduler.enqueue({
      tasks: [
        { instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n3", prompt: "三", timeoutMs: 1000, skillIds: [skillId] },
      ],
    });
    expect((await poll(ctx.scheduler, clientId, 1)).tasks.map((task) => task.taskId)).toEqual(retry.taskIds);
  });
});

describe("停止与取消（S-07）", () => {
  test("TC-EXC-001 停止后不再下发任务，已下发任务不受影响", async () => {
    const clientId = "node-stop";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("停止技能");
    await ctx.scheduler.enqueue({
      tasks: [
        { instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "一", timeoutMs: 1000, skillIds: [skillId] },
        { instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n2", prompt: "二", timeoutMs: 1000, skillIds: [skillId] },
      ],
    });
    const first = await poll(ctx.scheduler, clientId, 1);
    expect(first.tasks).toHaveLength(1);

    await ctx.scheduler.requestStop(clientId);
    const stopped = await poll(ctx.scheduler, clientId, 1);
    expect(stopped.stop).toBe(true);
    expect(stopped.tasks).toEqual([]);
    expect((await ctx.scheduler.inspect(first.tasks[0]!.taskId)).state).toBe("dispatched");
  });

  test("TC-EXC-002 取消在跑任务：持续下发 cancelInstances 直到结算为 cancelled", async () => {
    const clientId = "node-cancel-running";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("取消技能");
    const enqueued = await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "取消", timeoutMs: 1000, skillIds: [skillId] }],
    });
    const taskId = enqueued.taskIds[0]!;
    await poll(ctx.scheduler, clientId, 1);

    expect((await ctx.scheduler.cancelInstances([instanceId])).requested).toBe(1);

    const running = [{ taskId, instanceId, startedAt: "2026-11-11T00:00:00.000Z" }];
    expect((await poll(ctx.scheduler, clientId, 0, { running })).cancelInstances).toEqual([
      instanceId,
    ]);

    await ctx.scheduler.acceptResult(clientId, {
      taskId,
      attempt: 1,
      status: "cancelled",
      message: "",
      truncated: false,
      stopReason: null,
      usage: null,
      error: { class: "cancelled", code: "cancelled_by_scheduler", message: "已取消" },
    });
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({ state: "done", outcome: "cancelled" });
    expect((await poll(ctx.scheduler, clientId, 0)).cancelInstances).toEqual([]);
  });

  test("TC-EXC-003 取消未下发任务直接结算为 cancelled，且不再下发", async () => {
    const clientId = "node-cancel-queued";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("排队取消技能");
    const enqueued = await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "排队", timeoutMs: 1000, skillIds: [skillId] }],
    });
    const taskId = enqueued.taskIds[0]!;

    await ctx.scheduler.cancelInstances([instanceId]);
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({ state: "done", outcome: "cancelled" });
    expect((await poll(ctx.scheduler, clientId, 1)).tasks).toEqual([]);
  });

  test("TC-EXC-004 重复停止与取消幂等", async () => {
    const clientId = "node-idempotent";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("幂等技能");
    await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "幂等", timeoutMs: 1000, skillIds: [skillId] }],
    });
    await ctx.scheduler.requestStop(clientId);
    await ctx.scheduler.requestStop(clientId);
    expect((await poll(ctx.scheduler, clientId, 1)).stop).toBe(true);

    expect((await ctx.scheduler.cancelInstances([instanceId])).requested).toBe(1);
    expect((await ctx.scheduler.cancelInstances([instanceId])).requested).toBe(0);
  });

  test("TC-EXC-005 取消超过阈值自行结算 cancelled，阈值前不重发且不占容量", async () => {
    const clientId = "node-cancel-settle";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("取消结算技能");
    const { clock, advance } = mutableClock();
    const scheduler = schedulerWith(clock);

    const enqueued = await scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "取消中的任务", timeoutMs: 1000, skillIds: [skillId] }],
    });
    const oldTaskId = enqueued.taskIds[0]!;
    expect((await poll(scheduler, clientId, 1)).tasks.map((task) => task.taskId)).toEqual([
      oldTaskId,
    ]);
    expect((await scheduler.cancelInstances([instanceId])).requested).toBe(1);

    // 阈值前：不重发、不结算，cancelInstances 仍按电平下发。
    const before = await poll(scheduler, clientId, 0);
    expect(before.tasks).toEqual([]);
    expect(before.cancelInstances).toEqual([instanceId]);
    expect(await scheduler.inspect(oldTaskId)).toMatchObject({ state: "dispatched" });

    // 取消中的旧任务不再占容量：同实例新任务在 free=1 时能派发。
    const next = await scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n2", prompt: "同实例新任务", timeoutMs: 1000, skillIds: [skillId] }],
    });
    const nextTaskId = next.taskIds[0]!;
    const dispatched = await poll(scheduler, clientId, 1);
    expect(dispatched.tasks.map((task) => task.taskId)).toEqual([nextTaskId]);
    expect(dispatched.cancelInstances).toEqual([instanceId]);
    expect(await scheduler.inspect(oldTaskId)).toMatchObject({ state: "dispatched" });

    // 超过 60000ms 后：调度器自行结算 cancelled，新的在跑任务不受影响。
    advance(60001);
    const after = await poll(scheduler, clientId, 1, {
      running: [{ taskId: nextTaskId, instanceId, startedAt: "2026-11-11T00:00:00.000Z" }],
    });
    expect(after.tasks).toEqual([]);
    expect(after.cancelInstances).toEqual([]);
    expect(await scheduler.inspect(oldTaskId)).toMatchObject({
      state: "done",
      outcome: "cancelled",
    });
    expect(await scheduler.inspect(nextTaskId)).toMatchObject({ state: "dispatched" });

    // 已自行结算后，client 迟到的 cancelled 回报不再生效。
    expect(
      await scheduler.acceptResult(clientId, {
        taskId: oldTaskId,
        attempt: 1,
        status: "cancelled",
        message: "",
        truncated: false,
        stopReason: null,
        usage: null,
        error: { class: "cancelled", code: "cancelled_by_scheduler", message: "已取消" },
      }),
    ).toEqual({ taskId: oldTaskId, accepted: false });
  });
});

describe("长轮询", () => {
  test("TC-EXD-007 无任务挂起到周期结束返回空批；新任务入队唤醒等待", async () => {
    const clientId = "node-hold";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("长轮询技能");

    const emptyStart = Date.now();
    const empty = await ctx.scheduler.poll(clientId, report(1), { holdMs: 40 });
    expect(empty.tasks).toEqual([]);
    expect(Date.now() - emptyStart).toBeGreaterThanOrEqual(30);

    const waiting = ctx.scheduler.poll(clientId, report(1), { holdMs: 1000 });
    await Bun.sleep(20);
    await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "唤醒", timeoutMs: 1000, skillIds: [skillId] }],
    });
    const woken = await waiting;
    expect(woken.tasks).toHaveLength(1);
  });
});

describe("节点门禁与观测", () => {
  test("TC-EXD-005 节点停用时不下发，恢复后继续派发", async () => {
    const clientId = "node-gate";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("门禁技能");
    await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "门禁", timeoutMs: 1000, skillIds: [skillId] }],
    });

    const harness = await ctx.harnessRead.getByClientId(clientId);
    await ctx.harnessService.setEnabled(harness!.id, harness!.revision, false);
    expect((await poll(ctx.scheduler, clientId, 1)).tasks).toEqual([]);

    await ctx.harnessService.setEnabled(harness!.id, harness!.revision + 1, true);
    expect((await poll(ctx.scheduler, clientId, 1)).tasks).toHaveLength(1);
  });

  test("TC-EXD-006 presence 返回最近 poll、free 与在跑数；未 poll 为 null", async () => {
    const clientId = "node-presence";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("观测技能");
    await ctx.scheduler.enqueue({
      tasks: [{ instanceId, taskSpacePath: taskSpaceOf(instanceId), nodeId: "n1", prompt: "观测", timeoutMs: 1000, skillIds: [skillId] }],
    });

    expect(await ctx.scheduler.presence([clientId])).toEqual([
      { clientId, lastPollAt: null, free: null, running: 0, capabilities: [] },
    ]);
    const decision = await poll(ctx.scheduler, clientId, 2);
    const view = (await ctx.scheduler.presence([clientId]))[0]!;
    expect(view.free).toBe(2);
    expect(view.running).toBe(0);
    expect(view.lastPollAt).not.toBeNull();
    expect(decision.tasks).toHaveLength(1);
  });
});

describe("入队事务与唤醒顺序（派发原子性）", () => {
  test("TC-EXD-030 传入 tx 时任务行随调用方事务提交：提交前不可见，回滚后不存在", async () => {
    const clientId = "node-tx-visibility";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("事务技能");
    const taskSpacePath = taskSpaceOf(instanceId);
    let taskId = "";
    let clientIds: string[] = [];

    await expect(
      ctx.db.transaction(async (tx) => {
        const enqueued = await ctx.scheduler.enqueue(
          {
            tasks: [
              {
                instanceId,
                nodeId: "n1",
                prompt: "事务任务",
                taskSpacePath,
                timeoutMs: 1800000,
                skillIds: [skillId],
              },
            ],
          },
          { tx },
        );
        taskId = enqueued.taskIds[0] as string;
        clientIds = enqueued.clientIds;
        const visible = await ctx.db.query<{ id: string }>("select id from task where id = $1", [taskId]);
        expect(visible).toHaveLength(0);
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");

    expect(clientIds).toEqual([clientId]);
    const rows = await ctx.db.query<{ id: string }>("select id from task where id = $1", [taskId]);
    expect(rows).toHaveLength(0);
    const decision = await poll(ctx.scheduler, clientId, 1);
    expect(decision.tasks).toHaveLength(0);
  });

  test("TC-EXD-031 传入 tx 时不唤醒，提交后 notifyClient 才唤醒", async () => {
    const clientId = "node-tx-notify";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("唤醒技能");
    const taskSpacePath = taskSpaceOf(instanceId);

    let settled = false;
    const pending = ctx.scheduler
      .poll(clientId, report(1), { holdMs: 2000 })
      .then((decision) => {
        settled = true;
        return decision;
      });
    await Bun.sleep(80);
    expect(settled).toBe(false);

    await ctx.db.transaction(async (tx) => {
      await ctx.scheduler.enqueue(
        {
          tasks: [
            {
              instanceId,
              nodeId: "n1",
              prompt: "唤醒任务",
              taskSpacePath,
              timeoutMs: 1800000,
              skillIds: [skillId],
            },
          ],
        },
        { tx },
      );
    });
    await Bun.sleep(80);
    expect(settled).toBe(false);

    ctx.scheduler.notifyClient(clientId);
    const decision = await pending;
    expect(settled).toBe(true);
    expect(decision.tasks).toHaveLength(1);
    expect(decision.tasks[0]!.nodeId).toBe("n1");
  });
});

describe("提示词历史只读端口（API-62 数据来源）", () => {
  test("按 run 归属隔离，含同节点被替换的旧 task", async () => {
    const runId = "0191f2f0-8888-7000-8000-000000000001";
    const otherRunId = "0191f2f0-8888-7000-8000-000000000002";
    const clientId = "node-prompts";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("提示词技能");
    const { clock, advance } = mutableClock();
    const scheduler = schedulerWith(clock);
    const taskSpacePath = taskSpaceOf(instanceId);
    const first = await scheduler.enqueue({
      tasks: [
        { instanceId, runId, nodeId: "n1", prompt: "初始提示词", taskSpacePath, timeoutMs: 1800000, skillIds: [skillId] },
      ],
    });
    advance(1000);
    const second = await scheduler.enqueue({
      tasks: [
        { instanceId, runId, nodeId: "n1", prompt: "确认后续跑", taskSpacePath, timeoutMs: 1800000, skillIds: [skillId] },
      ],
    });
    advance(1000);
    await scheduler.enqueue({
      tasks: [
        { instanceId, runId, nodeId: "n2", prompt: "别的节点", taskSpacePath, timeoutMs: 1800000, skillIds: [skillId] },
      ],
    });
    await scheduler.enqueue({
      tasks: [
        { instanceId, runId: otherRunId, nodeId: "n1", prompt: "另一个运行", taskSpacePath, timeoutMs: 1800000, skillIds: [skillId] },
      ],
    });
    const otherInstance = await enroll("node-prompts-other");
    await scheduler.enqueue({
      tasks: [
        {
          instanceId: otherInstance,
          runId: otherRunId,
          nodeId: "n1",
          prompt: "别的实例",
          taskSpacePath: taskSpaceOf(otherInstance),
          timeoutMs: 1800000,
          skillIds: [skillId],
        },
      ],
    });

    const all = await scheduler.listTaskPrompts({ runId, nodeId: "n1" });
    expect(all.map((item) => item.prompt)).toEqual(["初始提示词", "确认后续跑"]);
    expect(all[0]).toMatchObject({
      taskId: first.taskIds[0]!,
      attempt: 1,
      state: "queued",
      createdAt: "2026-11-11T00:00:00.000Z",
      dispatchedAt: null,
      finishedAt: null,
    });
    expect(all[1]!.taskId).toBe(second.taskIds[0]!);

    const other = await scheduler.listTaskPrompts({ runId: otherRunId, nodeId: "n1" });
    expect(other.map((item) => item.prompt)).toEqual(["另一个运行", "别的实例"]);

    const empty = await scheduler.listTaskPrompts({ runId, nodeId: "n9" });
    expect(empty).toEqual([]);
  });

  test("非法 runId 与 nodeId 抛出校验错误", async () => {
    const { clock } = mutableClock();
    const scheduler = schedulerWith(clock);
    await expect(
      scheduler.listTaskPrompts({ runId: "not-uuid", nodeId: "n1" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      scheduler.listTaskPrompts({
        runId: "0191f2f0-3333-7000-8000-000000000001",
        nodeId: "",
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("同工作区运行调度（REQ-0011）", () => {
  test("TC-EXD-011 同实例 run 任务串行；手工任务保持同 digest 并发", async () => {
    const clientId = "node-run-serial";
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill("run 串行技能");
    const { clock } = mutableClock();
    const scheduler = schedulerWith(clock);
    const enqueued = await scheduler.enqueue({
      tasks: [
        {
          instanceId,
          runId: "0191f2f0-aaaa-7000-8000-000000000001",
          nodeId: "n1",
          prompt: "运行甲",
          taskSpacePath: taskSpaceOf(instanceId),
          timeoutMs: 1000,
          skillIds: [skillId],
        },
        {
          instanceId,
          runId: "0191f2f0-aaaa-7000-8000-000000000002",
          nodeId: "n1",
          prompt: "运行乙",
          taskSpacePath: taskSpaceOf(instanceId),
          timeoutMs: 1000,
          skillIds: [skillId],
        },
      ],
    });

    const first = await poll(scheduler, clientId, 2);
    expect(first.tasks).toHaveLength(1);
    const firstTask = first.tasks[0]!;
    await scheduler.acceptResult(clientId, {
      taskId: firstTask.taskId,
      attempt: 1,
      status: "succeeded",
      message: "完成",
      truncated: false,
      stopReason: "end_turn",
      usage: null,
      error: null,
    });
    const second = await poll(scheduler, clientId, 1);
    expect(second.tasks).toHaveLength(1);
    expect(second.tasks[0]!.taskId).not.toBe(firstTask.taskId);
    expect(enqueued.taskIds).toContain(second.tasks[0]!.taskId);

    const manualInstance = await enroll(clientId);
    await scheduler.enqueue({
      tasks: [
        {
          instanceId: manualInstance,
          nodeId: "m1",
          prompt: "手工一",
          taskSpacePath: taskSpaceOf(manualInstance),
          timeoutMs: 1000,
          skillIds: [skillId],
        },
        {
          instanceId: manualInstance,
          nodeId: "m2",
          prompt: "手工二",
          taskSpacePath: taskSpaceOf(manualInstance),
          timeoutMs: 1000,
          skillIds: [skillId],
        },
      ],
    });
    expect((await poll(scheduler, clientId, 2)).tasks).toHaveLength(2);
  });

  test("TC-EXD-012 派发优先级：已答复 > 当前 run 延续（新结算优先）> 就绪 FIFO", async () => {
    const clientId = "node-run-priority";
    await bindNode(clientId);
    const skillId = await createSkill("run 优先级技能");
    const { clock } = mutableClock();
    const scheduler = schedulerWith(clock);
    const readyInstance = await enroll(clientId);
    const oldContinuationInstance = await enroll(clientId);
    const answeredInstance = await enroll(clientId);
    const newContinuationInstance = await enroll(clientId);
    const task = (instanceId: string, nodeId: string) => ({
      instanceId,
      nodeId,
      prompt: nodeId,
      taskSpacePath: taskSpaceOf(instanceId),
      timeoutMs: 1000,
      skillIds: [skillId],
    });

    await scheduler.enqueue({
      tasks: [{ ...task(readyInstance, "ready"), runId: "0191f2f0-bbbb-7000-8000-000000000001" }],
    });
    await scheduler.enqueue({
      tasks: [{
        ...task(oldContinuationInstance, "continuation-old"),
        runId: "0191f2f0-bbbb-7000-8000-000000000002",
        continuationAt: new Date("2026-11-11T00:00:01.000Z"),
      }],
    });
    await scheduler.enqueue({
      tasks: [{
        ...task(answeredInstance, "answered"),
        runId: "0191f2f0-bbbb-7000-8000-000000000003",
        answeredAt: new Date("2026-11-11T00:00:05.000Z"),
      }],
    });
    await scheduler.enqueue({
      tasks: [{
        ...task(newContinuationInstance, "continuation-new"),
        runId: "0191f2f0-bbbb-7000-8000-000000000004",
        continuationAt: new Date("2026-11-11T00:00:10.000Z"),
      }],
    });

    const decision = await poll(scheduler, clientId, 4);
    expect(decision.tasks.map((item) => item.nodeId)).toEqual([
      "answered",
      "continuation-new",
      "continuation-old",
      "ready",
    ]);
  });

  test("TC-EXD-013 跨实例不同 digest 可并发；同实例不同 digest 仍被门禁", async () => {
    const clientId = "node-run-digest";
    await bindNode(clientId);
    const skillA = await createSkill("run digest 甲");
    const skillB = await createSkill("run digest 乙");
    const firstInstance = await enroll(clientId);
    const secondInstance = await enroll(clientId);
    const sharedInstance = await enroll(clientId);
    const task = (instanceId: string, nodeId: string, skillId: string) => ({
      instanceId,
      nodeId,
      prompt: nodeId,
      taskSpacePath: taskSpaceOf(instanceId),
      timeoutMs: 1000,
      skillIds: [skillId],
    });

    await ctx.scheduler.enqueue({
      tasks: [task(firstInstance, "a", skillA), task(secondInstance, "b", skillB)],
    });
    const first = await poll(ctx.scheduler, clientId, 2);
    expect(first.tasks.map((item) => item.nodeId).sort()).toEqual(["a", "b"]);

    const running = first.tasks.map((item) => ({
      taskId: item.taskId,
      instanceId: item.instanceId,
      startedAt: "2026-11-11T00:00:00.000Z",
    }));
    await ctx.scheduler.enqueue({ tasks: [task(sharedInstance, "c", skillA)] });
    await ctx.scheduler.enqueue({ tasks: [task(sharedInstance, "d", skillB)] });
    const second = await poll(ctx.scheduler, clientId, 2, { running });
    expect(second.tasks).toHaveLength(1);
  });

  test("TC-EXC-006 任务级取消只影响目标；排队任务直接取消", async () => {
    const clientId = "node-task-cancel";
    await bindNode(clientId);
    const skillId = await createSkill("任务级取消技能");
    const firstInstance = await enroll(clientId);
    const secondInstance = await enroll(clientId);
    const queuedInstance = await enroll(clientId);
    const enqueued = await ctx.scheduler.enqueue({
      tasks: [
        {
          instanceId: firstInstance,
          nodeId: "c1",
          prompt: "取消甲",
          taskSpacePath: taskSpaceOf(firstInstance),
          timeoutMs: 1000,
          skillIds: [skillId],
        },
        {
          instanceId: secondInstance,
          nodeId: "c2",
          prompt: "不取消乙",
          taskSpacePath: taskSpaceOf(secondInstance),
          timeoutMs: 1000,
          skillIds: [skillId],
        },
      ],
    });
    await poll(ctx.scheduler, clientId, 2);

    await expect(ctx.scheduler.cancelTasks([enqueued.taskIds[0]!])).resolves.toEqual({ requested: 1 });
    const afterCancel = await poll(ctx.scheduler, clientId, 0);
    expect(afterCancel.cancelInstances).toEqual([firstInstance]);

    const queued = await ctx.scheduler.enqueue({
      tasks: [{
        instanceId: queuedInstance,
        nodeId: "q1",
        prompt: "排队取消",
        taskSpacePath: taskSpaceOf(queuedInstance),
        timeoutMs: 1000,
        skillIds: [skillId],
      }],
    });
    expect(await ctx.scheduler.cancelTasks([queued.taskIds[0]!])).toEqual({ requested: 1 });
    expect(await ctx.scheduler.inspect(queued.taskIds[0]!)).toMatchObject({
      state: "done",
      outcome: "cancelled",
    });
  });
});

describe("工作区失败与同工作区其他 run（REQ-0011）", () => {
  test("TC-EXR-008 workspace 失败不结算同实例其他 run 的排队任务", async () => {
    const clientId = "node-run-workspace-fail";
    await bindNode(clientId);
    const skillId = await createSkill("run 失败技能");
    const instanceId = await enroll(clientId);
    await ctx.scheduler.enqueue({
      tasks: [
        {
          instanceId,
          runId: "0191f2f0-cccc-7000-8000-000000000001",
          nodeId: "n1",
          prompt: "甲",
          taskSpacePath: taskSpaceOf(instanceId),
          timeoutMs: 1000,
          skillIds: [skillId],
        },
        {
          instanceId,
          runId: "0191f2f0-cccc-7000-8000-000000000002",
          nodeId: "n1",
          prompt: "乙",
          taskSpacePath: taskSpaceOf(instanceId),
          timeoutMs: 1000,
          skillIds: [skillId],
        },
      ],
    });
    const first = await poll(ctx.scheduler, clientId, 1);
    expect(first.tasks).toHaveLength(1);
    const firstTask = first.tasks[0]!;
    await ctx.scheduler.acceptResult(clientId, {
      taskId: firstTask.taskId,
      attempt: 1,
      status: "failed",
      message: "目录不可写",
      truncated: false,
      stopReason: null,
      usage: null,
      error: { class: "workspace", code: "workspace_missing", message: "目录不可写" },
    });
    expect(await ctx.scheduler.inspect(firstTask.taskId)).toMatchObject({
      state: "done",
      outcome: "failed",
    });
    const second = await poll(ctx.scheduler, clientId, 1);
    expect(second.tasks).toHaveLength(1);
    expect(second.tasks[0]!.taskId).not.toBe(firstTask.taskId);
  });
});

describe("任务用量持久化（REQ-0104）", () => {
  type UsageRow = {
    attempt: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    totalTokens: number;
  };

  async function usageRows(taskId: string): Promise<UsageRow[]> {
    const rows = await ctx.db.query<{
      attempt: number;
      input_tokens: number | string | bigint;
      output_tokens: number | string | bigint;
      cache_read_tokens: number | string | bigint;
      cache_write_tokens: number | string | bigint;
      total_tokens: number | string | bigint;
    }>(
      `select attempt, input_tokens, output_tokens, cache_read_tokens,
              cache_write_tokens, total_tokens
         from task_usage where task_id = $1 order by attempt`,
      [taskId],
    );
    return rows.map((row) => ({
      attempt: row.attempt,
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      cacheReadTokens: Number(row.cache_read_tokens),
      cacheWriteTokens: Number(row.cache_write_tokens),
      totalTokens: Number(row.total_tokens),
    }));
  }

  async function prepareClient(
    clientId: string,
  ): Promise<{ instanceId: string; skillId: string }> {
    await bindNode(clientId);
    const instanceId = await enroll(clientId);
    const skillId = await createSkill(`用量技能-${clientId}`);
    return { instanceId, skillId };
  }

  async function setupTask(
    clientId: string,
    env: { instanceId: string; skillId: string },
    prompt: string,
  ): Promise<string> {
    const enqueued = await ctx.scheduler.enqueue({
      tasks: [{
        instanceId: env.instanceId,
        taskSpacePath: taskSpaceOf(env.instanceId),
        nodeId: "n1",
        prompt,
        timeoutMs: 1000,
        skillIds: [env.skillId],
      }],
    });
    const taskId = enqueued.taskIds[0]!;
    const dispatched = await poll(ctx.scheduler, clientId, 1);
    expect(dispatched.tasks[0]).toMatchObject({ taskId, attempt: 1 });
    return taskId;
  }

  function succeededResult(
    taskId: string,
    usage: unknown,
    attempt = 1,
  ): TaskResult {
    return {
      taskId,
      attempt,
      status: "succeeded",
      message: "完成",
      truncated: false,
      stopReason: "end_turn",
      usage: usage as TaskResult["usage"],
      error: null,
    };
  }

  test("TC-EXU-001 完整、旧格式与仅总计用量按 (task_id, attempt) 落库，缺 total 由分量求和", async () => {
    const clientId = "node-usage-full";
    const env = await prepareClient(clientId);
    const fullTaskId = await setupTask(clientId, env, "完整用量");
    expect(
      await ctx.scheduler.acceptResult(
        clientId,
        succeededResult(fullTaskId, {
          inputTokens: 11,
          outputTokens: 7,
          cacheReadTokens: 300,
          cacheWriteTokens: 40,
          totalTokens: 358,
        }),
      ),
    ).toEqual({ taskId: fullTaskId, accepted: true });
    expect(await ctx.scheduler.inspect(fullTaskId)).toMatchObject({
      state: "done",
      outcome: "succeeded",
    });
    expect(await usageRows(fullTaskId)).toEqual([{
      attempt: 1,
      inputTokens: 11,
      outputTokens: 7,
      cacheReadTokens: 300,
      cacheWriteTokens: 40,
      totalTokens: 358,
    }]);

    const legacyTaskId = await setupTask(clientId, env, "旧格式用量");
    expect(
      await ctx.scheduler.acceptResult(
        clientId,
        succeededResult(legacyTaskId, { inputTokens: 10, outputTokens: 5 }),
      ),
    ).toEqual({ taskId: legacyTaskId, accepted: true });
    expect(await usageRows(legacyTaskId)).toEqual([{
      attempt: 1,
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 15,
    }]);

    const totalOnlyTaskId = await setupTask(clientId, env, "仅总计用量");
    expect(
      await ctx.scheduler.acceptResult(
        clientId,
        succeededResult(totalOnlyTaskId, { totalTokens: 99 }),
      ),
    ).toEqual({ taskId: totalOnlyTaskId, accepted: true });
    expect(await usageRows(totalOnlyTaskId)).toEqual([{
      attempt: 1,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      totalTokens: 99,
    }]);
  });

  test("TC-EXU-002 空值、缺失、非法与未知字段安全降级；部分合法按有效值落库", async () => {
    const clientId = "node-usage-safe";
    const env = await prepareClient(clientId);
    const cases: { prompt: string; usage: unknown }[] = [
      { prompt: "空值", usage: null },
      { prompt: "空对象", usage: {} },
      {
        prompt: "全非法",
        usage: {
          inputTokens: -1,
          outputTokens: 1.5,
          cacheReadTokens: "12",
          cacheWriteTokens: Number.NaN,
          totalTokens: Number.POSITIVE_INFINITY,
          unknown: 9,
        },
      },
      {
        prompt: "部分合法",
        usage: { inputTokens: -3, outputTokens: 8, cacheReadTokens: 4, totalTokens: 20, extra: 99 },
      },
      {
        prompt: "非法 total 回退求和",
        usage: { inputTokens: 4, outputTokens: "bad", totalTokens: -2 },
      },
    ];
    for (const item of cases) {
      const taskId = await setupTask(clientId, env, item.prompt);
      expect(
        await ctx.scheduler.acceptResult(clientId, succeededResult(taskId, item.usage)),
      ).toEqual({ taskId, accepted: true });
      expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
        state: "done",
        outcome: "succeeded",
      });
      const rows = await usageRows(taskId);
      if (item.prompt === "部分合法") {
        expect(rows).toEqual([{
          attempt: 1,
          inputTokens: 0,
          outputTokens: 8,
          cacheReadTokens: 4,
          cacheWriteTokens: 0,
          totalTokens: 20,
        }]);
      } else if (item.prompt === "非法 total 回退求和") {
        expect(rows).toEqual([{
          attempt: 1,
          inputTokens: 4,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 4,
        }]);
      } else {
        expect(rows).toEqual([]);
      }
    }

    const missingTaskId = await setupTask(clientId, env, "缺失 usage 字段");
    const body = succeededResult(missingTaskId, null);
    delete (body as { usage?: unknown }).usage;
    expect(await ctx.scheduler.acceptResult(clientId, body)).toEqual({
      taskId: missingTaskId,
      accepted: true,
    });
    expect(await usageRows(missingTaskId)).toEqual([]);

    const duplicateTaskId = await setupTask(clientId, env, "重复上报");
    const original = {
      inputTokens: 11,
      outputTokens: 7,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
      totalTokens: 23,
    };
    expect(
      await ctx.scheduler.acceptResult(clientId, succeededResult(duplicateTaskId, original)),
    ).toEqual({ taskId: duplicateTaskId, accepted: true });
    expect(
      await ctx.scheduler.acceptResult(
        clientId,
        succeededResult(duplicateTaskId, { inputTokens: 999, outputTokens: 999 }),
      ),
    ).toEqual({ taskId: duplicateTaskId, accepted: false });
    expect(await usageRows(duplicateTaskId)).toEqual([{
      attempt: 1,
      ...original,
    }]);
  });

  test("TC-EXU-003 同 task 多 attempt 各自记录；失败/取消/超时带 usage 同样落库", async () => {
    const clientId = "node-usage-attempts";
    const env = await prepareClient(clientId);
    const multiTaskId = await setupTask(clientId, env, "多 attempt");
    const timeoutResult: TaskResult = {
      taskId: multiTaskId,
      attempt: 1,
      status: "timeout",
      sessionId: "session-multi",
      message: "超时",
      truncated: false,
      stopReason: null,
      usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
      error: { class: "timeout", code: "prompt_timeout", message: "超时" },
    };
    expect(await ctx.scheduler.acceptResult(clientId, timeoutResult)).toEqual({
      taskId: multiTaskId,
      accepted: true,
    });
    expect(await ctx.scheduler.inspect(multiTaskId)).toMatchObject({
      state: "done",
      outcome: "failed",
    });
    expect(await ctx.scheduler.resumeTask(clientId, multiTaskId, "session-multi")).toMatchObject({
      taskId: multiTaskId,
      state: "queued",
      attempt: 2,
    });
    const reopened = await poll(ctx.scheduler, clientId, 1);
    expect(reopened.tasks[0]).toMatchObject({ taskId: multiTaskId, attempt: 2 });
    expect(
      await ctx.scheduler.acceptResult(
        clientId,
        succeededResult(
          multiTaskId,
          { inputTokens: 9, outputTokens: 3, cacheReadTokens: 1, totalTokens: 13 },
          2,
        ),
      ),
    ).toEqual({ taskId: multiTaskId, accepted: true });
    expect(await usageRows(multiTaskId)).toEqual([
      {
        attempt: 1,
        inputTokens: 5,
        outputTokens: 2,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: 7,
      },
      {
        attempt: 2,
        inputTokens: 9,
        outputTokens: 3,
        cacheReadTokens: 1,
        cacheWriteTokens: 0,
        totalTokens: 13,
      },
    ]);

    const statuses = [
      { status: "failed" as const, outcome: "failed", errorClass: "runtime" as const },
      { status: "cancelled" as const, outcome: "cancelled", errorClass: "cancelled" as const },
      { status: "timeout" as const, outcome: "failed", errorClass: "timeout" as const },
    ];
    for (const [index, item] of statuses.entries()) {
      const taskId = await setupTask(clientId, env, `状态-${item.status}`);
      const result: TaskResult = {
        taskId,
        attempt: 1,
        status: item.status,
        message: item.status,
        truncated: false,
        stopReason: null,
        usage: { outputTokens: index + 1 },
        error: { class: item.errorClass, code: item.status, message: item.status },
      };
      expect(await ctx.scheduler.acceptResult(clientId, result)).toEqual({
        taskId,
        accepted: true,
      });
      expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
        state: "done",
        outcome: item.outcome,
      });
      expect(await usageRows(taskId)).toEqual([{
        attempt: 1,
        inputTokens: 0,
        outputTokens: index + 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        totalTokens: index + 1,
      }]);
    }
  });

  test("TC-EXU-004 用量写入失败不改变结果接受与任务结算", async () => {
    const clientId = "node-usage-fail";
    const env = await prepareClient(clientId);
    const taskId = await setupTask(clientId, env, "写入失败");
    await ctx.db.query(`
      create or replace function fail_task_usage_write() returns trigger as $$
      begin
        raise exception 'task_usage write failed';
      end;
      $$ language plpgsql
    `);
    await ctx.db.query(
      `create trigger task_usage_fail_write before insert or update on task_usage
         for each row execute function fail_task_usage_write()`,
    );
    try {
      expect(
        await ctx.scheduler.acceptResult(
          clientId,
          succeededResult(taskId, { inputTokens: 7, outputTokens: 3, totalTokens: 10 }),
        ),
      ).toEqual({ taskId, accepted: true });
      expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
        state: "done",
        outcome: "succeeded",
      });
      expect(await usageRows(taskId)).toEqual([]);
    } finally {
      await ctx.db.query("drop trigger if exists task_usage_fail_write on task_usage");
      await ctx.db.query("drop function if exists fail_task_usage_write()");
    }
  });
});

describe("续跑提示词与重开资格（REQ-0115）", () => {
  test("resumePrompt 非字符串/超 16384 字节拒绝；trim 后空按默认；校验先于幂等", async () => {
    const clientId = "node-resume-prompt-validate";
    const env = await prepareResumeClient(clientId);
    const taskId = await enqueueSingleTask(env, "提示词校验任务");
    await poll(ctx.scheduler, clientId, 1);
    expect(
      await ctx.scheduler.acceptResult(clientId, {
        taskId,
        attempt: 1,
        status: "timeout",
        sessionId: "sess-1",
        message: "超时",
        truncated: false,
        stopReason: null,
        usage: null,
        error: { class: "timeout", code: "prompt_timeout", message: "超时" },
      }),
    ).toEqual({ taskId, accepted: true });

    await expect(
      ctx.scheduler.resumeTask(clientId, taskId, "sess-1", { resumePrompt: 123 as never }),
    ).rejects.toMatchObject({
      code: "validation_error",
      details: { field: "resumePrompt", reason: "必须是字符串" },
    });
    await expect(
      ctx.scheduler.resumeTask(clientId, taskId, "sess-1", { resumePrompt: "a".repeat(16385) }),
    ).rejects.toMatchObject({
      code: "validation_error",
      details: { field: "resumePrompt", reason: "不能超过 16384 字节" },
    });
    await expect(
      ctx.scheduler.resumeTask(clientId, taskId, "sess-1", { resumePrompt: "中".repeat(5462) }),
    ).rejects.toMatchObject({
      code: "validation_error",
      details: { field: "resumePrompt", reason: "不能超过 16384 字节" },
    });
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
      state: "done",
      outcome: "failed",
      attempt: 1,
    });

    const exact = "a".repeat(16384);
    expect(
      await ctx.scheduler.resumeTask(clientId, taskId, "sess-1", { resumePrompt: `  ${exact}  ` }),
    ).toMatchObject({ taskId, state: "queued", attempt: 2, paused: false });
    expect((await readTaskRow(taskId)).resume_prompt).toBe(exact);

    // 已排队幂等态也先做提示词校验。
    await expect(
      ctx.scheduler.resumeTask(clientId, taskId, "sess-1", { resumePrompt: false as never }),
    ).rejects.toMatchObject({
      code: "validation_error",
      details: { field: "resumePrompt", reason: "必须是字符串" },
    });
    // 同 session 重复续跑幂等：返回当前快照，忽略新提示词。
    expect(
      await ctx.scheduler.resumeTask(clientId, taskId, "sess-1", { resumePrompt: "不应覆盖" }),
    ).toMatchObject({ state: "queued", attempt: 2 });
    expect((await readTaskRow(taskId)).resume_prompt).toBe(exact);
    await expect(
      ctx.scheduler.resumeTask(clientId, taskId, "other-session", { resumePrompt: "x" }),
    ).rejects.toMatchObject({ code: "invalid_state", details: { reason: "task_not_resumable" } });
  });

  test("resumePrompt 随重开写入、随 attempt 快照、默认清空且不改写原 prompt", async () => {
    const clientId = "node-resume-prompt-snapshot";
    const env = await prepareResumeClient(clientId);
    const taskId = await enqueueSingleTask(env, "原始任务提示词");
    const first = (await poll(ctx.scheduler, clientId, 1)).tasks[0]!;
    expect("resumePrompt" in first).toBe(false);
    expect(await readAttemptResumePrompts(taskId)).toEqual([{ attempt: 1, resume_prompt: null }]);
    expect((await ctx.scheduler.inspect(taskId)).paused).toBe(false);

    const timeoutResult = (attempt: number): TaskResult => ({
      taskId,
      attempt,
      status: "timeout",
      sessionId: "sess-snap",
      message: "超时",
      truncated: false,
      stopReason: null,
      usage: null,
      error: { class: "timeout", code: "idle_timeout", message: "空闲超时" },
    });

    expect(await ctx.scheduler.acceptResult(clientId, timeoutResult(1))).toEqual({
      taskId,
      accepted: true,
    });
    expect(
      await ctx.scheduler.resumeTask(clientId, taskId, "sess-snap", {
        resumePrompt: "第一次续跑提示",
      }),
    ).toMatchObject({ state: "queued", attempt: 2, paused: false });
    const second = (await poll(ctx.scheduler, clientId, 1)).tasks[0]!;
    expect(second).toMatchObject({
      taskId,
      attempt: 2,
      prompt: "原始任务提示词",
      resumeSessionId: "sess-snap",
      resumePrompt: "第一次续跑提示",
    });
    expect((await readTaskRow(taskId)).prompt).toBe("原始任务提示词");
    expect((await readTaskRow(taskId)).resume_prompt).toBe("第一次续跑提示");

    await ctx.scheduler.acceptResult(clientId, timeoutResult(2));
    await ctx.scheduler.resumeTask(clientId, taskId, "sess-snap", {
      resumePrompt: "  第二次续跑提示  ",
    });
    const third = (await poll(ctx.scheduler, clientId, 1)).tasks[0]!;
    expect(third).toMatchObject({
      attempt: 3,
      resumePrompt: "第二次续跑提示",
      prompt: "原始任务提示词",
    });

    await ctx.scheduler.acceptResult(clientId, timeoutResult(3));
    expect(
      await ctx.scheduler.resumeTask(clientId, taskId, "sess-snap", { resumePrompt: "  \n\t " }),
    ).toMatchObject({ state: "queued", attempt: 4 });
    expect((await readTaskRow(taskId)).resume_prompt).toBeNull();
    const fourth = (await poll(ctx.scheduler, clientId, 1)).tasks[0]!;
    expect(fourth.attempt).toBe(4);
    expect("resumePrompt" in fourth).toBe(false);
    expect(fourth.prompt).toBe("原始任务提示词");
    expect(await readAttemptResumePrompts(taskId)).toEqual([
      { attempt: 1, resume_prompt: null },
      { attempt: 2, resume_prompt: "第一次续跑提示" },
      { attempt: 3, resume_prompt: "第二次续跑提示" },
      { attempt: 4, resume_prompt: null },
    ]);
  });

  test("同 attempt 重发不覆盖已有 task_attempt.resume_prompt 快照", async () => {
    const clientId = "node-resume-prompt-resent";
    const env = await prepareResumeClient(clientId);
    const taskId = await enqueueSingleTask(env, "重发任务");
    await poll(ctx.scheduler, clientId, 1);
    await ctx.scheduler.acceptResult(clientId, {
      taskId,
      attempt: 1,
      status: "timeout",
      sessionId: "sess-resent",
      message: "超时",
      truncated: false,
      stopReason: null,
      usage: null,
      error: { class: "timeout", code: "timeout", message: "超时" },
    });
    await ctx.scheduler.resumeTask(clientId, taskId, "sess-resent", { resumePrompt: "重发提示" });
    expect((await poll(ctx.scheduler, clientId, 1)).tasks[0]).toMatchObject({
      taskId,
      attempt: 2,
      resumePrompt: "重发提示",
    });
    await ctx.db.query(
      "update task_attempt set resume_prompt = $3 where task_id = $1 and attempt = $2",
      [taskId, 2, "审计快照"],
    );
    const resent = (await poll(ctx.scheduler, clientId, 1)).tasks[0]!;
    expect(resent).toMatchObject({ taskId, attempt: 2, resumePrompt: "重发提示" });
    expect(await readAttemptResumePrompts(taskId)).toEqual([
      { attempt: 1, resume_prompt: null },
      { attempt: 2, resume_prompt: "审计快照" },
    ]);
  });

  test("resumeTask 传入 tx 在调用方事务内写入 resumePrompt，回滚不生效", async () => {
    const clientId = "node-resume-prompt-tx";
    const env = await prepareResumeClient(clientId);
    const taskId = await enqueueSingleTask(env, "事务重开");
    await poll(ctx.scheduler, clientId, 1);
    await ctx.scheduler.acceptResult(clientId, {
      taskId,
      attempt: 1,
      status: "timeout",
      sessionId: "sess-tx",
      message: "超时",
      truncated: false,
      stopReason: null,
      usage: null,
      error: { class: "timeout", code: "timeout", message: "超时" },
    });

    await expect(
      ctx.db.transaction(async (tx) => {
        await ctx.scheduler.resumeTask(clientId, taskId, "sess-tx", {
          resumePrompt: "事务回滚提示",
          tx,
        });
        const inside = await tx.one<{ state: string; resume_prompt: string | null }>(
          "select state, resume_prompt from task where id = $1",
          [taskId],
        );
        expect(inside).toEqual({ state: "queued", resume_prompt: "事务回滚提示" });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
      state: "done",
      outcome: "failed",
      attempt: 1,
    });
    expect((await readTaskRow(taskId)).resume_prompt).toBeNull();

    await ctx.db.transaction(async (tx) => {
      await ctx.scheduler.resumeTask(clientId, taskId, "sess-tx", {
        resumePrompt: "事务提交提示",
        tx,
      });
    });
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
      state: "queued",
      attempt: 2,
    });
    expect((await readTaskRow(taskId)).resume_prompt).toBe("事务提交提示");
  });

  test("仅 timeout 类、清单外部码（class=runtime）与人工暂停 cancelled 可重开；其余拒绝", async () => {
    const clientId = "node-reopen-policy";
    const env = await prepareResumeClient(clientId);
    const acceptedCases: {
      label: string;
      status: "failed" | "timeout";
      error: TaskError;
    }[] = [
      {
        label: "timeout 状态",
        status: "timeout",
        error: { class: "timeout", code: "prompt_timeout", message: "超时" },
      },
      {
        label: "timeout 类别",
        status: "failed",
        error: { class: "timeout", code: "custom_timeout", message: "类别超时" },
      },
      {
        label: "runtime + timeout 码",
        status: "failed",
        error: { class: "runtime", code: "idle_timeout", message: "旧码超时" },
      },
      {
        label: "external_gateway_auth_failed",
        status: "failed",
        error: { class: "runtime", code: "external_gateway_auth_failed", message: "401" },
      },
      {
        label: "external_upstream_unavailable",
        status: "failed",
        error: { class: "runtime", code: "external_upstream_unavailable", message: "503" },
      },
      {
        label: "external_network_failed",
        status: "failed",
        error: { class: "runtime", code: "external_network_failed", message: "ECONNRESET" },
      },
    ];
    for (const item of acceptedCases) {
      const taskId = await enqueueSingleTask(env, `可重开-${item.label}`);
      await poll(ctx.scheduler, clientId, 1);
      expect(
        await ctx.scheduler.acceptResult(clientId, {
          taskId,
          attempt: 1,
          status: item.status,
          sessionId: "sess-policy",
          message: item.error.message,
          truncated: false,
          stopReason: null,
          usage: null,
          error: item.error,
        }),
      ).toEqual({ taskId, accepted: true });
      expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
        state: "done",
        outcome: "failed",
        error: item.error,
        paused: false,
      });
      expect(
        await ctx.scheduler.resumeTask(clientId, taskId, "sess-policy", { resumePrompt: "继续" }),
      ).toMatchObject({ taskId, state: "queued", attempt: 2, paused: false });
      expect((await ctx.scheduler.inspect(taskId)).error).toBeUndefined();
      await ctx.scheduler.cancelTasks([taskId]);
    }

    const rejectedCases: {
      label: string;
      status: "failed" | "cancelled" | "succeeded";
      error: TaskError | null;
    }[] = [
      {
        label: "prompt_failed 未命中清单",
        status: "failed",
        error: { class: "runtime", code: "prompt_failed", message: "失败" },
      },
      {
        label: "workspace 失败",
        status: "failed",
        error: { class: "workspace", code: "workspace_missing", message: "目录不可写" },
      },
      {
        label: "外部码但类别非 runtime",
        status: "failed",
        error: { class: "protocol", code: "external_gateway_auth_failed", message: "协议" },
      },
      {
        label: "未知外部码",
        status: "failed",
        error: { class: "runtime", code: "external_unknown", message: "未知外部错误" },
      },
      {
        label: "重派耗尽",
        status: "failed",
        error: { class: "scheduler", code: "dispatch_attempts_exhausted", message: "重派耗尽" },
      },
      {
        label: "无暂停标记的取消",
        status: "cancelled",
        error: { class: "cancelled", code: "cancelled_by_scheduler", message: "已取消" },
      },
      { label: "成功任务", status: "succeeded", error: null },
    ];
    for (const item of rejectedCases) {
      const taskId = await enqueueSingleTask(env, `不可重开-${item.label}`);
      await poll(ctx.scheduler, clientId, 1);
      expect(
        await ctx.scheduler.acceptResult(clientId, {
          taskId,
          attempt: 1,
          status: item.status,
          message: "",
          truncated: false,
          stopReason: null,
          usage: null,
          error: item.error,
        }),
      ).toEqual({ taskId, accepted: true });
      await expect(
        ctx.scheduler.resumeTask(clientId, taskId, "sess-reject", { resumePrompt: "继续" }),
      ).rejects.toMatchObject({ code: "invalid_state", details: { reason: "task_not_resumable" } });
      expect(await ctx.scheduler.inspect(taskId)).toMatchObject({ state: "done", attempt: 1 });
    }

    const doneTaskId = await enqueueSingleTask(env, "归属校验任务");
    await poll(ctx.scheduler, clientId, 1);
    await ctx.scheduler.acceptResult(clientId, {
      taskId: doneTaskId,
      attempt: 1,
      status: "succeeded",
      message: "完成",
      truncated: false,
      stopReason: "end_turn",
      usage: null,
      error: null,
    });
    await expect(
      ctx.scheduler.resumeTask("other-client", doneTaskId, "sess-x"),
    ).rejects.toBeInstanceOf(TaskNotFoundError);
    await expect(
      ctx.scheduler.resumeTask(clientId, "0191f2f0-6666-7000-8000-000000000001", "sess-x"),
    ).rejects.toBeInstanceOf(TaskNotFoundError);
  });

  test("提示词历史返回原 prompt 与当前 resumePrompt，续跑不改写原 prompt", async () => {
    const clientId = "node-resume-prompt-view";
    const env = await prepareResumeClient(clientId);
    const runId = "0191f2f0-8888-7000-8000-000000000009";
    const taskId = await enqueueSingleTask(env, "初始节点提示词", { runId, nodeId: "n1" });
    await poll(ctx.scheduler, clientId, 1);
    await ctx.scheduler.acceptResult(clientId, {
      taskId,
      attempt: 1,
      status: "timeout",
      sessionId: "sess-view",
      message: "超时",
      truncated: false,
      stopReason: null,
      usage: null,
      error: { class: "timeout", code: "timeout", message: "超时" },
    });
    await ctx.scheduler.resumeTask(clientId, taskId, "sess-view", { resumePrompt: "人工续跑提示" });
    const firstView = await ctx.scheduler.listTaskPrompts({ runId, nodeId: "n1" });
    expect(firstView).toHaveLength(1);
    expect(firstView[0]).toMatchObject({
      taskId,
      attempt: 2,
      state: "queued",
      prompt: "初始节点提示词",
      resumePrompt: "人工续跑提示",
    });
    await poll(ctx.scheduler, clientId, 1);
    await ctx.scheduler.acceptResult(clientId, {
      taskId,
      attempt: 2,
      status: "timeout",
      sessionId: "sess-view",
      message: "超时",
      truncated: false,
      stopReason: null,
      usage: null,
      error: { class: "timeout", code: "timeout", message: "超时" },
    });
    await ctx.scheduler.resumeTask(clientId, taskId, "sess-view");
    const secondView = await ctx.scheduler.listTaskPrompts({ runId, nodeId: "n1" });
    expect(secondView).toHaveLength(1);
    expect(secondView[0]).toMatchObject({
      taskId,
      attempt: 3,
      prompt: "初始节点提示词",
      resumePrompt: null,
    });
  });
});

describe("人工暂停、彻底终止与对账（REQ-0115）", () => {
  test("pauseTasks 校验与 queued：直接结算 done(cancelled) manual_pause、幂等、可重开", async () => {
    const clientId = "node-pause-queued";
    const env = await prepareResumeClient(clientId);
    await expect(ctx.scheduler.pauseTasks([])).rejects.toMatchObject({
      code: "validation_error",
      details: { field: "taskIds" },
    });
    await expect(ctx.scheduler.pauseTasks(["not-uuid"])).rejects.toMatchObject({
      code: "validation_error",
      details: { field: "taskIds" },
    });

    const taskId = await enqueueSingleTask(env, "排队暂停");
    expect((await ctx.scheduler.inspect(taskId)).paused).toBe(false);
    expect(await ctx.scheduler.pauseTasks([taskId, taskId])).toEqual({ requested: 1 });
    const snapshot = await ctx.scheduler.inspect(taskId);
    expect(snapshot).toMatchObject({
      taskId,
      state: "done",
      outcome: "cancelled",
      paused: true,
      error: { class: "cancelled", code: "manual_pause", message: "人工暂停" },
    });
    expect(snapshot.finishedAt).toBeDefined();
    const row = await readTaskRow(taskId);
    expect(row.cancel_requested_at).toBeNull();
    expect(row.pause_requested_at).not.toBeNull();
    expect((await poll(ctx.scheduler, clientId, 1)).tasks).toEqual([]);

    expect(await ctx.scheduler.pauseTasks([taskId])).toEqual({ requested: 0 });
    expect(await ctx.scheduler.inspect(taskId)).toEqual(snapshot);

    expect(await ctx.scheduler.resumeTask(clientId, taskId, "sess-paused")).toMatchObject({
      taskId,
      state: "queued",
      attempt: 2,
      paused: false,
    });
    const reopened = await readTaskRow(taskId);
    expect(reopened.pause_requested_at).toBeNull();
    expect(reopened.resume_prompt).toBeNull();
    expect(reopened.outcome).toBeNull();
    expect(reopened.error).toBeNull();
  });

  test("pauseTasks dispatched：打取消+暂停标记、持续下发 cancelInstances、结算后保留暂停标记可重开", async () => {
    const clientId = "node-pause-dispatched";
    const env = await prepareResumeClient(clientId);
    const taskId = await enqueueSingleTask(env, "运行中暂停");
    await poll(ctx.scheduler, clientId, 1);

    expect(await ctx.scheduler.pauseTasks([taskId])).toEqual({ requested: 1 });
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
      taskId,
      state: "dispatched",
      attempt: 1,
      paused: true,
    });
    const row = await readTaskRow(taskId);
    expect(row.cancel_requested_at).not.toBeNull();
    expect(row.pause_requested_at).not.toBeNull();

    const polled = await poll(ctx.scheduler, clientId, 1);
    expect(polled.tasks).toEqual([]);
    expect(polled.cancelInstances).toEqual([env.instanceId]);
    expect(await ctx.scheduler.pauseTasks([taskId])).toEqual({ requested: 1 });
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
      state: "dispatched",
      paused: true,
    });
    await expect(
      ctx.scheduler.resumeTask(clientId, taskId, "sess-dispatched", { resumePrompt: "稍后续跑" }),
    ).rejects.toMatchObject({ code: "invalid_state", details: { reason: "task_not_resumable" } });

    expect(
      await ctx.scheduler.acceptResult(clientId, {
        taskId,
        attempt: 1,
        status: "cancelled",
        sessionId: "sess-dispatched",
        message: "已停止",
        truncated: false,
        stopReason: null,
        usage: null,
        error: { class: "cancelled", code: "cancelled_by_scheduler", message: "已停止" },
      }),
    ).toEqual({ taskId, accepted: true });
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
      state: "done",
      outcome: "cancelled",
      paused: true,
      error: { class: "cancelled", code: "cancelled_by_scheduler", message: "已停止" },
    });
    expect((await readTaskRow(taskId)).pause_requested_at).not.toBeNull();
    expect((await poll(ctx.scheduler, clientId, 0)).cancelInstances).toEqual([]);

    expect(
      await ctx.scheduler.resumeTask(clientId, taskId, "sess-dispatched", {
        resumePrompt: "暂停后续跑",
      }),
    ).toMatchObject({ taskId, state: "queued", attempt: 2, paused: false });
    expect((await readTaskRow(taskId)).pause_requested_at).toBeNull();
    const reopened = (await poll(ctx.scheduler, clientId, 1)).tasks[0]!;
    expect(reopened).toMatchObject({
      taskId,
      attempt: 2,
      resumeSessionId: "sess-dispatched",
      resumePrompt: "暂停后续跑",
    });
    expect(
      await ctx.scheduler.acceptResult(clientId, {
        taskId,
        attempt: 1,
        status: "cancelled",
        message: "",
        truncated: false,
        stopReason: null,
        usage: null,
        error: { class: "cancelled", code: "cancelled_by_scheduler", message: "已取消" },
      }),
    ).toEqual({ taskId, accepted: false });
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
      state: "dispatched",
      attempt: 2,
    });
  });

  test("done 任务 pauseTasks 幂等不改；cancelTasks 清暂停标记且之后不可因暂停重开", async () => {
    const clientId = "node-pause-cancel";
    const env = await prepareResumeClient(clientId);
    const doneTaskId = await enqueueSingleTask(env, "已完成任务");
    await poll(ctx.scheduler, clientId, 1);
    await ctx.scheduler.acceptResult(clientId, {
      taskId: doneTaskId,
      attempt: 1,
      status: "succeeded",
      message: "完成",
      truncated: false,
      stopReason: "end_turn",
      usage: null,
      error: null,
    });
    expect(await ctx.scheduler.pauseTasks([doneTaskId])).toEqual({ requested: 0 });
    expect(await ctx.scheduler.inspect(doneTaskId)).toMatchObject({
      state: "done",
      outcome: "succeeded",
      paused: false,
    });

    const dispatchedTaskId = await enqueueSingleTask(env, "取消中任务");
    await poll(ctx.scheduler, clientId, 1);
    expect(await ctx.scheduler.pauseTasks([dispatchedTaskId])).toEqual({ requested: 1 });
    expect(await ctx.scheduler.cancelTasks([dispatchedTaskId])).toEqual({ requested: 1 });
    const dispatchedRow = await readTaskRow(dispatchedTaskId);
    expect(dispatchedRow.cancel_requested_at).not.toBeNull();
    expect(dispatchedRow.pause_requested_at).toBeNull();
    expect((await ctx.scheduler.inspect(dispatchedTaskId)).paused).toBe(false);
    await ctx.scheduler.acceptResult(clientId, {
      taskId: dispatchedTaskId,
      attempt: 1,
      status: "cancelled",
      message: "",
      truncated: false,
      stopReason: null,
      usage: null,
      error: { class: "cancelled", code: "cancelled_by_scheduler", message: "已取消" },
    });
    await expect(
      ctx.scheduler.resumeTask(clientId, dispatchedTaskId, "sess-cancel"),
    ).rejects.toMatchObject({ code: "invalid_state", details: { reason: "task_not_resumable" } });

    const pausedTaskId = await enqueueSingleTask(env, "暂停后终止任务");
    expect(await ctx.scheduler.pauseTasks([pausedTaskId])).toEqual({ requested: 1 });
    expect((await ctx.scheduler.inspect(pausedTaskId)).paused).toBe(true);
    expect(await ctx.scheduler.cancelTasks([pausedTaskId])).toEqual({ requested: 0 });
    expect((await ctx.scheduler.inspect(pausedTaskId)).paused).toBe(false);
    await expect(
      ctx.scheduler.resumeTask(clientId, pausedTaskId, "sess-cancel-2"),
    ).rejects.toMatchObject({ code: "invalid_state", details: { reason: "task_not_resumable" } });
  });

  test("pauseTasks 传入 tx 加入调用方事务：回滚不留标记，提交生效且不自行唤醒", async () => {
    const clientId = "node-pause-tx";
    const env = await prepareResumeClient(clientId);
    const taskId = await enqueueSingleTask(env, "事务暂停");
    await poll(ctx.scheduler, clientId, 1);

    await expect(
      ctx.db.transaction(async (tx) => {
        expect(await ctx.scheduler.pauseTasks([taskId], { tx })).toEqual({ requested: 1 });
        const inside = await tx.one<{
          pause_requested_at: string | null;
          cancel_requested_at: string | null;
        }>("select pause_requested_at, cancel_requested_at from task where id = $1", [taskId]);
        expect(inside?.pause_requested_at).not.toBeNull();
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    const rolledBack = await readTaskRow(taskId);
    expect(rolledBack.pause_requested_at).toBeNull();
    expect(rolledBack.cancel_requested_at).toBeNull();
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
      state: "dispatched",
      paused: false,
    });

    let settled = false;
    const running = [
      { taskId, instanceId: env.instanceId, startedAt: "2026-11-11T00:00:00.000Z" },
    ];
    const pending = ctx.scheduler
      .poll(clientId, report(0, running), { holdMs: 2000 })
      .then((decision) => {
        settled = true;
        return decision;
      });
    await Bun.sleep(80);
    expect(settled).toBe(false);
    await ctx.db.transaction(async (tx) => {
      expect(await ctx.scheduler.pauseTasks([taskId], { tx })).toEqual({ requested: 1 });
    });
    await Bun.sleep(80);
    expect(settled).toBe(false);
    ctx.scheduler.notifyClient(clientId);
    const decision = await pending;
    expect(settled).toBe(true);
    expect(decision.tasks).toEqual([]);
    expect(decision.cancelInstances).toEqual([env.instanceId]);
    expect(await ctx.scheduler.inspect(taskId)).toMatchObject({
      state: "dispatched",
      paused: true,
    });
  });

  test("对账：暂停中的 dispatched 任务超时自行结算 cancelled(manual_pause) 可重开；普通取消保持 error=null", async () => {
    const clientId = "node-pause-reconcile";
    const env = await prepareResumeClient(clientId);
    const { clock, advance } = mutableClock();
    const scheduler = schedulerWith(clock);

    const pausedTaskId = await enqueueSingleTask(env, "暂停对账任务", { scheduler });
    expect((await poll(scheduler, clientId, 1)).tasks.map((task) => task.taskId)).toEqual([
      pausedTaskId,
    ]);
    expect(await scheduler.pauseTasks([pausedTaskId])).toEqual({ requested: 1 });
    advance(60000);
    await poll(scheduler, clientId, 0);
    expect(await scheduler.inspect(pausedTaskId)).toMatchObject({
      state: "dispatched",
      paused: true,
    });
    advance(1);
    const settledPoll = await poll(scheduler, clientId, 0);
    expect(settledPoll.cancelInstances).toEqual([]);
    expect(await scheduler.inspect(pausedTaskId)).toMatchObject({
      state: "done",
      outcome: "cancelled",
      paused: true,
      error: { class: "cancelled", code: "manual_pause", message: "人工暂停，任务已停止" },
    });
    expect((await readTaskRow(pausedTaskId)).pause_requested_at).not.toBeNull();
    expect(await scheduler.resumeTask(clientId, pausedTaskId, "sess-reconcile")).toMatchObject({
      state: "queued",
      attempt: 2,
      paused: false,
    });
    await scheduler.cancelTasks([pausedTaskId]);

    const cancelledTaskId = await enqueueSingleTask(env, "普通取消对账任务", { scheduler });
    expect((await poll(scheduler, clientId, 1)).tasks.map((task) => task.taskId)).toEqual([
      cancelledTaskId,
    ]);
    expect(await scheduler.cancelTasks([cancelledTaskId])).toEqual({ requested: 1 });
    advance(60001);
    await poll(scheduler, clientId, 0);
    const cancelledSnapshot = await scheduler.inspect(cancelledTaskId);
    expect(cancelledSnapshot).toMatchObject({
      state: "done",
      outcome: "cancelled",
      paused: false,
    });
    expect(cancelledSnapshot.error).toBeUndefined();
    await expect(
      scheduler.resumeTask(clientId, cancelledTaskId, "sess-reconcile-2"),
    ).rejects.toMatchObject({ code: "invalid_state", details: { reason: "task_not_resumable" } });
  });

  test("对账：未回报重派耗尽仍为 failed(scheduler/dispatch_attempts_exhausted)，不可重开", async () => {
    const clientId = "node-exhausted-reconcile";
    const env = await prepareResumeClient(clientId);
    const { clock, advance } = mutableClock();
    const scheduler = schedulerWith(clock, { maxAttempts: 1 });

    const taskId = await enqueueSingleTask(env, "耗尽任务", { scheduler });
    expect((await poll(scheduler, clientId, 1)).tasks[0]).toMatchObject({ taskId, attempt: 1 });
    advance(1000 + 60000 + 1);
    await poll(scheduler, clientId, 0);
    expect(await scheduler.inspect(taskId)).toMatchObject({
      state: "done",
      outcome: "failed",
      paused: false,
      error: {
        class: "scheduler",
        code: "dispatch_attempts_exhausted",
        message: "任务在未回报状态下的重派次数已用尽",
      },
    });
    await expect(
      scheduler.resumeTask(clientId, taskId, "sess-exhausted", { resumePrompt: "重试" }),
    ).rejects.toMatchObject({ code: "invalid_state", details: { reason: "task_not_resumable" } });
  });
});
