import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, createTestContext, type TestContext } from "../../helpers/app.ts";
import {
  createRunFixture,
  driveRun,
  getRun,
  listRuns,
  startRun,
} from "../../helpers/run.ts";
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

type Summary = {
  runId: string;
  intentPreview?: string;
  intentMarkdown?: string;
};

function itemOf(items: Summary[], runId: string): Summary {
  const item = items.find((candidate) => candidate.runId === runId);
  if (item === undefined) throw new Error(`列表缺少运行：${runId}`);
  return item;
}

function hasLoneSurrogate(value: string): boolean {
  return Array.from(value).some((part) => {
    const code = part.codePointAt(0) ?? 0;
    return code >= 0xd800 && code <= 0xdfff;
  });
}

async function case037(): Promise<void> {
  const fixture = await createRunFixture(ctx, graphLinear);
  const intentMarkdown = "# 启动诉求\n\n实现登录接口，保留原有校验。\n";
  const started = await startRun(ctx, fixture, {
    workspacePath: "/work/intent-preview-basic",
    intentMarkdown,
  });
  expect(started.status).toBe(201);
  const runId = started.body.runId as string;

  const list = await listRuns(ctx, "?limit=10&offset=0");
  const item = itemOf(list.body.items, runId);
  expect(item.intentPreview).toBe("启动诉求 实现登录接口，保留原有校验。");
  expect(Object.hasOwn(item, "intentMarkdown")).toBe(false);

  const detail = await getRun(ctx, runId);
  expect(detail.body.intentMarkdown).toBe(intentMarkdown);
  expect(detail.body.intentPreview).toBe(item.intentPreview);
}

async function case038(): Promise<void> {
  const fixture = await createRunFixture(ctx, graphLinear);
  const markdown = [
    "# 修复登录",
    "",
    "- 阅读 **[需求文档](https://example.com/spec)**",
    "> 修改 `LoginForm.tsx` 并运行测试",
    "",
    "```ts",
    "const retry = true;",
    "```",
  ].join("\n");
  const markdownRun = await startRun(ctx, fixture, {
    workspacePath: "/work/intent-preview-markdown",
    intentMarkdown: markdown,
  });
  expect(markdownRun.status).toBe(201);
  const longRun = await startRun(ctx, fixture, {
    workspacePath: "/work/intent-preview-long",
    intentMarkdown: "长".repeat(300),
  });
  expect(longRun.status).toBe(201);

  const items = (await listRuns(ctx, "?limit=10&offset=0")).body.items as Summary[];
  const preview = itemOf(items, markdownRun.body.runId as string).intentPreview ?? "";
  expect(preview).toBe(
    "修复登录 阅读 需求文档 修改 LoginForm.tsx 并运行测试 const retry = true;",
  );
  expect(preview).not.toContain("\n");
  expect(preview).not.toContain("#");
  expect(preview).not.toContain("**");
  expect(preview).not.toContain("`");
  expect(preview).not.toContain("](");

  const longPreview = itemOf(items, longRun.body.runId as string).intentPreview ?? "";
  expect(longPreview).toBe(`${"长".repeat(159)}…`);
  expect(Array.from(longPreview).length).toBeLessThanOrEqual(160);
  expect(longPreview.endsWith("…")).toBe(true);
}

async function startPreviewRuns(): Promise<{
  fixtureB: Awaited<ReturnType<typeof createRunFixture>>;
  runAId: string;
  runBId: string;
  runCId: string;
}> {
  const fixtureA = await createRunFixture(ctx, graphLinear);
  const fixtureB = await createRunFixture(ctx, graphLinear);
  const fixtureC = await createRunFixture(ctx, graphLinear);
  const startedA = await startRun(ctx, fixtureA, {
    workspacePath: "/work/intent-preview-a",
    intentMarkdown: "任务 A Alpha",
  });
  const startedB = await startRun(ctx, fixtureB, {
    workspacePath: "/work/intent-preview-b",
    intentMarkdown: "任务 B Beta",
  });
  const startedC = await startRun(ctx, fixtureC, {
    workspacePath: "/work/intent-preview-c",
    intentMarkdown: "任务 C Gamma",
  });
  expect([startedA.status, startedB.status, startedC.status]).toEqual([201, 201, 201]);
  const runAId = startedA.body.runId as string;
  await driveRun(ctx, fixtureA, runAId);
  const hidden = await call(ctx.app, "PATCH", "/api/v1/runs", {
    body: { runIds: [runAId], hidden: true },
  });
  expect(hidden.status).toBe(200);
  return {
    fixtureB,
    runAId,
    runBId: startedB.body.runId as string,
    runCId: startedC.body.runId as string,
  };
}

async function assertFilteredPreviews(input: {
  fixtureB: Awaited<ReturnType<typeof createRunFixture>>;
  runAId: string;
  runBId: string;
  runCId: string;
  allIds: string[];
  allItems: Summary[];
}): Promise<void> {
  const visible = await listRuns(ctx, "?limit=10&offset=0");
  expect(visible.body.total).toBe(2);
  expect((visible.body.items as Summary[]).map((item) => item.runId)).toEqual(
    input.allIds.filter((runId) => runId !== input.runAId),
  );

  const workflowB = await listRuns(
    ctx,
    `?workflowId=${input.fixtureB.workflowId}&hidden=all&limit=10&offset=0`,
  );
  expect(workflowB.body.total).toBe(1);
  expect(workflowB.body.items[0]).toMatchObject({
    runId: input.runBId,
    intentPreview: "任务 B Beta",
  });

  const running = await listRuns(ctx, "?state=running&limit=10&offset=0");
  expect(running.body.total).toBe(2);
  expect((running.body.items as Summary[]).map((item) => item.runId)).toEqual(
    input.allIds.filter((runId) => runId !== input.runAId),
  );

  const hiddenOnly = await listRuns(ctx, "?hidden=true&limit=10&offset=0");
  expect(hiddenOnly.body.total).toBe(1);
  expect(hiddenOnly.body.items[0]).toMatchObject({
    runId: input.runAId,
    intentPreview: "任务 A Alpha",
  });

  const done = await listRuns(ctx, "?state=done&hidden=all&limit=10&offset=0");
  expect(done.body.total).toBe(1);
  expect(done.body.items[0]).toMatchObject({
    runId: input.runAId,
    intentPreview: "任务 A Alpha",
  });
}

async function assertPaginationPreservesOrder(
  allItems: Summary[],
  allIds: string[],
): Promise<void> {
  const pages: Summary[] = [];
  for (let offset = 0; offset < 3; offset += 1) {
    const page = await listRuns(ctx, `?hidden=all&limit=1&offset=${offset}`);
    expect(page.body.total).toBe(3);
    pages.push(...(page.body.items as Summary[]));
  }
  expect(pages.map((item) => item.runId)).toEqual(allIds);
  expect(pages.map((item) => item.intentPreview)).toEqual(
    allItems.map((item) => item.intentPreview),
  );
}

async function case039(): Promise<void> {
  const { fixtureB, runAId, runBId, runCId } = await startPreviewRuns();
  const all = await listRuns(ctx, "?hidden=all&limit=10&offset=0");
  expect(all.body.total).toBe(3);
  const allItems = all.body.items as Summary[];
  const allIds = allItems.map((item) => item.runId);
  expect(itemOf(allItems, runAId).intentPreview).toBe("任务 A Alpha");
  expect(itemOf(allItems, runBId).intentPreview).toBe("任务 B Beta");
  expect(itemOf(allItems, runCId).intentPreview).toBe("任务 C Gamma");
  await assertFilteredPreviews({
    fixtureB,
    runAId,
    runBId,
    runCId,
    allIds,
    allItems,
  });
  await assertPaginationPreservesOrder(allItems, allIds);
}

async function case040(): Promise<void> {
  const fixture = await createRunFixture(ctx, graphLinear);
  const whitespaceRun = await startRun(ctx, fixture, {
    workspacePath: "/work/intent-preview-empty",
    intentMarkdown: "占位",
  });
  const emojiIntent = "😀".repeat(200);
  const emojiRun = await startRun(ctx, fixture, {
    workspacePath: "/work/intent-preview-emoji",
    intentMarkdown: emojiIntent,
  });
  const combiningIntent = "e\u0301".repeat(100);
  const combiningRun = await startRun(ctx, fixture, {
    workspacePath: "/work/intent-preview-combining",
    intentMarkdown: combiningIntent,
  });
  expect([whitespaceRun.status, emojiRun.status, combiningRun.status]).toEqual([
    201, 201, 201,
  ]);
  const whitespaceRunId = whitespaceRun.body.runId as string;
  await ctx.db.query("update workflow_run set intent_markdown = $1 where id = $2", [
    "   ",
    whitespaceRunId,
  ]);

  const items = (await listRuns(ctx, "?limit=10&offset=0")).body.items as Summary[];
  for (const item of items) {
    expect(Object.hasOwn(item, "intentMarkdown")).toBe(false);
  }
  expect(itemOf(items, whitespaceRunId).intentPreview).toBe("");

  const emojiPreview =
    itemOf(items, emojiRun.body.runId as string).intentPreview ?? "";
  expect(emojiPreview.endsWith("…")).toBe(true);
  expect(Array.from(emojiPreview).length).toBeLessThanOrEqual(160);
  expect(hasLoneSurrogate(emojiPreview)).toBe(false);
  expect(emojiPreview).not.toBe(emojiIntent);

  const combiningPreview =
    itemOf(items, combiningRun.body.runId as string).intentPreview ?? "";
  expect(combiningPreview.endsWith("…")).toBe(true);
  expect(combiningPreview).not.toBe(combiningIntent);
  const body = combiningPreview.slice(0, -1);
  expect(body.length % 2).toBe(0);
  for (let index = 0; index < body.length; index += 2) {
    expect(body.slice(index, index + 2)).toBe("e\u0301");
  }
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

describe("SCN-0311 运行列表提交内容预览", () => {
  test("TC-RUN-037 列表返回截断预览且不带完整原文，详情仍返回完整 intentMarkdown 且预览同源", case037);
  test("TC-RUN-038 含标题/列表/链接/代码块的诉求生成单行纯文本，300 字诉求截到 160 字符", case038);
  test("TC-RUN-039 多条运行与分页/按 workflowId、state、hidden 过滤时每条预览独立，total 与 items 顺序不受影响", case039);
  test("TC-RUN-040 空白诉求预览为空，列表不带完整原文，超长代理对与组合字符不切坏", case040);
});
