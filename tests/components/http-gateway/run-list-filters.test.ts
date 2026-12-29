import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  createRunFixture,
  driveRun,
  getRun,
  listRuns,
  startRun,
} from "../../helpers/run.ts";
import { closeTestDb, getTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import {
  call,
  createTestContext,
  withRevision,
  type TestContext,
} from "../../helpers/app.ts";
import { mutableClock } from "../../helpers/fakes.ts";
import type { DbHandle } from "../../../src/core/platform/index.ts";
import type { TimerRecurrence } from "../../../src/components/trigger/index.ts";
import type { WorkflowGraph } from "../../../src/components/workflow/index.ts";

const BASE = "2026-02-01T00:00:00.000Z";
const T1 = "2026-02-01T00:00:00.000Z";
const T2 = "2026-02-01T01:00:00.000Z";
const T3 = "2026-02-01T02:00:00.000Z";

let ctx: TestContext;
const clock = mutableClock(BASE);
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

function query(params: Record<string, string | string[]>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) search.append(key, item);
  }
  const text = search.toString();
  return text === "" ? "" : `?${text}`;
}

async function startWithActor(
  fixture: Awaited<ReturnType<typeof createRunFixture>>,
  workspacePath: string,
  options: { actor?: string; intentMarkdown?: string } = {},
): Promise<string> {
  const headers: Record<string, string> = {};
  if (options.actor !== undefined) headers["x-actor"] = options.actor;
  const started = await call(
    ctx.app,
    "POST",
    `/api/v1/workflows/${fixture.workflowId}/runs`,
    {
      headers,
      body: {
        harnessId: fixture.harnessId,
        workspacePath,
        intentMarkdown: options.intentMarkdown ?? "完成这次运行",
      },
    },
  );
  expect(started.status).toBe(201);
  return started.body.runId as string;
}

function waitForRuns(response: { status: number; body: any }): any[] {
  expect(response.status).toBe(200);
  return response.body.items as any[];
}

function itemOf(items: any[], runId: string): any {
  const item = items.find((candidate) => candidate.runId === runId);
  if (item === undefined) throw new Error(`列表缺少运行：${runId}`);
  return item;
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

async function bindTask(
  triggerId: string,
  predefinedTaskId: string,
): Promise<{ id: string; revision: number }> {
  const response = await call(ctx.app, "POST", `/api/v1/triggers/${triggerId}/tasks`, {
    body: { predefinedTaskId },
  });
  expect(response.status).toBe(201);
  return response.body as { id: string; revision: number };
}

async function fireDue(): Promise<void> {
  await ctx.triggerService.tick();
  await ctx.predefinedTaskService.tick();
}

async function executionsOf(triggerTaskId: string): Promise<any> {
  const response = await call(
    ctx.app,
    "GET",
    `/api/v1/trigger-tasks/${triggerTaskId}/executions`,
  );
  expect(response.status).toBe(200);
  return response.body;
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
  clock.set(BASE);
  statements.length = 0;
});

afterAll(async () => {
  await closeTestDb();
});

describe("API-44 运行列表提示词检索 q", () => {
  test("TC-RUN-066 大小写不敏感、子串、原文 Markdown 字面匹配；trim 空视为未提供，重复传取最后值", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    clock.set(T1);
    const loginRun = await startWithActor(fixture, "/work/q-login", {
      intentMarkdown: "Fix Login Page 登录页",
    });
    clock.set(T2);
    const markdownRun = await startWithActor(fixture, "/work/q-markdown", {
      intentMarkdown: "# 标题 **粗体** `code`",
    });
    clock.set(T3);
    const plainRun = await startWithActor(fixture, "/work/q-plain", {
      intentMarkdown: "无关内容",
    });

    const byExact = waitForRuns(await listRuns(ctx, query({ q: "Login" })));
    expect(byExact.map((item) => item.runId)).toEqual([loginRun]);
    for (const variant of ["login", "LOGIN", "ogin", "登录页"]) {
      const matched = waitForRuns(await listRuns(ctx, query({ q: variant })));
      expect(matched.map((item) => item.runId), variant).toEqual([loginRun]);
    }

    // 按 intent_markdown 原文匹配，不按清洗后的 intentPreview。
    for (const rawMarkdown of ["**粗体**", "#", "`code`"]) {
      const matched = waitForRuns(await listRuns(ctx, query({ q: rawMarkdown })));
      expect(matched.map((item) => item.runId), rawMarkdown).toEqual([markdownRun]);
    }
    // intentPreview 去掉了 Markdown 标记；清理后才出现的词组不应命中原文。
    const cleanedOnly = waitForRuns(await listRuns(ctx, query({ q: "标题 粗体" })));
    expect(cleanedOnly).toEqual([]);

    // trim 后空串视为未提供，不筛选。
    const all = waitForRuns(await listRuns(ctx, query({ q: "   " })));
    expect(all.map((item) => item.runId).sort()).toEqual([loginRun, markdownRun, plainRun].sort());
    const empty = waitForRuns(await listRuns(ctx, query({ q: "" })));
    expect(empty.map((item) => item.runId).sort()).toEqual([loginRun, markdownRun, plainRun].sort());
    const spaced = waitForRuns(await listRuns(ctx, query({ q: "  login  " })));
    expect(spaced.map((item) => item.runId)).toEqual([loginRun]);

    // 重复参数取最后值。
    const lastMiss = waitForRuns(await listRuns(ctx, query({ q: ["login", "完全不存在"] })));
    expect(lastMiss).toEqual([]);
    const lastHit = waitForRuns(await listRuns(ctx, query({ q: ["完全不存在", "login"] })));
    expect(lastHit.map((item) => item.runId)).toEqual([loginRun]);

    const none = await listRuns(ctx, query({ q: "不存在的关键词xyz" }));
    expect(none.status).toBe(200);
    expect(none.body).toEqual({ items: [], total: 0, limit: 50, offset: 0 });
  });

  test("TC-RUN-067 %/_/\\ 按字面匹配，不作为 LIKE 通配符", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    clock.set(T1);
    const percentRun = await startWithActor(fixture, "/work/q-percent", {
      intentMarkdown: "完成 100% 校验",
    });
    clock.set(T2);
    const wildcardRun = await startWithActor(fixture, "/work/q-underscore", {
      intentMarkdown: "字段 a_b 校验",
    });
    clock.set(T3);
    const plainRun = await startWithActor(fixture, "/work/q-plain-special", {
      intentMarkdown: "字段 aXb 与反斜杠 \\ 路径",
    });

    const percent = waitForRuns(await listRuns(ctx, query({ q: "%" })));
    expect(percent.map((item) => item.runId)).toEqual([percentRun]);
    const hundred = waitForRuns(await listRuns(ctx, query({ q: "100%" })));
    expect(hundred.map((item) => item.runId)).toEqual([percentRun]);

    const underscore = waitForRuns(await listRuns(ctx, query({ q: "_" })));
    expect(underscore.map((item) => item.runId)).toEqual([wildcardRun]);
    const literalUnderscore = waitForRuns(await listRuns(ctx, query({ q: "a_b" })));
    expect(literalUnderscore.map((item) => item.runId)).toEqual([wildcardRun]);

    const backslash = waitForRuns(await listRuns(ctx, query({ q: "\\" })));
    expect(backslash.map((item) => item.runId)).toEqual([plainRun]);
    const combined = waitForRuns(await listRuns(ctx, query({ q: "\\ 路径" })));
    expect(combined.map((item) => item.runId)).toEqual([plainRun]);
  });

  test("TC-RUN-068 q 按 Unicode 码点计长，200 通过、201 返回 400 field=q", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const runId = await startWithActor(fixture, "/work/q-length");

    const ascii200 = await listRuns(ctx, query({ q: "a".repeat(200) }));
    expect(ascii200.status).toBe(200);
    expect(ascii200.body.total).toBe(0);
    const emoji200 = await listRuns(ctx, query({ q: "😀".repeat(200) }));
    expect(emoji200.status).toBe(200);
    expect(emoji200.body.total).toBe(0);
    const trimmed200 = await listRuns(ctx, query({ q: ` ${"b".repeat(200)} ` }));
    expect(trimmed200.status).toBe(200);

    for (const tooLong of ["a".repeat(201), "😀".repeat(201), ` ${"b".repeat(201)} `]) {
      const rejected = await listRuns(ctx, query({ q: tooLong }));
      expect(rejected.status).toBe(400);
      expect(rejected.body.error.code).toBe("validation_error");
      expect(rejected.body.error.details.field).toBe("q");
      expect(rejected.body.error.message).toContain("200");
    }
    expect((await listRuns(ctx)).body.total).toBe(1);
    expect(typeof runId).toBe("string");
  });

  test("TC-RUN-069 q 与其它过滤 AND 组合，分页/total 与排序不变", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    clock.set(T1);
    const alphaA = await startWithActor(fixture, "/work/q-combo-a", {
      intentMarkdown: "Alpha 计划",
    });
    await driveRun(ctx, fixture, alphaA);
    const hidden = await call(ctx.app, "PATCH", "/api/v1/runs", {
      body: { runIds: [alphaA], hidden: true },
    });
    expect(hidden.status).toBe(200);

    clock.set(T2);
    const alphaB = await startWithActor(fixture, "/work/q-combo-b", {
      intentMarkdown: "Alpha 报告",
    });
    clock.set(T3);
    const betaC = await startWithActor(fixture, "/work/q-combo-c", {
      intentMarkdown: "Beta 计划",
    });

    const visibleAlpha = waitForRuns(await listRuns(ctx, query({ q: "Alpha" })));
    expect(visibleAlpha.map((item) => item.runId)).toEqual([alphaB]);

    const allAlpha = waitForRuns(await listRuns(ctx, query({ q: "Alpha", hidden: "all" })));
    expect(allAlpha.map((item) => item.runId)).toEqual([alphaB, alphaA]);
    expect(allAlpha.map((item) => item.intentPreview)).toEqual(["Alpha 报告", "Alpha 计划"]);

    const doneAlpha = waitForRuns(
      await listRuns(ctx, query({ q: "Alpha", state: "done", hidden: "all" })),
    );
    expect(doneAlpha.map((item) => item.runId)).toEqual([alphaA]);

    const otherFixture = await createRunFixture(ctx, graphLinear);
    const otherWorkflow = waitForRuns(
      await listRuns(ctx, query({ q: "Alpha", workflowId: otherFixture.workflowId, hidden: "all" })),
    );
    expect(otherWorkflow).toEqual([]);

    const timeAndQ = waitForRuns(
      await listRuns(ctx, query({ q: "Alpha", createdFrom: T2, createdTo: T3, hidden: "all" })),
    );
    expect(timeAndQ.map((item) => item.runId)).toEqual([alphaB]);

    const mismatch = waitForRuns(
      await listRuns(ctx, query({ q: "Beta", createdFrom: T2, createdTo: T2 })),
    );
    expect(mismatch).toEqual([]);

    // 分页与 total：三条可见运行都含「分页」，按 created_at desc 排序。
    await resetBusinessData();
    const pagingFixture = await createRunFixture(ctx, graphLinear);
    const pagingIds: string[] = [];
    for (const [index, at] of [T1, T2, T3].entries()) {
      clock.set(at);
      pagingIds.push(
        await startWithActor(pagingFixture, `/work/q-page-${index}`, {
          intentMarkdown: `分页任务 ${index}`,
        }),
      );
    }
    const pageOne = await listRuns(ctx, query({ q: "分页", limit: "2", offset: "0" }));
    expect(pageOne.status).toBe(200);
    expect(pageOne.body).toMatchObject({ total: 3, limit: 2, offset: 0 });
    expect(pageOne.body.items.map((item: any) => item.runId)).toEqual([
      pagingIds[2],
      pagingIds[1],
    ]);
    const pageTwo = await listRuns(ctx, query({ q: "分页", limit: "2", offset: "2" }));
    expect(pageTwo.body).toMatchObject({ total: 3, limit: 2, offset: 2 });
    expect(pageTwo.body.items.map((item: any) => item.runId)).toEqual([pagingIds[0]]);

    expect(typeof alphaA).toBe("string");
    expect(typeof alphaB).toBe("string");
    expect(typeof betaC).toBe("string");
  });

  test("TC-RUN-070 q 可与 sort=queue 组合，且不改变 queue 约束", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    clock.set(T1);
    const first = await startWithActor(fixture, "/work/q-queue", {
      intentMarkdown: "队列搜索 第一次",
    });
    clock.set(T2);
    const second = await startWithActor(fixture, "/work/q-queue", {
      intentMarkdown: "队列搜索 第二次",
    });
    const baseParams: Record<string, string | string[]> = {
      clientId: fixture.clientId,
      workspacePath: "/work/q-queue",
      state: ["running", "queued"],
      sort: "queue",
    };
    const both = await listRuns(ctx, query({ ...baseParams, q: "队列搜索" }));
    expect(both.status).toBe(200);
    expect(both.body.total).toBe(2);
    expect(both.body.items.map((item: any) => item.runId)).toEqual([first, second]);

    const onlySecond = await listRuns(ctx, query({ ...baseParams, q: "第二次" }));
    expect(onlySecond.status).toBe(200);
    expect(onlySecond.body.total).toBe(1);
    expect(onlySecond.body.items[0].runId).toBe(second);

    const missingWorkspace = await listRuns(
      ctx,
      query({ clientId: fixture.clientId, state: "running", sort: "queue", q: "队列搜索" }),
    );
    expect(missingWorkspace.status).toBe(400);
    expect(missingWorkspace.body.error.details.field).toBe("sort");
  });
});

describe("API-44 运行列表创建时间段 createdFrom/createdTo", () => {
  test("TC-RUN-071 按 created_at 闭区间过滤：端点命中、单边可用、时区偏移按 UTC 等价", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    clock.set(T1);
    const runT1 = await startWithActor(fixture, "/work/time-a");
    clock.set(T2);
    const runT2 = await startWithActor(fixture, "/work/time-b");
    clock.set(T3);
    const runT3 = await startWithActor(fixture, "/work/time-c");

    const exact = waitForRuns(await listRuns(ctx, query({ createdFrom: T2, createdTo: T2 })));
    expect(exact.map((item) => item.runId)).toEqual([runT2]);

    const fromT2 = waitForRuns(await listRuns(ctx, query({ createdFrom: T2 })));
    expect(fromT2.map((item) => item.runId)).toEqual([runT3, runT2]);
    expect(fromT2.map((item) => item.createdAt)).toEqual([T3, T2]);

    const toT2 = waitForRuns(await listRuns(ctx, query({ createdTo: T2 })));
    expect(toT2.map((item) => item.runId)).toEqual([runT2, runT1]);

    const all = waitForRuns(await listRuns(ctx, query({ createdFrom: T1, createdTo: T3 })));
    expect(all.map((item) => item.runId)).toEqual([runT3, runT2, runT1]);

    const timedPage = await listRuns(
      ctx,
      query({ createdFrom: T1, createdTo: T3, limit: "1", offset: "1" }),
    );
    expect(timedPage.status).toBe(200);
    expect(timedPage.body).toMatchObject({ total: 3, limit: 1, offset: 1 });
    expect(timedPage.body.items.map((item: any) => item.runId)).toEqual([runT2]);

    const beforeAll = await listRuns(ctx, query({ createdTo: "2026-01-31T23:59:59.999Z" }));
    expect(beforeAll.status).toBe(200);
    expect(beforeAll.body).toEqual({ items: [], total: 0, limit: 50, offset: 0 });

    // 时区偏移等价：+08:00 的 09:00 等于 01:00Z；+14:00 的 14:00 等于 00:00Z。
    const plus8 = waitForRuns(
      await listRuns(
        ctx,
        query({ createdFrom: "2026-02-01T09:00:00+08:00", createdTo: "2026-02-01T09:00:00+08:00" }),
      ),
    );
    expect(plus8.map((item) => item.runId)).toEqual([runT2]);

    const plus14 = waitForRuns(
      await listRuns(
        ctx,
        query({ createdFrom: "2026-02-01T14:00:00+14:00", createdTo: "2026-02-01T14:00:00+14:00" }),
      ),
    );
    expect(plus14.map((item) => item.runId)).toEqual([runT1]);

    const minus5 = waitForRuns(
      await listRuns(
        ctx,
        query({ createdFrom: "2026-01-31T21:00:00-05:00", createdTo: "2026-01-31T21:00:00-05:00" }),
      ),
    );
    expect(minus5.map((item) => item.runId)).toEqual([runT3]);

    // 重复参数取最后值。
    const lastInvalid = await listRuns(
      ctx,
      query({ createdFrom: [T2, "bad-date"] }),
    );
    expect(lastInvalid.status).toBe(400);
    expect(lastInvalid.body.error.details.field).toBe("createdFrom");
    const lastValid = waitForRuns(
      await listRuns(ctx, query({ createdFrom: ["bad-date", T2] })),
    );
    expect(lastValid.map((item) => item.runId)).toEqual([runT3, runT2]);
  });

  test("TC-RUN-072 按 created_at 而非 finished_at/updated_at 过滤；与 q/state/hidden/workflowId AND 组合", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    clock.set(T1);
    const doneRun = await startWithActor(fixture, "/work/time-done", {
      intentMarkdown: "区间 已完成",
    });
    clock.set(T2);
    await driveRun(ctx, fixture, doneRun);
    const detail = await getRun(ctx, doneRun);
    expect(detail.body.state).toBe("done");
    expect(detail.body.createdAt).toBe(T1);
    expect(detail.body.finishedAt).toBe(T2);

    const createdOnly = waitForRuns(
      await listRuns(ctx, query({ createdFrom: T1, createdTo: T1 })),
    );
    expect(createdOnly.map((item) => item.runId)).toEqual([doneRun]);
    const finishedOnly = await listRuns(
      ctx,
      query({ createdFrom: T2, createdTo: T2 }),
    );
    expect(finishedOnly.status).toBe(200);
    expect(finishedOnly.body.total).toBe(0);

    clock.set(T3);
    const activeRun = await startWithActor(fixture, "/work/time-active", {
      intentMarkdown: "区间 进行中",
    });
    const combined = waitForRuns(
      await listRuns(
        ctx,
        query({
          createdFrom: T1,
          createdTo: T3,
          q: "区间",
          state: ["done", "running", "queued"],
          hidden: "all",
          workflowId: fixture.workflowId,
        }),
      ),
    );
    expect(combined.map((item) => item.runId)).toEqual([activeRun, doneRun]);

    const hiddenDone = waitForRuns(
      await listRuns(ctx, query({ createdFrom: T1, createdTo: T1, q: "区间", state: "done" })),
    );
    expect(hiddenDone.map((item) => item.runId)).toEqual([doneRun]);

    const hiddenOut = await call(ctx.app, "PATCH", "/api/v1/runs", {
      body: { runIds: [doneRun], hidden: true },
    });
    expect(hiddenOut.status).toBe(200);
    const visibleOnly = waitForRuns(
      await listRuns(ctx, query({ createdFrom: T1, createdTo: T3, q: "区间", hidden: "false" })),
    );
    expect(visibleOnly.map((item) => item.runId)).toEqual([activeRun]);
  });

  test("TC-RUN-073 非法格式/日期/时刻/时区/空串返回 400 field 对应参数；反向区间 400 field=createdTo", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    await startWithActor(fixture, "/work/time-invalid");

    const invalidValues = [
      "",
      "2026-02-01",
      "2026-02-01T00:00:00",
      "2026-02-01 00:00:00Z",
      "2026-02-30T00:00:00Z",
      "2026-02-01T25:00:00Z",
      "2026-02-01T00:60:00Z",
      "2026-02-01T00:00:60Z",
      "2026-02-01T00:00:00+15:00",
      "2026-02-01T00:00:00+08:60",
      "2026-02-01T00:00:00.1234567890Z",
      "not-a-date",
    ];
    for (const field of ["createdFrom", "createdTo"] as const) {
      for (const value of invalidValues) {
        const rejected = await listRuns(ctx, query({ [field]: value }));
        expect(rejected.status, `${field}=${value}`).toBe(400);
        expect(rejected.body.error.code, `${field}=${value}`).toBe("validation_error");
        expect(rejected.body.error.details.field, `${field}=${value}`).toBe(field);
      }
    }

    const reversed = await listRuns(ctx, query({ createdFrom: T3, createdTo: T2 }));
    expect(reversed.status).toBe(400);
    expect(reversed.body.error.code).toBe("validation_error");
    expect(reversed.body.error.details.field).toBe("createdTo");
    expect(reversed.body.error.message).toContain("createdTo");
    expect(reversed.body.error.message).toContain("不能早于");

    // 纳秒级反向同样拒绝（毫秒截断会误判为相等）。
    const reversedNanos = await listRuns(
      ctx,
      query({
        createdFrom: "2026-02-01T01:00:00.000000002Z",
        createdTo: "2026-02-01T01:00:00.000000001Z",
      }),
    );
    expect(reversedNanos.status).toBe(400);
    expect(reversedNanos.body.error.details.field).toBe("createdTo");

    // 闰年有效日期通过；与反向无关的边界（from=to）允许。
    const leap = await listRuns(ctx, query({ createdFrom: "2024-02-29T00:00:00Z" }));
    expect(leap.status).toBe(200);
    const equal = await listRuns(ctx, query({ createdFrom: T2, createdTo: T2 }));
    expect(equal.status).toBe(200);
  });
});

describe("API-44 运行列表发起方字段", () => {
  test("TC-RUN-074 人工发起：X-Actor 与默认 actor 均判 manual，actor 原样返回，详情一致", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const withActor = await startWithActor(fixture, "/work/init-manual-actor", {
      actor: "alice",
    });
    const withDefault = await startWithActor(fixture, "/work/init-manual-default");

    const items = waitForRuns(await listRuns(ctx));
    const aliceItem = itemOf(items, withActor);
    expect(aliceItem).toMatchObject({
      initiatorType: "manual",
      initiatorActor: "alice",
      triggerId: null,
      triggerName: null,
      predefinedTaskId: null,
      predefinedTaskName: null,
    });
    const defaultItem = itemOf(items, withDefault);
    expect(defaultItem).toMatchObject({
      initiatorType: "manual",
      initiatorActor: "tester",
      triggerId: null,
      triggerName: null,
      predefinedTaskId: null,
      predefinedTaskName: null,
    });

    const detail = await getRun(ctx, withActor);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      initiatorType: "manual",
      initiatorActor: "alice",
      triggerId: null,
      triggerName: null,
      predefinedTaskId: null,
      predefinedTaskName: null,
    });
  });

  test("TC-RUN-075 历史空 created_by 判 unknown；created_by='trigger' 无关联仍判 trigger 且名称为 null", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const unknownRun = await startWithActor(fixture, "/work/init-unknown");
    const orphanTriggerRun = await startWithActor(fixture, "/work/init-orphan-trigger");
    await ctx.db.query("update workflow_run set created_by = null where id = $1", [unknownRun]);
    await ctx.db.query("update workflow_run set created_by = 'trigger' where id = $1", [
      orphanTriggerRun,
    ]);

    const items = waitForRuns(await listRuns(ctx));
    expect(itemOf(items, unknownRun)).toMatchObject({
      initiatorType: "unknown",
      initiatorActor: null,
      triggerId: null,
      triggerName: null,
      predefinedTaskId: null,
      predefinedTaskName: null,
    });
    expect(itemOf(items, orphanTriggerRun)).toMatchObject({
      initiatorType: "trigger",
      initiatorActor: "trigger",
      triggerId: null,
      triggerName: null,
      predefinedTaskId: null,
      predefinedTaskName: null,
    });

    const detail = await getRun(ctx, unknownRun);
    expect(detail.body).toMatchObject({ initiatorType: "unknown", initiatorActor: null });
  });

  test("TC-RUN-076 定时触发运行返回触发器/预定义任务 ID 与当前名称；重命名跟随；关联删除后名称回退 null", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const trigger = await createTrigger("触发来源甲", { kind: "daily", time: "09:00" });
    const task = await createPredefinedTask({
      name: "预定义任务甲",
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/init-trigger",
      intentTemplate: "触发任务 {{date}}",
    });
    const binding = await bindTask(trigger.id, task.id);
    clock.set("2026-02-01T01:00:00.000Z");
    await fireDue();
    const executions = await executionsOf(binding.id);
    expect(executions.total).toBe(1);
    const runId = executions.items[0].runId as string;

    const expected = {
      initiatorType: "trigger",
      initiatorActor: "trigger",
      triggerId: trigger.id,
      triggerName: "触发来源甲",
      predefinedTaskId: task.id,
      predefinedTaskName: "预定义任务甲",
    };
    const listed = waitForRuns(await listRuns(ctx, query({ workflowId: fixture.workflowId })));
    expect(itemOf(listed, runId)).toMatchObject(expected);
    const detail = await getRun(ctx, runId);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject(expected);

    // 重命名后返回当前名称，ID 不变。
    const renamedTrigger = await call(ctx.app, "PATCH", `/api/v1/triggers/${trigger.id}`, {
      headers: withRevision(trigger.revision),
      body: {
        name: "触发来源乙",
        config: {
          timezone: "Asia/Shanghai",
          recurrence: { kind: "daily", time: "09:00" },
        },
      },
    });
    expect(renamedTrigger.status).toBe(200);
    const renamedTask = await call(ctx.app, "PATCH", `/api/v1/predefined-tasks/${task.id}`, {
      headers: withRevision(task.revision),
      body: { name: "预定义任务乙" },
    });
    expect(renamedTask.status).toBe(200);
    const renamedItems = waitForRuns(await listRuns(ctx, query({ workflowId: fixture.workflowId })));
    expect(itemOf(renamedItems, runId)).toMatchObject({
      ...expected,
      triggerName: "触发来源乙",
      predefinedTaskName: "预定义任务乙",
    });

    // 删除绑定级联清理 trigger_execution：类型仍为 trigger（created_by='trigger'），名称/ID 回退 null。
    const deleted = await call(ctx.app, "DELETE", `/api/v1/trigger-tasks/${binding.id}`, {
      headers: withRevision(binding.revision),
    });
    expect(deleted.status).toBe(204);
    const afterDelete = waitForRuns(await listRuns(ctx, query({ workflowId: fixture.workflowId })));
    expect(itemOf(afterDelete, runId)).toMatchObject({
      initiatorType: "trigger",
      initiatorActor: "trigger",
      triggerId: null,
      triggerName: null,
      predefinedTaskId: null,
      predefinedTaskName: null,
    });
    const detailAfterDelete = await getRun(ctx, runId);
    expect(detailAfterDelete.body).toMatchObject({
      initiatorType: "trigger",
      initiatorActor: "trigger",
      triggerId: null,
      triggerName: null,
      predefinedTaskId: null,
      predefinedTaskName: null,
    });
  });

  test("TC-RUN-077 触发器手动立即执行不写执行记录、按 manual 展示；多执行关联行不放大列表且取最近一条", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const trigger = await createTrigger("手动触发", { kind: "daily", time: "09:00" });
    const task = await createPredefinedTask({
      name: "手动任务",
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/init-manual-trigger",
      intentTemplate: "手动触发任务",
    });
    const binding = await bindTask(trigger.id, task.id);
    const executed = await call(ctx.app, "POST", `/api/v1/trigger-tasks/${binding.id}/execute`, {
      headers: { "x-actor": "bob" },
      body: { macroTime: "2026-02-01T09:00:00+08:00" },
    });
    expect(executed.status).toBe(201);
    const manualRunId = executed.body.runId as string;
    expect((await executionsOf(binding.id)).total).toBe(0);
    const manualItems = waitForRuns(await listRuns(ctx, query({ workflowId: fixture.workflowId })));
    expect(itemOf(manualItems, manualRunId)).toMatchObject({
      initiatorType: "manual",
      initiatorActor: "bob",
      triggerId: null,
      triggerName: null,
      predefinedTaskId: null,
      predefinedTaskName: null,
    });

    // 定时触发一条 run，再注入同 run 的第二条执行关联（更晚 started_at），列表不重复、取最近一条。
    const autoTrigger = await createTrigger("自动触发", { kind: "daily", time: "09:00" });
    const autoTask = await createPredefinedTask({
      name: "自动任务",
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/init-trigger-multi",
      intentTemplate: "自动触发任务",
    });
    const autoBinding = await bindTask(autoTrigger.id, autoTask.id);
    clock.set("2026-02-01T01:00:00.000Z");
    await fireDue();
    const autoExecutions = await executionsOf(autoBinding.id);
    expect(autoExecutions.total).toBe(1);
    const autoRunId = autoExecutions.items[0].runId as string;

    const secondTrigger = await createTrigger("第二触发", { kind: "daily", time: "09:00" });
    const secondTask = await createPredefinedTask({
      name: "第二任务",
      workflowId: fixture.workflowId,
      harnessId: fixture.harnessId,
      workspacePath: "/work/init-trigger-multi-second",
      intentTemplate: "第二触发任务",
    });
    const secondBinding = await bindTask(secondTrigger.id, secondTask.id);
    const stored = await ctx.predefinedTaskService.getPredefinedTask(secondTask.id);
    const later = new Date("2026-02-01T01:05:00.000Z");
    await ctx.db.query(
      `insert into trigger_execution
         (id, trigger_task_id, trigger_id, predefined_task_id, trigger_occurrence_id,
          scheduled_for, workflow_id, harness_id, workspace_path, intent_markdown,
          state, attempts, run_id, created_at, updated_at, started_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'started', 0, $11, $12, $12, $12)`,
      [
        crypto.randomUUID(),
        secondBinding.id,
        secondTrigger.id,
        secondTask.id,
        crypto.randomUUID(),
        later,
        stored.workflowId,
        stored.harnessId,
        stored.workspacePath,
        "第二触发任务",
        autoRunId,
        later,
      ],
    );

    const items = waitForRuns(await listRuns(ctx, query({ workflowId: fixture.workflowId })));
    expect(items.filter((item) => item.runId === autoRunId)).toHaveLength(1);
    expect(itemOf(items, autoRunId)).toMatchObject({
      initiatorType: "trigger",
      initiatorActor: "trigger",
      triggerId: secondTrigger.id,
      triggerName: "第二触发",
      predefinedTaskId: secondTask.id,
      predefinedTaskName: "第二任务",
    });
    const detail = await getRun(ctx, autoRunId);
    expect(detail.body).toMatchObject({
      triggerId: secondTrigger.id,
      triggerName: "第二触发",
      predefinedTaskId: secondTask.id,
      predefinedTaskName: "第二任务",
    });
  });

  test("TC-RUN-078 列表发起方与耗时按页批量映射，查询次数与页大小无关（无 N+1）", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const runIds: string[] = [];
    for (let index = 0; index < 4; index += 1) {
      clock.set(`2026-02-01T0${index}:00:00.000Z`);
      runIds.push(
        await startWithActor(fixture, `/work/init-count-${index}`, {
          intentMarkdown: `计数搜索-${index}`,
        }),
      );
    }

    statements.length = 0;
    const all = await listRuns(ctx, query({ q: "计数搜索", limit: "10", hidden: "all" }));
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(4);
    expect(all.body.items).toHaveLength(4);
    const allCount = statements.length;
    const initiatorQueries = statements.filter((text) => text.includes("trigger_execution"));
    expect(initiatorQueries).toHaveLength(1);
    // 耗时派生按当前页 runIds 固定批量查询 run_node / task / task_attempt 各 1 条（无 N+1）。
    expect(statements.filter((text) => text.includes("from run_node"))).toHaveLength(1);
    expect(
      statements.filter((text) => text.includes("from task") && !text.includes("from task_attempt")),
    ).toHaveLength(1);
    expect(statements.filter((text) => text.includes("from task_attempt"))).toHaveLength(1);

    statements.length = 0;
    const one = await listRuns(ctx, query({ q: "计数搜索-2", limit: "10", hidden: "all" }));
    expect(one.status).toBe(200);
    expect(one.body.total).toBe(1);
    expect(one.body.items[0].runId).toBe(runIds[2]!);
    expect(statements.length).toBe(allCount);

    // 详情路径同样返回发起方字段，且不因多运行而增加查询。
    statements.length = 0;
    const detail = await getRun(ctx, runIds[2]!);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ initiatorType: "manual", initiatorActor: "tester" });
    const detailCount = statements.length;
    statements.length = 0;
    const otherDetail = await getRun(ctx, runIds[0]!);
    expect(otherDetail.status).toBe(200);
    expect(statements.length).toBe(detailCount);
  });
});
