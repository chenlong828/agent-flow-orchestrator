import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, createTestContext, type TestContext } from "../../helpers/app.ts";
import { createRunFixture, getRun, listRuns, startRun } from "../../helpers/run.ts";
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
