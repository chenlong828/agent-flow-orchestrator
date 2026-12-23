import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, createTestContext, type TestContext } from "../../helpers/app.ts";
import { completeNextTask, createRunFixture, getRun, listRuns, startRun } from "../../helpers/run.ts";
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

beforeAll(async () => {
  ctx = await createTestContext();
});

beforeEach(async () => {
  await resetBusinessData();
});

afterAll(async () => {
  await closeTestDb();
});

describe("SCN-0312 同工作区运行的 queued 可见性", () => {
  test("TC-RUN-046 第二个运行返回 queued，可按 queued 过滤且取消不影响运行中的运行", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const first = await startRun(ctx, fixture, { workspacePath: "/work/queue-state" });
    expect(first.status).toBe(201);
    expect((await getRun(ctx, first.body.runId)).body.state).toBe("running");

    const second = await startRun(ctx, fixture, {
      workspacePath: "/work/queue-state",
      intentMarkdown: "第二次诉求",
    });
    expect(second.status).toBe(201);
    const secondDetail = await getRun(ctx, second.body.runId);
    expect(secondDetail.body.state).toBe("queued");
    expect(secondDetail.body.nodes[0].state).toBe("queued");

    const queued = await listRuns(ctx, "?state=queued");
    expect(queued.status).toBe(200);
    expect(queued.body.total).toBe(1);
    expect(queued.body.items.map((item: { runId: string }) => item.runId)).toEqual([
      second.body.runId,
    ]);

    const cancelled = await call(ctx.app, "POST", `/api/v1/runs/${second.body.runId}/cancel`, {
      body: {},
    });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.state).toBe("done");
    expect(cancelled.body.outcome).toBe("cancelled");
    expect((await getRun(ctx, first.body.runId)).body.state).toBe("running");
  });
});

describe("SCN-0316 运行列表工作区过滤与队列顺序", () => {
  test("TC-RUN-050 按 clientId 与 workspacePath 精确过滤；尾斜杠等价且单条件可用", async () => {
    const fixtureA = await createRunFixture(ctx, graphLinear);
    const fixtureB = await createRunFixture(ctx, graphLinear);
    const workspace = "/work/queue-filter";
    const starts: { fixture: typeof fixtureA; queued: string }[] = [];

    for (const fixture of [fixtureA, fixtureB]) {
      const first = await startRun(ctx, fixture, { workspacePath: workspace });
      expect(first.status).toBe(201);
      const second = await startRun(ctx, fixture, {
        workspacePath: workspace,
        intentMarkdown: "第二个运行",
      });
      expect(second.status).toBe(201);
      expect((await getRun(ctx, second.body.runId)).body.state).toBe("queued");
      starts.push({ fixture, queued: second.body.runId as string });
    }

    const target = starts[0]!;
    const byClientAndPath = await listRuns(
      ctx,
      `?state=queued&clientId=${target.fixture.clientId}&workspacePath=${encodeURIComponent(workspace)}`,
    );
    expect(byClientAndPath.status).toBe(200);
    expect(byClientAndPath.body.total).toBe(1);
    expect(byClientAndPath.body.items.map((item: { runId: string }) => item.runId)).toEqual([
      target.queued,
    ]);

    const withTrailingSlash = await listRuns(
      ctx,
      `?state=queued&clientId=${target.fixture.clientId}&workspacePath=${encodeURIComponent(workspace + "/")}`,
    );
    expect(withTrailingSlash.status).toBe(200);
    expect(withTrailingSlash.body.total).toBe(1);
    expect(withTrailingSlash.body.items[0].runId).toBe(target.queued);

    const clientOnly = await listRuns(ctx, `?state=queued&clientId=${target.fixture.clientId}`);
    expect(clientOnly.status).toBe(200);
    expect(clientOnly.body.total).toBe(1);
    expect(clientOnly.body.items[0].clientId).toBe(target.fixture.clientId);

    const pathOnly = await listRuns(
      ctx,
      `?state=queued&workspacePath=${encodeURIComponent(workspace)}`,
    );
    expect(pathOnly.status).toBe(200);
    expect(pathOnly.body.total).toBe(2);
    expect(
      pathOnly.body.items
        .map((item: { runId: string }) => item.runId)
        .sort(),
    ).toEqual(starts.map((item) => item.queued).sort());
  });

  test("TC-RUN-051 sort=queue 返回 running 在前，queued 按答复/延续/就绪 FIFO", async () => {
    const fixture = await createRunFixture(ctx, graphConfirm);
    const workspace = "/work/queue-order";
    const linear = await call(ctx.app, "POST", "/api/v1/workflows", {
      body: {
        name: `排队顺序-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        type: "研发",
        description: "队列顺序测试",
        graph: graphLinear(fixture.expertId),
      },
    });
    expect(linear.status).toBe(201);
    const linearFixture = { ...fixture, workflowId: linear.body.id as string };

    const answered = await startRun(ctx, fixture, { workspacePath: workspace });
    expect(answered.status).toBe(201);
    await completeNextTask(ctx, fixture.token, "n1 完成");
    expect((await getRun(ctx, answered.body.runId)).body.state).toBe("waiting_confirm");

    const continuing = await startRun(ctx, linearFixture, { workspacePath: workspace });
    expect(continuing.status).toBe(201);
    expect((await getRun(ctx, continuing.body.runId)).body.state).toBe("running");

    const fifoFirst = await startRun(ctx, linearFixture, { workspacePath: workspace });
    const fifoSecond = await startRun(ctx, linearFixture, { workspacePath: workspace });
    expect(fifoFirst.status).toBe(201);
    expect(fifoSecond.status).toBe(201);

    const decided = await call(
      ctx.app,
      "POST",
      `/api/v1/runs/${answered.body.runId}/nodes/n2/decision`,
      { body: { decision: "pass", comment: "同意" } },
    );
    expect(decided.status).toBe(200);
    expect((await getRun(ctx, answered.body.runId)).body.state).toBe("queued");

    const task = await completeNextTask(ctx, fixture.token, "n1 完成");
    expect(task.nodeId).toBe("n1");
    expect((await getRun(ctx, answered.body.runId)).body.state).toBe("running");
    expect((await getRun(ctx, continuing.body.runId)).body.state).toBe("queued");
    expect((await getRun(ctx, fifoFirst.body.runId)).body.state).toBe("queued");
    expect((await getRun(ctx, fifoSecond.body.runId)).body.state).toBe("queued");

    const ordered = await listRuns(
      ctx,
      `?state=running&state=queued&clientId=${fixture.clientId}&workspacePath=${encodeURIComponent(workspace)}&sort=queue&limit=200`,
    );
    expect(ordered.status).toBe(200);
    expect(ordered.body.total).toBe(4);
    expect(ordered.body.items.map((item: { runId: string }) => item.runId)).toEqual([
      answered.body.runId,
      continuing.body.runId,
      fifoFirst.body.runId,
      fifoSecond.body.runId,
    ]);
    expect(ordered.body.items[0].state).toBe("running");
    expect(ordered.body.items.slice(1).map((item: { state: string }) => item.state)).toEqual([
      "queued",
      "queued",
      "queued",
    ]);
  });

  test("TC-RUN-052 从排序列表取消 queued/running 只影响目标，剩余顺序保持并自动推进", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const workspace = "/work/queue-cancel";
    const first = await startRun(ctx, fixture, { workspacePath: workspace });
    const second = await startRun(ctx, fixture, { workspacePath: workspace });
    const third = await startRun(ctx, fixture, { workspacePath: workspace });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(third.status).toBe(201);

    const all = await listRuns(
      ctx,
      `?state=running&state=queued&clientId=${fixture.clientId}&workspacePath=${encodeURIComponent(workspace)}&sort=queue&limit=200`,
    );
    expect(all.status).toBe(200);
    expect(all.body.items.map((item: { runId: string }) => item.runId)).toEqual([
      first.body.runId,
      second.body.runId,
      third.body.runId,
    ]);

    const cancelQueued = await call(ctx.app, "POST", `/api/v1/runs/${second.body.runId}/cancel`, {
      body: {},
    });
    expect(cancelQueued.status).toBe(200);
    expect(cancelQueued.body.state).toBe("done");
    expect(cancelQueued.body.outcome).toBe("cancelled");
    const afterQueued = await listRuns(
      ctx,
      `?state=running&state=queued&clientId=${fixture.clientId}&workspacePath=${encodeURIComponent(workspace)}&sort=queue&limit=200`,
    );
    expect(afterQueued.body.items.map((item: { runId: string }) => item.runId)).toEqual([
      first.body.runId,
      third.body.runId,
    ]);

    const cancelRunning = await call(ctx.app, "POST", `/api/v1/runs/${first.body.runId}/cancel`, {
      body: {},
    });
    expect(cancelRunning.status).toBe(200);
    expect(cancelRunning.body.state).toBe("done");
    const afterRunning = await listRuns(
      ctx,
      `?state=running&state=queued&clientId=${fixture.clientId}&workspacePath=${encodeURIComponent(workspace)}&sort=queue&limit=200`,
    );
    expect(afterRunning.body.items.map((item: { runId: string; state: string }) => ({
      runId: item.runId,
      state: item.state,
    }))).toEqual([{ runId: third.body.runId, state: "running" }]);
  });

  test("TC-RUN-053 非法 clientId/workspacePath/sort 与 sort=queue 组合返回 400", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const cases: { name: string; query: string; field: string }[] = [
      { name: "空 clientId", query: "?clientId=", field: "clientId" },
      { name: "相对路径", query: "?workspacePath=relative/path", field: "workspacePath" },
      { name: "sort=queue 缺过滤", query: "?sort=queue&state=running", field: "sort" },
      {
        name: "sort=queue 非法状态",
        query: `?sort=queue&clientId=${fixture.clientId}&workspacePath=${encodeURIComponent("/work/queue-invalid")}&state=done`,
        field: "state",
      },
      { name: "非法 sort", query: "?sort=bad", field: "sort" },
    ];
    for (const item of cases) {
      const response = await listRuns(ctx, item.query);
      expect(response.status, item.name).toBe(400);
      expect(response.body.error.code, item.name).toBe("validation_error");
      expect(response.body.error.details.field, item.name).toBe(item.field);
    }
  });
});
