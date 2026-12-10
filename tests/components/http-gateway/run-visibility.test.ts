import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, createTestContext, type TestContext } from "../../helpers/app.ts";
import {
  createRunFixture,
  driveRun,
  getRun,
  listRuns,
  startRun,
  type RunFixture,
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

async function startRunAt(
  fixture: RunFixture,
  workspacePath: string,
): Promise<string> {
  const started = await startRun(ctx, fixture, { workspacePath });
  expect(started.status).toBe(201);
  return started.body.runId as string;
}

async function startDoneRun(fixture: RunFixture, workspacePath: string): Promise<string> {
  const runId = await startRunAt(fixture, workspacePath);
  await driveRun(ctx, fixture, runId);
  const detail = await getRun(ctx, runId);
  expect(detail.body.state).toBe("done");
  return runId;
}

function patchVisibility(runIds: string[], hidden: boolean) {
  return call(ctx.app, "PATCH", "/api/v1/runs", { body: { runIds, hidden } });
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

describe("SCN-0308 运行列表可见性与分页", () => {
  test("TC-RUN-029 默认列表排除隐藏运行；hidden=true/all 可分别查看；详情仍可访问", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const first = await startDoneRun(fixture, "/work/visibility-a");
    const second = await startDoneRun(fixture, "/work/visibility-b");
    const running = await startRunAt(fixture, "/work/visibility-c");

    const initial = await listRuns(ctx);
    expect(initial.status).toBe(200);
    expect(initial.body.total).toBe(3);
    expect(initial.body.items.map((item: any) => item.runId).sort()).toEqual(
      [first, second, running].sort(),
    );
    for (const item of initial.body.items) expect(item.hidden).toBe(false);

    const hidden = await patchVisibility([first], true);
    expect(hidden.status).toBe(200);
    expect(hidden.body).toEqual({ hidden: true, updated: 1 });

    const defaultList = await listRuns(ctx);
    expect(defaultList.body.total).toBe(2);
    expect(defaultList.body.items.map((item: any) => item.runId)).not.toContain(first);

    const onlyHidden = await listRuns(ctx, "?hidden=true");
    expect(onlyHidden.body.total).toBe(1);
    expect(onlyHidden.body.items[0]).toMatchObject({ runId: first, hidden: true });

    const all = await listRuns(ctx, "?hidden=all");
    expect(all.body.total).toBe(3);
    expect(all.body.items.find((item: any) => item.runId === first)?.hidden).toBe(true);

    const detail = await getRun(ctx, first);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ runId: first, hidden: true, state: "done" });
  });

  test("TC-RUN-030 批量隐藏/取消隐藏幂等，updated 只统计实际变化行", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const first = await startDoneRun(fixture, "/work/visibility-batch-a");
    const second = await startDoneRun(fixture, "/work/visibility-batch-b");

    const hidden = await patchVisibility([first, second], true);
    expect(hidden.status).toBe(200);
    expect(hidden.body).toEqual({ hidden: true, updated: 2 });
    expect((await listRuns(ctx)).body.total).toBe(0);

    const again = await patchVisibility([first, second], true);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ hidden: true, updated: 0 });

    const restored = await patchVisibility([first, second], false);
    expect(restored.status).toBe(200);
    expect(restored.body).toEqual({ hidden: false, updated: 2 });
    const visible = await listRuns(ctx);
    expect(visible.body.total).toBe(2);
    for (const item of visible.body.items) expect(item.hidden).toBe(false);
  });

  test("TC-RUN-031 state 可重复取并集，分页 total/offset 与隐藏过滤叠加生效", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const first = await startDoneRun(fixture, "/work/visibility-page-a");
    const second = await startDoneRun(fixture, "/work/visibility-page-b");
    const third = await startDoneRun(fixture, "/work/visibility-page-c");
    const running = await startRunAt(fixture, "/work/visibility-page-d");

    const active = await listRuns(ctx, "?state=created&state=running");
    expect(active.status).toBe(200);
    expect(active.body.total).toBe(1);
    expect(active.body.items[0].runId).toBe(running);

    const donePageOne = await listRuns(ctx, "?state=done&limit=2&offset=0");
    expect(donePageOne.body).toMatchObject({ total: 3, limit: 2, offset: 0 });
    expect(donePageOne.body.items.map((item: any) => item.runId)).toEqual([third, second]);

    const donePageTwo = await listRuns(ctx, "?state=done&limit=2&offset=2");
    expect(donePageTwo.body.items.map((item: any) => item.runId)).toEqual([first]);

    const beyond = await listRuns(ctx, "?state=done&limit=2&offset=99");
    expect(beyond.body).toMatchObject({ items: [], total: 3, limit: 2, offset: 99 });

    const plusActive = await listRuns(ctx, "?state=done&state=running&limit=10");
    expect(plusActive.body.total).toBe(4);

    expect((await patchVisibility([second], true)).status).toBe(200);
    const visibleDone = await listRuns(ctx, "?state=done");
    expect(visibleDone.body.total).toBe(2);
    const allDone = await listRuns(ctx, "?state=done&hidden=all");
    expect(allDone.body.total).toBe(3);
  });

  test("TC-RUN-032 隐藏未结束运行 409 且整批不写；非法参数、未知 run 被拒绝", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const done = await startDoneRun(fixture, "/work/visibility-negative-done");
    const running = await startRunAt(fixture, "/work/visibility-negative-running");

    const rejected = await patchVisibility([done, running], true);
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe("invalid_state");
    expect(rejected.body.error.details.reason).toBe("run_not_done");
    const unchanged = await listRuns(ctx, "?hidden=all");
    expect(unchanged.body.items.find((item: any) => item.runId === done)?.hidden).toBe(false);

    const unknown = "0191f2f0-0000-7000-8000-0000000000ff";
    const missing = await patchVisibility([done, unknown], true);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe("not_found");
    expect(missing.body.error.details.id).toBe(unknown);
    expect((await listRuns(ctx, "?hidden=all")).body.items.find((item: any) => item.runId === done)?.hidden)
      .toBe(false);

    expect((await listRuns(ctx, "?hidden=maybe")).status).toBe(400);
    expect((await listRuns(ctx, "?state=bogus")).status).toBe(400);

    const empty = await patchVisibility([], true);
    expect(empty.status).toBe(400);
    expect(empty.body.error.details.field).toBe("runIds");

    const duplicated = await patchVisibility([done, done], true);
    expect(duplicated.status).toBe(400);
    expect(duplicated.body.error.details.field).toBe("runIds");

    const badHidden = await call(ctx.app, "PATCH", "/api/v1/runs", {
      body: { runIds: [done], hidden: "yes" },
    });
    expect(badHidden.status).toBe(400);
    expect(badHidden.body.error.details.field).toBe("hidden");

    const unknownField = await call(ctx.app, "PATCH", "/api/v1/runs", {
      body: { runIds: [done], hidden: true, extra: 1 },
    });
    expect(unknownField.status).toBe(400);
  });
});
