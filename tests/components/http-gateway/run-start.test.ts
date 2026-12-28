import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { call, createTestContext, type TestContext } from "../../helpers/app.ts";
import {
  completeNextTask,
  createRunFixture,
  driveRun,
  getRun,
  listRuns,
  nextTask,
  overwriteRunGraph,
  overwriteWorkflowGraph,
  reportTask,
  startRun,
  uploadSessionLog,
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

function graphWithReset(expertId: string): WorkflowGraph {
  const graph = graphLinear(expertId);
  graph.nodes[0] = { ...graph.nodes[0]!, resetContextOnReentry: true };
  graph.nodes[1] = { ...graph.nodes[1]!, resetContextOnReentry: false };
  return graph;
}

function graphWithSplit(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "split", name: "拆分", stageId: "s1", expertId },
      { id: "n3", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
    ],
  };
}

function graphNoStart(expertId: string): WorkflowGraph {
  const graph = graphLinear(expertId);
  graph.nodes[0] = { ...graph.nodes[0]!, type: "agent", name: "伪开始" };
  return graph;
}

function graphMultiStart(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始一", stageId: "s1", expertId },
      { id: "n2", type: "start", name: "开始二", stageId: "s1", expertId },
      { id: "n3", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n3", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
    ],
  };
}

function graphMissingExpert(expertId: string): WorkflowGraph {
  const graph = graphLinear(expertId);
  graph.nodes[1] = { ...graph.nodes[1]!, expertId: "0191f2f0-0000-7000-8000-00000000dead" };
  return graph;
}

async function expectRejected(
  fixture: RunFixture,
  workspacePath: string,
  code: string,
): Promise<void> {
  const started = await startRun(ctx, fixture, { workspacePath, intentMarkdown: "非法图" });
  expect(started.status).toBe(400);
  expect(started.body.error.code).toBe(code);
  const runs = await listRuns(ctx, `?workflowId=${fixture.workflowId}`);
  expect(runs.body.total).toBe(0);
  expect(await ctx.instanceService.getByBinding(fixture.clientId, workspacePath)).toBeNull();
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

describe("SCN-0301 运行启动与节点推进", () => {
  test("TC-RUN-001 合法图启动：建 run、派发首节点并携带 task-space 与启动诉求", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const workspacePath = "/work/run-start";
    const started = await startRun(ctx, fixture, {
      workspacePath,
      intentMarkdown: "把需求实现成代码",
    });
    expect(started.status).toBe(201);
    const runId = started.body.runId as string;
    expect(started.headers.get("location")).toBe(`/api/v1/runs/${runId}`);

    const detail = await getRun(ctx, runId);
    expect(detail.status).toBe(200);
    expect(detail.body.state).toBe("running");
    expect(detail.body.currentNodeId).toBe("n1");
    expect(detail.body.workspacePath).toBe(workspacePath);
    expect(detail.body.taskSpacePath).toMatch(
      new RegExp(`^${workspacePath}/task-spaces/\\d{8}-\\d{6}$`),
    );
    expect(detail.body.nodes).toHaveLength(1);
    expect(detail.body.nodes[0]).toMatchObject({
      nodeId: "n1",
      nodeType: "start",
      visit: 1,
      state: "dispatched",
    });
    const firstTaskId = detail.body.nodes[0].taskId as string;
    expect(firstTaskId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    const task = await nextTask(ctx, fixture.token);
    if (task === null) throw new Error("启动后没有派发任务");
    expect(task.taskId).toBe(firstTaskId);
    expect(task.instanceId).toBe(detail.body.instanceId);
    expect(task.nodeId).toBe("n1");
    expect(task.attempt).toBe(1);
    expect(task.taskSpacePath).toBe(detail.body.taskSpacePath);
    expect(task.prompt).toContain("把需求实现成代码");
    expect(task.prompt).toContain(detail.body.taskSpacePath);
  });

  test("启动冻结快照保留节点 resetContextOnReentry，运行详情读回一致", async () => {
    const fixture = await createRunFixture(ctx, graphWithReset);
    const started = await startRun(ctx, fixture, {
      workspacePath: "/work/run-reset-snapshot",
      intentMarkdown: "快照保留节点字段",
    });
    expect(started.status).toBe(201);
    const detail = await getRun(ctx, started.body.runId as string);
    expect(detail.status).toBe(200);
    expect(
      detail.body.graph.nodes.map(
        (node: { resetContextOnReentry: boolean }) => node.resetContextOnReentry,
      ),
    ).toEqual([true, false, false]);
  });

  test("TC-RUN-002 首节点成功结算后自动派发 seq 后继，run 保持 running", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/run-advance" });
    const runId = started.body.runId as string;
    const task = (await nextTask(ctx, fixture.token))!;
    await completeNextTask(ctx, fixture.token, "首节点完成");

    const detail = await getRun(ctx, runId);
    expect(detail.body.state).toBe("running");
    const startNode = detail.body.nodes.find((node: any) => node.nodeId === "n1");
    const nextNode = detail.body.nodes.find((node: any) => node.nodeId === "n2");
    expect(startNode.state).toBe("succeeded");
    expect(startNode.message).toBe("首节点完成");
    expect(nextNode.state).toBe("dispatched");
    expect(nextNode.taskId).not.toBe(task.taskId);

    // 结果已接受后推进失败：P-02 仍返回 accepted，运行收敛为 done(failed, advance_failed)。
    const failingFixture = await createRunFixture(ctx, graphLinear);
    const failingRun = await startRun(ctx, failingFixture, {
      workspacePath: "/work/advance-failed",
    });
    const failingRunId = failingRun.body.runId as string;
    // 启动校验通过后把 run 快照改成「end 节点未绑定专家」，模拟运行期兜底才会暴露的图缺陷。
    const invalid = graphLinear(failingFixture.expertId);
    invalid.nodes[2] = { ...invalid.nodes[2]!, expertId: null };
    await overwriteRunGraph(ctx, failingRunId, invalid);

    await completeNextTask(ctx, failingFixture.token, "n1 完成");
    const failingTask = (await nextTask(ctx, failingFixture.token))!;
    expect(failingTask.nodeId).toBe("n2");
    await uploadSessionLog(ctx, failingFixture.token, failingTask.taskId, failingTask.attempt);

    const reported = await reportTask(
      ctx,
      failingFixture.token,
      failingTask,
      "succeeded",
      "n2 完成",
      { sessionId: "session-advance-failed" },
    );
    expect(reported.status).toBe(200);
    expect(reported.body).toEqual({ taskId: failingTask.taskId, accepted: true });

    const failedDetail = await getRun(ctx, failingRunId);
    expect(failedDetail.body.state).toBe("done");
    expect(failedDetail.body.outcome).toBe("failed");
    expect(failedDetail.body.error.code).toBe("advance_failed");
    expect(failedDetail.body.error.message).toContain("执行节点必须绑定专家");
    expect(failedDetail.body.nodes.find((node: any) => node.nodeId === "n2").state).toBe(
      "succeeded",
    );
  });

  test("TC-RUN-003 end 成功后 run=done(succeeded)，最终消息落库且不再派发任务", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/run-end" });
    const runId = started.body.runId as string;
    await driveRun(ctx, fixture, runId, {
      messageOf: (task) => (task.nodeId === "n3" ? "最终结果" : `step-${task.nodeId}`),
    });

    const detail = await getRun(ctx, runId);
    expect(detail.body.state).toBe("done");
    expect(detail.body.outcome).toBe("succeeded");
    expect(detail.body.currentNodeId).toBe("n3");
    expect(detail.body.finalMessage).toBe("最终结果");
    expect(detail.body.nodes.filter((node: any) => node.nodeId === "n3")).toHaveLength(1);

    const polled = await nextTask(ctx, fixture.token);
    expect(polled).toBeNull();
  });

  test("TC-RUN-004 图非法（无 start / 多 start / 专家缺失 / 含 split）一律 400 且不建 run、不登记实例", async () => {
    const splitFixture = await createRunFixture(ctx, graphWithSplit);
    await expectRejected(splitFixture, "/work/invalid-split", "unsupported_node_type");

    const noStartFixture = await createRunFixture(ctx, graphLinear);
    await overwriteWorkflowGraph(ctx, noStartFixture.workflowId, graphNoStart(noStartFixture.expertId));
    await expectRejected(noStartFixture, "/work/invalid-no-start", "validation_error");

    const multiStartFixture = await createRunFixture(ctx, graphLinear);
    await overwriteWorkflowGraph(
      ctx,
      multiStartFixture.workflowId,
      graphMultiStart(multiStartFixture.expertId),
    );
    await expectRejected(multiStartFixture, "/work/invalid-multi-start", "validation_error");

    const missingExpertFixture = await createRunFixture(ctx, graphLinear);
    await overwriteWorkflowGraph(
      ctx,
      missingExpertFixture.workflowId,
      graphMissingExpert(missingExpertFixture.expertId),
    );
    await expectRejected(missingExpertFixture, "/work/invalid-expert", "validation_error");
  });

  test("派发任务携带 runId：首节点与后继节点都必须带，且等于所属 run", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const started = await startRun(ctx, fixture, { workspacePath: "/work/run-runid" });
    expect(started.status).toBe(201);
    const runId = started.body.runId as string;

    const first = await nextTask(ctx, fixture.token);
    if (first === null) throw new Error("启动后没有派发任务");
    expect(first.runId).toBe(runId);

    await completeNextTask(ctx, fixture.token, "首节点完成");
    const second = await nextTask(ctx, fixture.token);
    if (second === null) throw new Error("后继节点没有派发任务");
    expect(second.nodeId).toBe("n2");
    expect(second.runId).toBe(runId);
  });

  test("启动请求字段校验：缺失 harnessId、空/超长 intent、非布尔 autoConfirm 均 400", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const workspacePath = "/work/request-validation";
    const base = {
      harnessId: fixture.harnessId,
      workspacePath,
      intentMarkdown: "正常诉求",
    };
    const cases: { name: string; body: Record<string, unknown> }[] = [
      { name: "缺 harnessId", body: { ...base, harnessId: undefined } },
      { name: "harnessId 非 UUID", body: { ...base, harnessId: "not-a-uuid" } },
      { name: "空 intent", body: { ...base, intentMarkdown: "   " } },
      { name: "超长 intent", body: { ...base, intentMarkdown: "x".repeat(262145) } },
      { name: "autoConfirm 非布尔", body: { ...base, autoConfirm: "true" } },
    ];
    for (const item of cases) {
      const response = await call(
        ctx.app,
        "POST",
        `/api/v1/workflows/${fixture.workflowId}/runs`,
        { body: item.body },
      );
      expect(response.status, item.name).toBe(400);
      expect(response.body.error.code, item.name).toBe("validation_error");
    }
    const runs = await listRuns(ctx, `?workflowId=${fixture.workflowId}`);
    expect(runs.body.total).toBe(0);
    expect(await ctx.instanceService.getByBinding(fixture.clientId, workspacePath)).toBeNull();
  });

  test("TC-RUN-048 同工作区第二个运行不再返回 run_conflict，进入 queued", async () => {
    const fixture = await createRunFixture(ctx, graphLinear);
    const first = await startRun(ctx, fixture, { workspacePath: "/work/start-queue" });
    expect(first.status).toBe(201);
    const second = await startRun(ctx, fixture, {
      workspacePath: "/work/start-queue",
      intentMarkdown: "第二次诉求",
    });
    expect(second.status).toBe(201);
    expect(second.body.error).toBeUndefined();
    const detail = await getRun(ctx, second.body.runId);
    expect(detail.body.state).toBe("queued");
    expect(detail.body.nodes[0].state).toBe("queued");
  });
});
