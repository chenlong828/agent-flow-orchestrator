import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { createTestContext, type TestContext } from "../../helpers/app.ts";
import { createFileStore, systemClock, uuidv7Ids } from "../../../src/core/platform/index.ts";
import { createRunService } from "../../../src/components/run/index.ts";
import { sanitizeInputName } from "../../../src/components/run/inputs.ts";
import type { SchedulerHandle } from "../../../src/components/scheduler/index.ts";
import type { EnqueueInput, TaskResult, TaskSnapshot } from "../../../src/components/scheduler/types.ts";
import type { WorkflowGraph } from "../../../src/components/workflow/index.ts";

let ctx: TestContext;
const directories: string[] = [];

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

function graphReview(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      { id: "n2", type: "agent", name: "实现", stageId: "s1", expertId },
      { id: "n3", type: "review", name: "审核", stageId: "s1", expertId },
      { id: "n4", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n3", to: "n2", kind: "rollback" },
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
      { id: "e3", from: "n2", to: "n1", kind: "rollback" },
    ],
  };
}

function graphLinearWithReset(expertId: string, resetOnN2: boolean): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      {
        id: "n2",
        type: "agent",
        name: "实现",
        stageId: "s1",
        expertId,
        resetContextOnReentry: resetOnN2,
      },
      { id: "n3", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
    ],
  };
}

function graphReviewReset(
  expertId: string,
  options: { target?: boolean; review?: boolean } = {},
): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      {
        id: "n2",
        type: "agent",
        name: "实现",
        stageId: "s1",
        expertId,
        resetContextOnReentry: options.target ?? false,
      },
      {
        id: "n3",
        type: "review",
        name: "审核",
        stageId: "s1",
        expertId,
        resetContextOnReentry: options.review ?? false,
      },
      { id: "n4", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n3", to: "n2", kind: "rollback" },
    ],
  };
}

function graphReviewRollbackStart(expertId: string, startReset: boolean): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      {
        id: "n1",
        type: "start",
        name: "开始",
        stageId: "s1",
        expertId,
        resetContextOnReentry: startReset,
      },
      { id: "n2", type: "agent", name: "实现", stageId: "s1", expertId },
      { id: "n3", type: "review", name: "审核", stageId: "s1", expertId },
      { id: "n4", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n3", to: "n1", kind: "rollback" },
    ],
  };
}

function graphConfirmReset(expertId: string): WorkflowGraph {
  return {
    stages: [{ id: "s1", name: "设计" }],
    nodes: [
      { id: "n1", type: "start", name: "开始", stageId: "s1", expertId },
      {
        id: "n2",
        type: "agent",
        name: "实现",
        stageId: "s1",
        expertId,
        resetContextOnReentry: true,
      },
      { id: "n3", type: "confirm", name: "确认", stageId: "s1", expertId: null },
      { id: "n4", type: "end", name: "结束", stageId: "s1", expertId },
    ],
    edges: [
      { id: "e1", from: "n1", to: "n2", kind: "seq" },
      { id: "e2", from: "n2", to: "n3", kind: "seq" },
      { id: "e3", from: "n3", to: "n4", kind: "seq" },
      { id: "e4", from: "n3", to: "n2", kind: "rollback" },
    ],
  };
}

type FakeSchedulerOptions = {
  clientId?: string;
  capabilities?: string[];
  lastPollAt?: string | null;
};

function fakeScheduler(options: FakeSchedulerOptions = {}): SchedulerHandle & {
  cancelled: string[];
  cancelledTasks: string[];
  enqueued: EnqueueInput[];
  resumed: { taskId: string; sessionId: string }[];
} {
  let counter = 0;
  type FakeTask = {
    state: "queued" | "dispatched" | "done";
    outcome?: TaskSnapshot["outcome"];
    error?: TaskSnapshot["error"];
  };
  const tasks = new Map<string, FakeTask>();
  const cancelled: string[] = [];
  const cancelledTasks: string[] = [];
  const enqueued: EnqueueInput[] = [];
  const resumed: { taskId: string; sessionId: string }[] = [];
  return {
    cancelled,
    cancelledTasks,
    enqueued,
    resumed,
    enqueue: async (input: EnqueueInput) => {
      enqueued.push(input);
      return {
        taskIds: input.tasks.map(() => {
          counter += 1;
          const id = `0191f2f0-9999-7000-8000-${String(counter).padStart(12, "0")}`;
          tasks.set(id, { state: "queued" });
          return id;
        }),
        skillSets: [],
        clientIds: ["run-client"],
      };
    },
    notifyClient: () => {},
    acceptResult: async (_clientId: string, result: TaskResult) => {
      const task = tasks.get(result.taskId);
      if (task !== undefined) {
        task.state = "done";
        task.outcome =
          result.status === "succeeded"
            ? "succeeded"
            : result.status === "cancelled"
              ? "cancelled"
              : "failed";
        task.error = result.error ?? undefined;
      }
      return { taskId: result.taskId, accepted: true };
    },
    resumeTask: async (_clientId: string, taskId: string, sessionId: string) => {
      resumed.push({ taskId, sessionId });
      tasks.set(taskId, { state: "queued" });
      return {
        taskId,
        instanceId: "",
        clientId: "",
        nodeId: "",
        attempt: 2,
        state: "queued" as const,
        skillSetDigest: "",
        createdAt: "",
        updatedAt: "",
      };
    },
    inspect: async (taskId: string) => {
      const task = tasks.get(taskId);
      return {
        taskId,
        instanceId: "",
        clientId: options.clientId ?? "run-client",
        nodeId: "",
        attempt: 1,
        state: (task?.state ?? "queued") as "queued" | "dispatched" | "done",
        ...(task?.outcome === undefined ? {} : { outcome: task.outcome }),
        ...(task?.error === undefined ? {} : { error: task.error }),
        skillSetDigest: "",
        createdAt: "",
        updatedAt: "",
      };
    },
    cancelInstances: async (ids: string[]) => {
      cancelled.push(...ids);
      return { requested: ids.length };
    },
    cancelTasks: async (taskIds: string[]) => {
      cancelledTasks.push(...taskIds);
      return { requested: taskIds.length };
    },
    poll: async () => ({ tasks: [], stop: false, cancelInstances: [], nextPollAfterMs: 0 }),
    requestStop: async () => {},
    presence: async (clientIds: string[]) =>
      clientIds.map((clientId) => ({
        clientId,
        lastPollAt: options.lastPollAt === undefined ? new Date().toISOString() : options.lastPollAt,
        free: null,
        running: 0,
        capabilities: options.capabilities ?? ["run-inputs"],
      })),
  } as unknown as SchedulerHandle & {
    cancelled: string[];
    cancelledTasks: string[];
    enqueued: EnqueueInput[];
    resumed: { taskId: string; sessionId: string }[];
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function makeHarness(
  graphOf: (expertId: string) => WorkflowGraph,
  workspacePath = "/work/run",
  schedulerOptions: FakeSchedulerOptions = {},
  expertSkillIds: string[] = [],
) {
  const expertName = `流程专家-${Math.random().toString(16).slice(2, 8)}`;
  const expert = await ctx.expertService.create({
    name: expertName,
    color: "#336699",
    role: "执行",
    ...(expertSkillIds.length === 0 ? {} : { skillIds: expertSkillIds }),
  });
  const harnessName = `节点-${Math.random().toString(16).slice(2, 8)}`;
  const harness = await ctx.harnessService.create({
    name: harnessName,
    kind: "container",
    address: "127.0.0.1:7800",
    accessMode: "agent",
    concurrencyMax: 2,
    queuePolicy: "fifo",
  });
  const clientId = `client-${Math.random().toString(16).slice(2, 8)}`;
  await ctx.harnessService.bindClient(harness.id, harness.revision, {
    clientId,
    token: `token-${clientId}`,
  });
  const workflowName = `流程-${Math.random().toString(16).slice(2, 8)}`;
  const workflow = await ctx.workflowService.create({
    name: workflowName,
    type: "研发",
    description: "",
    graph: graphOf(expert.id),
  });
  const directory = await mkdtemp(join(tmpdir(), "agentflow-run-"));
  directories.push(directory);
  const scheduler = fakeScheduler({ ...schedulerOptions, clientId });
  const runService = createRunService({
    db: ctx.db,
    clock: systemClock,
    ids: uuidv7Ids,
    fileStore: createFileStore(directory),
    workflowRead: ctx.workflowRead,
    expertRead: ctx.expertRead,
    harnessRead: ctx.harnessRead,
    instance: ctx.instanceService,
    scheduler,
    defaultTimeoutMs: 60000,
    maxNodeVisits: 5,
    maxInputFiles: 8,
    maxInputFileBytes: 8 * 1024 * 1024,
    maxInputBytes: 20 * 1024 * 1024,
  });
  return {
    runService,
    scheduler,
    clientId,
    expertId: expert.id,
    expertName,
    workflowId: workflow.id,
    workflowName,
    harnessId: harness.id,
    harnessName,
  };
}

async function attachLog(
  runService: ReturnType<typeof createRunService>,
  taskId: string,
  bytes?: Uint8Array,
  attempt = 1,
) {
  const data = bytes ?? Bun.gzipSync(new Uint8Array());
  await runService.attachSessionLog({
    clientId: "unused",
    taskId,
    attempt,
    bytes: data,
    sha256: sha256(data),
  });
  return data;
}

async function report(
  runService: ReturnType<typeof createRunService>,
  clientId: string,
  taskId: string,
  status: "succeeded" | "failed" | "cancelled" | "timeout",
  message: string,
  sessionId?: string,
  signals?: NonNullable<TaskResult["signals"]>,
) {
  return runService.handleTaskResult(clientId, {
    taskId,
    attempt: 1,
    status,
    ...(sessionId === undefined ? {} : { sessionId }),
    message,
    truncated: false,
    stopReason: null,
    usage: null,
    ...(signals === undefined ? {} : { signals }),
    error: status === "succeeded"
      ? null
      : status === "timeout"
        ? { class: "timeout", code: "timeout", message: "超时" }
        : { class: "runtime", code: "failed", message: "失败" },
  });
}

async function dispatchedTaskId(runService: ReturnType<typeof createRunService>, runId: string) {
  const detail = await runService.get(runId);
  const node = detail.nodes.find((item) => item.state === "dispatched" && item.taskId !== null);
  if (node === undefined || node.taskId === null) throw new Error("没有 dispatched 节点");
  return node.taskId;
}

async function driveSucceeded(
  h: Awaited<ReturnType<typeof makeHarness>>,
  runId: string,
  steps: number,
) {
  for (let index = 0; index < steps; index += 1) {
    const taskId = await dispatchedTaskId(h.runService, runId);
    await attachLog(h.runService, taskId);
    await report(h.runService, h.clientId, taskId, "succeeded", `step-${index}`);
  }
}

beforeEach(async () => {
  await resetBusinessData();
});

afterAll(async () => {
  await closeTestDb();
});

ctx = await createTestContext();

describe("CMP-run-orchestrator 启动与推进", () => {
  test("start 派发首节点；逐节点推进到 end 并结算 succeeded", async () => {
    const h = await makeHarness(graphLinear);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/linear",
      intentMarkdown: "写一个函数",
      actor: null,
    });
    expect(run.state).toBe("running");
    expect(run.taskSpacePath).toMatch(/^\/work\/linear\/task-spaces\/\d{8}-\d{6}$/);
    expect(h.scheduler.enqueued[0]!.tasks[0]!.taskSpacePath).toBe(run.taskSpacePath);
    expect(run.nodes).toHaveLength(1);
    expect(run.nodes[0]!.nodeId).toBe("n1");
    expect(run.nodes[0]!.state).toBe("dispatched");

    await driveSucceeded(h, run.runId, 1);
    let detail = await h.runService.get(run.runId);
    expect(detail.nodes.find((n) => n.nodeId === "n1")?.state).toBe("succeeded");
    expect(detail.nodes.find((n) => n.nodeId === "n2")?.state).toBe("dispatched");

    await driveSucceeded(h, run.runId, 1);
    detail = await h.runService.get(run.runId);
    expect(detail.nodes.find((n) => n.nodeId === "n3")?.state).toBe("dispatched");

    await driveSucceeded(h, run.runId, 1);
    detail = await h.runService.get(run.runId);
    expect(detail.state).toBe("done");
    expect(detail.outcome).toBe("succeeded");
    expect(detail.finalMessage).toBe("step-0");
    expect(detail.archiveState).toBe("pending");
  });

  test("详情返回启动诉求原文；列表摘要不含 intentMarkdown", async () => {
    const h = await makeHarness(graphLinear);
    const intentMarkdown = "# 启动诉求\n\n实现登录接口，保留原有校验。\n";
    const started = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/intent",
      intentMarkdown,
      actor: null,
    });
    expect(started.intentMarkdown).toBe(intentMarkdown);

    const detail = await h.runService.get(started.runId);
    expect(detail.intentMarkdown).toBe(intentMarkdown);

    const list = await h.runService.list({ page: { limit: 10, offset: 0 } });
    expect(list.items).toHaveLength(1);
    expect("intentMarkdown" in list.items[0]!).toBe(false);
    expect(list.items[0]!.intentPreview).toBe("启动诉求 实现登录接口，保留原有校验。");
  });

  test("缺日志报结果返回 session_log_missing，任务不结算", async () => {
    const h = await makeHarness(graphLinear);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/missing-log",
      intentMarkdown: "x",
      actor: null,
    });
    const taskId = await dispatchedTaskId(h.runService, run.runId);
    await expect(report(h.runService, h.clientId, taskId, "succeeded", "ok")).rejects.toMatchObject({
      code: "session_log_missing",
    });
    const detail = await h.runService.get(run.runId);
    expect(detail.nodes[0]!.state).toBe("dispatched");
  });

  test("结果里的 sessionId 落到 run_node；失败结果同样记录", async () => {
    const h = await makeHarness(graphLinear, "/work/session");
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/session",
      intentMarkdown: "x",
      actor: null,
    });
    const taskId = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, taskId);
    await report(h.runService, h.clientId, taskId, "failed", "执行失败", "session-failed");

    const rows = await ctx.db.query<{ state: string; session_id: string | null }>(
      "select state, session_id from run_node where run_id = $1 and node_id = $2 and visit = 1",
      [run.runId, "n1"],
    );
    expect(rows[0]?.state).toBe("failed");
    expect(rows[0]?.session_id).toBe("session-failed");
    expect((await h.runService.get(run.runId)).outcome).toBe("failed");
  });

  test("同一工作区第二次启动进入 queued，前一个运行结束后被选中", async () => {
    const h = await makeHarness(graphLinear, "/work/queue");
    const first = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/queue",
      intentMarkdown: "x",
      actor: null,
    });
    const second = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/queue",
      intentMarkdown: "y",
      actor: null,
    });
    expect(first.state).toBe("running");
    expect(second.state).toBe("queued");
    expect(second.nodes[0]?.state).toBe("queued");

    await driveSucceeded(h, first.runId, 1);
    expect((await h.runService.get(second.runId)).state).toBe("queued");

    await driveSucceeded(h, first.runId, 2);
    expect((await h.runService.get(first.runId)).state).toBe("done");
    const selected = await h.runService.get(second.runId);
    expect(selected.state).toBe("running");
    expect(selected.nodes.find((node) => node.nodeId === "n1")?.state).toBe("dispatched");
  });
});

describe("CMP-run-orchestrator prompt 的技能引导", () => {
  async function startLinear(h: Awaited<ReturnType<typeof makeHarness>>, workspacePath: string) {
    return h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath,
      intentMarkdown: "x",
      actor: null,
    });
  }

  test("节点专家无技能时 prompt 不要求跟随 Skill", async () => {
    const h = await makeHarness(graphLinear);
    await startLinear(h, "/work/prompt-no-skill");
    const prompt = h.scheduler.enqueued[0]!.tasks[0]!.prompt;
    expect(prompt).toContain("[输出要求] 无特别要求。");
    expect(prompt).not.toContain("跟随Skill");
    expect(prompt).not.toContain("Skill");
  });

  test("节点专家绑定技能时 prompt 保留跟随 Skill 的引导", async () => {
    const skill = await ctx.skillService.create({
      name: "prompt 技能引导",
      categoryCode: "coding",
      description: "用于验证节点 prompt 的技能引导",
    });
    const h = await makeHarness(graphLinear, "/work/prompt-with-skill", {}, [skill.id]);
    await startLinear(h, "/work/prompt-with-skill");
    expect(h.scheduler.enqueued[0]!.tasks[0]!.prompt).toContain(
      "[输出要求] 无特别要求，跟随Skill执行。",
    );
  });
});

describe("CMP-run-orchestrator 判定与回退", () => {
  test("review fail 沿回退边重跑目标节点", async () => {
    const h = await makeHarness(graphReview);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/review",
      intentMarkdown: "x",
      actor: null,
    });
    const n1Task = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, n1Task);
    await report(h.runService, h.clientId, n1Task, "succeeded", "step-0", "session-n1-v1");
    const n2Task = await dispatchedTaskId(h.runService, run.runId);
    const firstN2 = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    await attachLog(h.runService, n2Task);
    await report(h.runService, h.clientId, n2Task, "succeeded", "step-1", "session-n2-v1");
    const reviewTask = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, reviewTask);
    await report(
      h.runService,
      h.clientId,
      reviewTask,
      "succeeded",
      "审核意见：再改",
      "session-review-v1",
      [{
        seq: 1,
        at: "2026-11-18T00:00:00.000Z",
        kind: "review_verdict",
        data: { verdict: "fail", reason: "再改" },
      }],
    );

    const detail = await h.runService.get(run.runId);
    const reviews = detail.nodes.filter((n) => n.nodeId === "n3");
    expect(reviews.find((n) => n.visit === 1)?.state).toBe("rejected");
    expect(reviews.find((n) => n.visit === 2)?.state).toBe("queued");
    const agents = detail.nodes.filter((n) => n.nodeId === "n2");
    expect(agents).toHaveLength(2);
    expect(agents[1]?.visit).toBe(2);
    expect(agents[1]?.state).toBe("dispatched");
    expect(detail.state).toBe("running");

    // 进入原因是机制字段：目标节点与回退路径上的节点都指向被驳回行；
    // prompt 由它渲染出理由，理由正文仍只在被驳回行的 verdict 里。
    expect(agents[1]?.enterReason).toEqual({ kind: "review_fail", from: "n3", fromVisit: 1 });
    expect(reviews.find((n) => n.visit === 2)?.enterReason).toEqual({
      kind: "review_fail",
      from: "n3",
      fromVisit: 1,
    });
    expect(agents[0]?.enterReason).toBeNull();
    const retry = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(retry.resumeSessionId).toBe("session-n2-v1");
    expect(retry.skillIds).toEqual(firstN2.skillIds);
    expect(retry.prompt).toContain("[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。");
    expect(retry.prompt).toContain("驳回理由：再改");
    expect(retry.prompt).not.toContain("[专家]");
    expect(retry.prompt).not.toContain("第 1 轮");

    // 回退路径上的 review 节点同样续跑自己的上一轮 session，不再重复专家块。
    const retryTaskId = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, retryTaskId);
    await report(h.runService, h.clientId, retryTaskId, "succeeded", "step-2", "session-n2-v2");
    const reviewRetry = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(reviewRetry.resumeSessionId).toBe("session-review-v1");
    expect(reviewRetry.prompt).toContain(
      "[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。",
    );
    expect(reviewRetry.prompt).not.toContain("[专家]");
  });

  test("没有 review_verdict 信号时节点与 run 失败", async () => {
    const h = await makeHarness(graphReview);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/verdict",
      intentMarkdown: "x",
      actor: null,
    });
    await driveSucceeded(h, run.runId, 2);
    const reviewTask = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, reviewTask);
    await report(h.runService, h.clientId, reviewTask, "succeeded", '{"verdict":"pass","reason":"message 里的旧出口"}');

    const detail = await h.runService.get(run.runId);
    expect(detail.state).toBe("done");
    expect(detail.outcome).toBe("failed");
    expect(detail.nodes.find((n) => n.nodeId === "n3")?.state).toBe("failed");
  });
});

describe("CMP-run-orchestrator 回退重入上下文重置", () => {
  async function failReview(
    h: Awaited<ReturnType<typeof makeHarness>>,
    runId: string,
    options: {
      n1Session?: string | null;
      n2Session?: string | null;
      reviewSession?: string;
      reason?: string;
    } = {},
  ) {
    const n1Task = await dispatchedTaskId(h.runService, runId);
    await attachLog(h.runService, n1Task);
    await report(
      h.runService,
      h.clientId,
      n1Task,
      "succeeded",
      "step-0",
      options.n1Session === null ? undefined : options.n1Session ?? "session-n1-v1",
    );
    const n2Task = await dispatchedTaskId(h.runService, runId);
    const firstN2 = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    await attachLog(h.runService, n2Task);
    await report(
      h.runService,
      h.clientId,
      n2Task,
      "succeeded",
      "step-1",
      options.n2Session === null ? undefined : options.n2Session ?? "session-n2-v1",
    );
    const reviewTask = await dispatchedTaskId(h.runService, runId);
    const firstReview = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    await attachLog(h.runService, reviewTask);
    const reason = options.reason ?? "再改";
    await report(
      h.runService,
      h.clientId,
      reviewTask,
      "succeeded",
      `审核意见：${reason}`,
      options.reviewSession ?? "session-review-v1",
      [{
        seq: 1,
        at: "2026-11-18T00:00:00.000Z",
        kind: "review_verdict",
        data: { verdict: "fail", reason },
      }],
    );
    return { n1Task, n2Task, firstN2, reviewTask, firstReview };
  }

  test("开启重置的回退重入：新 session + 专家块 + 本次进入，旧 visit 行不变；review 未开启仍续跑", async () => {
    const skill = await ctx.skillService.create({
      name: `重入技能-${Math.random().toString(16).slice(2, 8)}`,
      categoryCode: "coding",
      description: "用于验证重置重入的 Skill 集下发",
    });
    const h = await makeHarness(
      (expertId) => graphReviewReset(expertId, { target: true, review: false }),
      "/work/reentry-reset",
      {},
      [skill.id],
    );
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/reentry-reset",
      intentMarkdown: "x",
      actor: null,
    });
    const { firstN2 } = await failReview(h, run.runId);

    const detail = await h.runService.get(run.runId);
    expect(detail.state).toBe("running");
    expect(detail.outcome).toBeNull();
    const retry = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(retry.nodeId).toBe("n2");
    expect(retry.resumeSessionId).toBeUndefined();
    expect(retry.skillIds).toEqual([skill.id]);
    expect(retry.skillIds).toEqual(firstN2.skillIds);
    expect(retry.prompt).toContain("[agent-flow工作流任务]");
    expect(retry.prompt).toContain("[确认通道]");
    expect(retry.prompt).toContain("[输出要求] 无特别要求，跟随Skill执行。");
    expect(retry.prompt).toContain("[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。");
    expect(retry.prompt).toContain("驳回理由：再改\n\n[专家]\n名称：");
    expect(retry.prompt).not.toContain("[人工确认]");

    const retryTaskId = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, retryTaskId);
    await report(h.runService, h.clientId, retryTaskId, "succeeded", "step-2", "session-n2-v2");
    const rows = await ctx.db.query<{ visit: number; session_id: string | null }>(
      "select visit, session_id from run_node where run_id = $1 and node_id = $2 order by visit",
      [run.runId, "n2"],
    );
    expect(rows).toEqual([
      { visit: 1, session_id: "session-n2-v1" },
      { visit: 2, session_id: "session-n2-v2" },
    ]);

    // 混合配置：回退路径上的 review 未开启重置，仍续跑自己的上一轮 session，且不拼专家块。
    const reviewRetry = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(reviewRetry.nodeId).toBe("n3");
    expect(reviewRetry.resumeSessionId).toBe("session-review-v1");
    expect(reviewRetry.prompt).toContain("[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。");
    expect(reviewRetry.prompt).not.toContain("[专家]");
    expect(reviewRetry.resultSignal?.kind).toBe("review_verdict");
  });

  test("开启重置的回退重入上一轮缺 session：不触发 session_missing，正常新建派发", async () => {
    const h = await makeHarness(
      (expertId) => graphReviewReset(expertId, { target: true }),
      "/work/reentry-reset-missing",
    );
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/reentry-reset-missing",
      intentMarkdown: "x",
      actor: null,
    });
    await failReview(h, run.runId, { n2Session: null });

    const detail = await h.runService.get(run.runId);
    expect(detail.state).toBe("running");
    expect(detail.outcome).toBeNull();
    expect(detail.error).toBeNull();
    const retried = detail.nodes.find((n) => n.nodeId === "n2" && n.visit === 2);
    expect(retried?.state).toBe("dispatched");
    expect(retried?.error).toBeNull();
    const retry = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(retry.nodeId).toBe("n2");
    expect(retry.resumeSessionId).toBeUndefined();
    expect(retry.prompt).toContain("[专家]");
    expect(retry.prompt).toContain("[本次进入]");

    const retryTaskId = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, retryTaskId);
    await report(h.runService, h.clientId, retryTaskId, "succeeded", "step-2", "session-n2-new");
    const rows = await ctx.db.query<{ visit: number; session_id: string | null }>(
      "select visit, session_id from run_node where run_id = $1 and node_id = $2 order by visit",
      [run.runId, "n2"],
    );
    expect(rows).toEqual([
      { visit: 1, session_id: null },
      { visit: 2, session_id: "session-n2-new" },
    ]);
  });

  test("回退路径混合配置：目标继续续跑上一轮 session，review 开启重置以新 session 重新装配", async () => {
    const h = await makeHarness(
      (expertId) => graphReviewReset(expertId, { target: false, review: true }),
      "/work/reentry-mixed",
    );
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/reentry-mixed",
      intentMarkdown: "x",
      actor: null,
    });
    await failReview(h, run.runId);

    const retry = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(retry.nodeId).toBe("n2");
    expect(retry.resumeSessionId).toBe("session-n2-v1");
    expect(retry.prompt).toContain("[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。");
    expect(retry.prompt).not.toContain("[专家]");

    const retryTaskId = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, retryTaskId);
    await report(h.runService, h.clientId, retryTaskId, "succeeded", "step-2", "session-n2-v2");
    const reviewRetry = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(reviewRetry.nodeId).toBe("n3");
    expect(reviewRetry.resumeSessionId).toBeUndefined();
    expect(reviewRetry.prompt).toContain(
      "[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。",
    );
    expect(reviewRetry.prompt).toContain("驳回理由：再改\n\n[专家]\n名称：");
    expect(reviewRetry.resultSignal?.kind).toBe("review_verdict");
  });

  test("start 作为回退目标：开启重置时保留启动诉求原文与专家块，上一轮缺 session 也不失败", async () => {
    const h = await makeHarness(
      (expertId) => graphReviewRollbackStart(expertId, true),
      "/work/reentry-start-reset",
    );
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/reentry-start-reset",
      intentMarkdown: "实现登录接口",
      actor: null,
    });
    await failReview(h, run.runId, { n1Session: null });

    const detail = await h.runService.get(run.runId);
    expect(detail.state).toBe("running");
    expect(detail.error).toBeNull();
    const retry = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(retry.nodeId).toBe("n1");
    expect(retry.resumeSessionId).toBeUndefined();
    expect(retry.prompt).toContain("把下面的诉求原文写入 <task-space>/intent.md，再开始执行。");
    expect(retry.prompt).toContain("[启动诉求原文]");
    expect(retry.prompt).toContain("实现登录接口");
    expect(retry.prompt).toContain("[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。");
    expect(retry.prompt).toContain("驳回理由：再改\n\n[专家]\n名称：");
    expect(retry.prompt).not.toContain("[确认通道]");
  });

  test("start 作为回退目标：未开启重置时续跑上一轮 session 且不带专家块，仍保留启动诉求原文", async () => {
    const h = await makeHarness(
      (expertId) => graphReviewRollbackStart(expertId, false),
      "/work/reentry-start-continue",
    );
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/reentry-start-continue",
      intentMarkdown: "实现登录接口",
      actor: null,
    });
    await failReview(h, run.runId);

    const retry = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(retry.nodeId).toBe("n1");
    expect(retry.resumeSessionId).toBe("session-n1-v1");
    expect(retry.prompt).toContain("[启动诉求原文]");
    expect(retry.prompt).toContain("实现登录接口");
    expect(retry.prompt).toContain("[本次进入] 节点「审核」判定 fail，本节点第 2 次进入（被回退重跑）。");
    expect(retry.prompt).not.toContain("[专家]");
  });

  test("confirm 驳回回退路径：开启重置的目标以新 session + 专家块派发，confirm 仍不派发", async () => {
    const h = await makeHarness(graphConfirmReset, "/work/reentry-confirm-reset");
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/reentry-confirm-reset",
      intentMarkdown: "x",
      actor: null,
    });
    const n1Task = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, n1Task);
    await report(h.runService, h.clientId, n1Task, "succeeded", "step-0", "session-n1-v1");
    const n2Task = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, n2Task);
    await report(h.runService, h.clientId, n2Task, "succeeded", "step-1", "session-n2-v1");
    const waiting = await h.runService.get(run.runId);
    expect(waiting.state).toBe("waiting_confirm");
    expect(waiting.nodes.find((n) => n.nodeId === "n3" && n.visit === 1)?.taskId).toBeNull();
    expect(h.scheduler.enqueued).toHaveLength(2);

    const rejected = await h.runService.decide({
      runId: run.runId,
      nodeId: "n3",
      decision: "reject",
      comment: "返工",
      actor: "tester",
    });
    expect(rejected.state).toBe("running");
    const retry = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(retry.nodeId).toBe("n2");
    expect(retry.resumeSessionId).toBeUndefined();
    expect(retry.prompt).toContain(
      "[本次进入] 人工在「确认」节点驳回，本节点第 2 次进入（被回退重跑）。",
    );
    expect(retry.prompt).toContain("驳回意见：返工\n\n[专家]\n名称：");
    expect(retry.prompt).not.toContain("[人工确认]");
    const confirmTasks = await ctx.db.query<{ visit: number; task_id: string | null }>(
      "select visit, task_id from run_node where run_id = $1 and node_id = $2 order by visit",
      [run.runId, "n3"],
    );
    expect(confirmTasks.every((row) => row.task_id === null)).toBe(true);

    const retryTaskId = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, retryTaskId);
    await report(h.runService, h.clientId, retryTaskId, "succeeded", "step-2", "session-n2-v2");
    const again = await h.runService.get(run.runId);
    expect(again.state).toBe("waiting_confirm");
    expect(again.currentNodeId).toBe("n3");
    const secondConfirm = again.nodes.find((n) => n.nodeId === "n3" && n.visit === 2);
    expect(secondConfirm?.state).toBe("waiting_confirm");
    expect(secondConfirm?.taskId).toBeNull();
    expect(h.scheduler.enqueued).toHaveLength(3);
  });

  test("确认点续跑不受节点重置字段影响：仍续跑当前 session、含人工确认块且不拼专家块", async () => {
    const h = await makeHarness(
      (expertId) => graphLinearWithReset(expertId, true),
      "/work/confirm-reset-true",
    );
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/confirm-reset-true",
      intentMarkdown: "x",
      actor: null,
    });
    const n1Task = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, n1Task);
    await report(h.runService, h.clientId, n1Task, "succeeded", "step-0", "session-n1-v1");
    const n2Task = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, n2Task);
    await report(
      h.runService,
      h.clientId,
      n2Task,
      "succeeded",
      "需要人确认",
      "session-confirm-reset",
      [{
        seq: 1,
        at: "2026-11-18T00:00:00.000Z",
        kind: "confirmation_request",
        data: { question: "是否允许修改契约？" },
      }],
    );
    expect((await h.runService.get(run.runId)).state).toBe("waiting_confirm");

    const decided = await h.runService.decide({
      runId: run.runId,
      nodeId: "n2",
      decision: "pass",
      comment: "允许",
      actor: null,
    });
    expect(decided.state).toBe("running");
    const continuation = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(continuation.nodeId).toBe("n2");
    expect(continuation.resumeSessionId).toBe("session-confirm-reset");
    expect(continuation.prompt).toContain("[人工确认]");
    expect(continuation.prompt).toContain("人工决定：通过");
    expect(continuation.prompt).not.toContain("[专家]");
    expect(continuation.prompt).not.toContain("名称：");
  });

  test("超时续跑不受节点重置字段影响：同一 task 与同一 session 重开", async () => {
    const h = await makeHarness(
      (expertId) => graphLinearWithReset(expertId, true),
      "/work/timeout-reset-true",
    );
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/timeout-reset-true",
      intentMarkdown: "x",
      actor: null,
    });
    const n1Task = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, n1Task);
    await report(h.runService, h.clientId, n1Task, "succeeded", "step-0", "session-n1-v1");
    const n2Task = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, n2Task);
    await report(h.runService, h.clientId, n2Task, "timeout", "超时", "session-timeout-reset");
    expect((await h.runService.get(run.runId)).state).toBe("waiting_resume");

    const resumed = await h.runService.resumeNode({ runId: run.runId, nodeId: "n2", actor: null });
    expect(resumed.state).toBe("running");
    expect(h.scheduler.resumed).toEqual([{ taskId: n2Task, sessionId: "session-timeout-reset" }]);
    expect(h.scheduler.enqueued).toHaveLength(2);
  });
});

describe("CMP-run-orchestrator 人工确认与取消", () => {
  test("confirm 节点等待决策；pass 后继续", async () => {
    const h = await makeHarness(graphConfirm);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/confirm",
      intentMarkdown: "x",
      actor: null,
    });
    await driveSucceeded(h, run.runId, 1);

    let detail = await h.runService.get(run.runId);
    expect(detail.state).toBe("waiting_confirm");
    expect(detail.nodes.find((n) => n.nodeId === "n2")?.state).toBe("waiting_confirm");

    detail = await h.runService.decide({ runId: run.runId, nodeId: "n2", decision: "pass", comment: null, actor: null });
    expect(detail.state).toBe("running");
    expect(detail.nodes.find((n) => n.nodeId === "n2")?.state).toBe("succeeded");
    expect(detail.nodes.find((n) => n.nodeId === "n3")?.state).toBe("dispatched");
  });

  test("人工驳回后重跑：进入原因指向确认行，prompt 渲染驳回意见", async () => {
    const h = await makeHarness(graphConfirm);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/confirm-reject",
      intentMarkdown: "x",
      actor: null,
    });
    const n1Task = await dispatchedTaskId(h.runService, run.runId);
    const firstN1 = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    await attachLog(h.runService, n1Task);
    await report(h.runService, h.clientId, n1Task, "succeeded", "step-0", "session-n1-v1");
    const detail = await h.runService.decide({
      runId: run.runId,
      nodeId: "n2",
      decision: "reject",
      comment: "方案与预算冲突，改完再提交",
      actor: "tester",
    });
    expect(detail.state).toBe("running");
    const retry = detail.nodes.find((n) => n.nodeId === "n1" && n.visit === 2);
    expect(retry?.enterReason).toEqual({ kind: "confirm_reject", from: "n2", fromVisit: 1 });
    const task = h.scheduler.enqueued.at(-1)!.tasks[0]!;
    expect(task.resumeSessionId).toBe("session-n1-v1");
    expect(task.skillIds).toEqual(firstN1.skillIds);
    expect(task.prompt).toContain("[本次进入] 人工在「确认」节点驳回，本节点第 2 次进入（被回退重跑）。");
    expect(task.prompt).toContain("驳回意见：方案与预算冲突，改完再提交");
    expect(task.prompt).not.toContain("[专家]");
  });

  test("回退重跑上一轮没有 session 时 run 失败，不新建 session", async () => {
    const h = await makeHarness(graphReview);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/review-session-missing",
      intentMarkdown: "x",
      actor: null,
    });
    await driveSucceeded(h, run.runId, 2);
    const reviewTask = await dispatchedTaskId(h.runService, run.runId);
    await attachLog(h.runService, reviewTask);
    const enqueuedBefore = h.scheduler.enqueued.length;
    await report(
      h.runService,
      h.clientId,
      reviewTask,
      "succeeded",
      "审核意见：再改",
      "session-review-v1",
      [{
        seq: 1,
        at: "2026-11-18T00:00:00.000Z",
        kind: "review_verdict",
        data: { verdict: "fail", reason: "再改" },
      }],
    );

    const detail = await h.runService.get(run.runId);
    expect(detail.state).toBe("done");
    expect(detail.outcome).toBe("failed");
    expect(detail.error?.code).toBe("session_missing");
    const retried = detail.nodes.find((n) => n.nodeId === "n2" && n.visit === 2);
    expect(retried?.state).toBe("failed");
    expect(retried?.error?.code).toBe("session_missing");
    expect(h.scheduler.enqueued).toHaveLength(enqueuedBefore);
  });

  test("取消把 run 置为 cancelled 并取消实例任务", async () => {
    const h = await makeHarness(graphLinear);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/cancel",
      intentMarkdown: "x",
      actor: null,
    });
    const detail = await h.runService.cancel(run.runId, "tester");
    expect(detail.state).toBe("done");
    expect(detail.outcome).toBe("cancelled");
    expect(h.scheduler.cancelledTasks).toHaveLength(1);
  });
});

describe("CMP-run-orchestrator 超时续跑", () => {
  test("TC-RUN-017 timeout 带 session 进入 waiting_resume；resumeNode 重开同一 task 并继续", async () => {
    const h = await makeHarness(graphLinear);
    const started = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/run-resume",
      intentMarkdown: "继续执行",
      actor: null,
    });
    const runId = started.runId;

    const n1Task = await dispatchedTaskId(h.runService, runId);
    await attachLog(h.runService, n1Task);
    await report(h.runService, h.clientId, n1Task, "succeeded", "开始完成");

    const n2Task = await dispatchedTaskId(h.runService, runId);
    await attachLog(h.runService, n2Task);
    const waited = await report(h.runService, h.clientId, n2Task, "timeout", "超时", "session-timeout");
    expect(waited.accepted).toBe(true);

    const waiting = await h.runService.get(runId);
    expect(waiting.state).toBe("waiting_resume");
    const waitingNode = waiting.nodes.find((node) => node.nodeId === "n2");
    expect(waitingNode?.state).toBe("waiting_resume");
    expect(waitingNode?.finishedAt).toBeNull();
    expect(waiting.outcome).toBeNull();
    expect(h.scheduler.resumed).toEqual([]);

    const resumed = await h.runService.resumeNode({ runId, nodeId: "n2", actor: null });
    expect(resumed.state).toBe("running");
    expect(resumed.nodes.find((node) => node.nodeId === "n2")?.state).toBe("dispatched");
    expect(h.scheduler.resumed).toEqual([{ taskId: n2Task, sessionId: "session-timeout" }]);

    await attachLog(h.runService, n2Task, undefined, 2);
    const ack = await h.runService.handleTaskResult(h.clientId, {
      taskId: n2Task,
      attempt: 2,
      status: "succeeded",
      message: "继续完成",
      truncated: false,
      stopReason: "end_turn",
      usage: null,
      error: null,
    });
    expect(ack.accepted).toBe(true);

    const after = await h.runService.get(runId);
    expect(after.nodes.find((node) => node.nodeId === "n2")?.state).toBe("succeeded");
    expect(after.nodes.find((node) => node.nodeId === "n3")?.state).toBe("dispatched");
  });

  test("TC-RUN-020 timeout 无 session 仍按现状失败", async () => {
    const h = await makeHarness(graphLinear);
    const started = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/run-timeout-no-session",
      intentMarkdown: "超时",
      actor: null,
    });
    const runId = started.runId;
    const n1Task = await dispatchedTaskId(h.runService, runId);
    await attachLog(h.runService, n1Task);
    await report(h.runService, h.clientId, n1Task, "timeout", "超时");
    const detail = await h.runService.get(runId);
    expect(detail.state).toBe("done");
    expect(detail.outcome).toBe("failed");
    expect(detail.nodes.find((node) => node.nodeId === "n1")?.state).toBe("failed");
  });

  test("TC-RUN-019 waiting_resume 可取消", async () => {
    const h = await makeHarness(graphLinear);
    const started = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/run-cancel-resume",
      intentMarkdown: "取消",
      actor: null,
    });
    const runId = started.runId;
    const n1Task = await dispatchedTaskId(h.runService, runId);
    await attachLog(h.runService, n1Task);
    await report(h.runService, h.clientId, n1Task, "timeout", "超时", "session-cancel");
    expect((await h.runService.get(runId)).state).toBe("waiting_resume");

    const cancelled = await h.runService.cancel(runId, "tester");
    expect(cancelled.state).toBe("done");
    expect(cancelled.outcome).toBe("cancelled");
    expect(cancelled.nodes.find((node) => node.nodeId === "n1")?.state).toBe("failed");
  });
});

describe("CMP-run-orchestrator 制品与归档", () => {
  test("日志同键重传：created / unchanged / replaced", async () => {
    const h = await makeHarness(graphLinear);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/log",
      intentMarkdown: "x",
      actor: null,
    });
    const taskId = await dispatchedTaskId(h.runService, run.runId);
    const empty = Bun.gzipSync(new Uint8Array());
    const first = await h.runService.attachSessionLog({
      clientId: h.clientId,
      taskId,
      attempt: 1,
      bytes: empty,
      sha256: sha256(empty),
    });
    expect(first.stored).toBe("created");
    const again = await h.runService.attachSessionLog({
      clientId: h.clientId,
      taskId,
      attempt: 1,
      bytes: empty,
      sha256: sha256(empty),
    });
    expect(again.stored).toBe("unchanged");
    const other = Bun.gzipSync(new TextEncoder().encode('{"v":1}\n'));
    const replaced = await h.runService.attachSessionLog({
      clientId: h.clientId,
      taskId,
      attempt: 1,
      bytes: other,
      sha256: sha256(other),
    });
    expect(replaced.stored).toBe("replaced");
  });

  test("run 终态后返回归档指令；上传后 archive_state=stored", async () => {
    const h = await makeHarness(graphLinear);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/archive",
      intentMarkdown: "x",
      actor: null,
    });
    await driveSucceeded(h, run.runId, 3);
    const detail = await h.runService.get(run.runId);
    expect(detail.outcome).toBe("succeeded");

    const requests = await h.runService.archiveRequestsFor(h.clientId);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.taskSpacePath).toBe(detail.taskSpacePath);
    expect(requests[0]!.workspacePath).toBe("/work/archive");

    const directory = await mkdtemp(join(tmpdir(), "agentflow-archive-"));
    directories.push(directory);
    await writeFile(join(directory, "a.txt"), "hello", "utf8");
    const tarPath = join(directory, "out.tgz");
    const proc = Bun.spawnSync(["tar", "-czf", tarPath, "-C", directory, "a.txt"]);
    expect(proc.exitCode).toBe(0);
    const bytes = new Uint8Array(await Bun.file(tarPath).arrayBuffer());
    const stored = await h.runService.storeArchive({
      clientId: h.clientId,
      runId: run.runId,
      bytes,
      sha256: sha256(bytes),
    });
    expect(stored.stored).toBe("created");
    expect((await h.runService.get(run.runId)).archiveState).toBe("stored");
    expect(await h.runService.archiveRequestsFor(h.clientId)).toHaveLength(0);
  });

  test("归档损坏返回 invalid_archive", async () => {
    const h = await makeHarness(graphLinear);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/bad-archive",
      intentMarkdown: "x",
      actor: null,
    });
    await driveSucceeded(h, run.runId, 3);
    const bad = new Uint8Array([1, 2, 3]);
    await expect(
      h.runService.storeArchive({
        clientId: h.clientId,
        runId: run.runId,
        bytes: bad,
        sha256: sha256(bad),
      }),
    ).rejects.toMatchObject({ code: "invalid_archive" });
  });
});

describe("CMP-run-orchestrator 归档电平（取消与超时）", () => {
  test("从未有成功节点的取消 run 不下发归档请求", async () => {
    const h = await makeHarness(graphLinear);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/cancel-archive",
      intentMarkdown: "x",
      actor: null,
    });
    await h.runService.cancel(run.runId, "tester");
    const detail = await h.runService.get(run.runId);
    expect(detail.state).toBe("done");
    expect(detail.outcome).toBe("cancelled");
    expect(detail.archiveState).toBe("none");
    expect(await h.runService.archiveRequestsFor(h.clientId)).toHaveLength(0);
  });

  test("已有成功节点的取消 run 仍需归档", async () => {
    const h = await makeHarness(graphLinear);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/cancel-after-success",
      intentMarkdown: "x",
      actor: null,
    });
    await driveSucceeded(h, run.runId, 1);
    await h.runService.cancel(run.runId, "tester");
    const detail = await h.runService.get(run.runId);
    expect(detail.archiveState).toBe("pending");
    const requests = await h.runService.archiveRequestsFor(h.clientId);
    expect(requests.map((item) => item.runId)).toEqual([run.runId]);
  });

  test("pending 超过阈值后降级为 failed 并停止下发", async () => {
    const h = await makeHarness(graphLinear);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/archive-ttl",
      intentMarkdown: "x",
      actor: null,
    });
    await driveSucceeded(h, run.runId, 3);
    expect((await h.runService.get(run.runId)).archiveState).toBe("pending");

    const expiring = createRunService({
      db: ctx.db,
      clock: { now: () => new Date(Date.now() + 11 * 60 * 1000) },
      ids: uuidv7Ids,
      fileStore: createFileStore(await mkdtemp(join(tmpdir(), "agentflow-ttl-"))),
      workflowRead: ctx.workflowRead,
      expertRead: ctx.expertRead,
      harnessRead: ctx.harnessRead,
      instance: ctx.instanceService,
      scheduler: h.scheduler,
      defaultTimeoutMs: 60000,
      maxNodeVisits: 5,
      maxInputFiles: 8,
      maxInputFileBytes: 8 * 1024 * 1024,
      maxInputBytes: 20 * 1024 * 1024,
    });
    expect(await expiring.archiveRequestsFor(h.clientId)).toHaveLength(0);
    expect((await h.runService.get(run.runId)).archiveState).toBe("failed");
  });
});

describe("CMP-run-orchestrator 初始资料（图片与通用附件）", () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
    "base64",
  );

  test("TC-RUN-022 不带图片启动：prompt 无初始资料块", async () => {
    const h = await makeHarness(graphLinear);
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/inputs-none",
      intentMarkdown: "x",
      actor: null,
    });
    expect(h.scheduler.enqueued[0]!.tasks[0]!.prompt).not.toContain("[初始资料]");
    expect(await h.runService.listInputs(run.runId)).toEqual([]);
  });

  test("TC-RUN-021 暂存、启动绑定、prompt 清单与执行面读取", async () => {
    const h = await makeHarness(graphLinear);
    const first = await h.runService.stageInput({ name: "界面 截图.png", mediaType: "image/png", bytes: PNG });
    const second = await h.runService.stageInput({ name: "界面 截图.png", mediaType: "image/png", bytes: Buffer.concat([PNG, Buffer.from([0])]) });
    expect(first.inputId).not.toBe(second.inputId);

    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/inputs",
      intentMarkdown: "按图片实现",
      inputs: [{ inputId: first.inputId }, { inputId: second.inputId }],
      actor: null,
    });

    const inputs = await h.runService.listInputs(run.runId);
    expect(inputs.map((item) => item.name)).toEqual(["界面 截图.png", "界面 截图-2.png"]);
    expect(inputs.map((item) => item.mediaType)).toEqual(["image/png", "image/png"]);
    expect(inputs.map((item) => item.sizeBytes)).toEqual([PNG.byteLength, PNG.byteLength + 1]);
    const prompt = h.scheduler.enqueued[0]!.tasks[0]!.prompt;
    expect(prompt).toContain("[初始资料]");
    expect(prompt).toContain("本次启动带 2 个初始资料（图片 2 个、附件 0 个）");
    expect(prompt).toContain("界面 截图.png");
    expect(prompt).toContain("图片需要用 read_image 读取上面的绝对路径");
    expect(prompt).not.toContain("附件按上面的绝对路径读取");
    expect(prompt).toContain("把这份清单写入 intent.md");

    const executorInputs = await h.runService.listExecutorInputs(h.clientId, run.runId);
    expect(executorInputs.map((item) => item.downloadPath)).toEqual([
      `/runs/${run.runId}/inputs/${first.inputId}`,
      `/runs/${run.runId}/inputs/${second.inputId}`,
    ]);
    const content = await h.runService.readExecutorInput(h.clientId, run.runId, first.inputId);
    expect(content.mediaType).toBe("image/png");
    const bytes = new Uint8Array(await new Response(content.stream).arrayBuffer());
    expect(bytes).toEqual(new Uint8Array(PNG));

    await driveSucceeded(h, run.runId, 1);
    expect(h.scheduler.enqueued[1]!.tasks[0]!.prompt).toContain("[初始资料]");
  });

  test("TC-RUN-023 已绑定项不可删除；未绑定项可删除", async () => {
    const h = await makeHarness(graphLinear);
    const staged = await h.runService.stageInput({ name: "a.png", mediaType: "image/png", bytes: PNG });
    await h.runService.deleteStagedInput(staged.inputId);
    await expect(h.runService.deleteStagedInput(staged.inputId)).rejects.toThrow();

    const bound = await h.runService.stageInput({ name: "b.png", mediaType: "image/png", bytes: PNG });
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/inputs-bound",
      intentMarkdown: "x",
      inputs: [{ inputId: bound.inputId }],
      actor: null,
    });
    await expect(h.runService.deleteStagedInput(bound.inputId)).rejects.toThrow();
    expect((await h.runService.listInputs(run.runId)).map((item) => item.inputId)).toEqual([bound.inputId]);
  });

  test("TC-RUN-024 client 未声明 run-inputs 时启动被拒，暂存项保留", async () => {
    const h = await makeHarness(graphLinear, "/work/inputs-unsupported", { lastPollAt: null });
    const staged = await h.runService.stageInput({ name: "c.png", mediaType: "image/png", bytes: PNG });
    await expect(
      h.runService.start({
        workflowId: h.workflowId,
        harnessId: h.harnessId,
        workspacePath: "/work/inputs-unsupported",
        intentMarkdown: "x",
        inputs: [{ inputId: staged.inputId }],
        actor: null,
      }),
    ).rejects.toThrow();
    await h.runService.deleteStagedInput(staged.inputId);
  });

  test("TC-RUN-025 未知或重复的 inputId 被拒且不建 run", async () => {
    const h = await makeHarness(graphLinear);
    const staged = await h.runService.stageInput({ name: "d.png", mediaType: "image/png", bytes: PNG });
    await expect(
      h.runService.start({
        workflowId: h.workflowId,
        harnessId: h.harnessId,
        workspacePath: "/work/inputs-duplicate",
        intentMarkdown: "x",
        inputs: [{ inputId: staged.inputId }, { inputId: staged.inputId }],
        actor: null,
      }),
    ).rejects.toThrow();
    const unknown = "0191f2f0-9999-7000-8000-000000000099";
    await expect(
      h.runService.start({
        workflowId: h.workflowId,
        harnessId: h.harnessId,
        workspacePath: "/work/inputs-unknown",
        intentMarkdown: "x",
        inputs: [{ inputId: unknown }],
        actor: null,
      }),
    ).rejects.toThrow();
    expect((await h.runService.list({ page: { limit: 10, offset: 0 } })).items).toHaveLength(0);
  });

  test("TC-RUN-026 非图片附件映射：md/zip/octet-stream 与图片魔数优先", async () => {
    const h = await makeHarness(graphLinear);
    const mdBytes = new TextEncoder().encode("# 附件说明");
    const md = await h.runService.stageInput({ name: "docs/说明.MD", mediaType: "image/png", bytes: mdBytes });
    expect(md.mediaType).toBe("text/markdown");
    expect(md.name).toBe("说明.MD");

    const markdown = await h.runService.stageInput({
      name: "notes.markdown",
      mediaType: "text/plain",
      bytes: new TextEncoder().encode("- item"),
    });
    expect(markdown.mediaType).toBe("text/markdown");
    expect(markdown.name).toBe("notes.markdown");

    const zip = await h.runService.stageInput({
      name: "archive.ZIP",
      mediaType: "text/plain",
      bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]),
    });
    expect(zip.mediaType).toBe("application/zip");
    expect(zip.name).toBe("archive.ZIP");
    for (const [name, signature] of [
      ["empty.zip", [0x50, 0x4b, 0x05, 0x06]],
      ["spanned.zip", [0x50, 0x4b, 0x07, 0x08]],
    ] as const) {
      const staged = await h.runService.stageInput({ name, bytes: new Uint8Array([...signature, 0, 0]) });
      expect(staged.mediaType).toBe("application/zip");
    }

    const other = await h.runService.stageInput({
      name: "data/custom.xyz",
      mediaType: "application/json",
      bytes: new TextEncoder().encode("plain"),
    });
    expect(other.mediaType).toBe("application/octet-stream");
    expect(other.name).toBe("custom.xyz");

    const noExt = await h.runService.stageInput({ name: "README", bytes: new TextEncoder().encode("readme") });
    expect(noExt.mediaType).toBe("application/octet-stream");
    expect(noExt.name).toBe("README");

    const image = await h.runService.stageInput({ name: "截图.jpeg", mediaType: "text/markdown", bytes: PNG });
    expect(image.mediaType).toBe("image/png");
    expect(image.name).toBe("截图.png");
  });

  test("TC-RUN-027 空文件、超限与 ZIP 魔数不匹配被拒且不建行", async () => {
    const h = await makeHarness(graphLinear);
    const empty = await h.runService
      .stageInput({ name: "empty.md", bytes: new Uint8Array(0) })
      .catch((error) => error);
    expect(empty.code).toBe("validation_error");
    expect(empty.details).toEqual({ field: "file", reason: "文件不能为空" });

    const badZip = await h.runService
      .stageInput({ name: "bad.zip", bytes: new TextEncoder().encode("not zip") })
      .catch((error) => error);
    expect(badZip.code).toBe("validation_error");
    expect(badZip.details).toEqual({ field: "file", reason: "ZIP 文件内容与扩展名不匹配" });

    const big = new Uint8Array(8 * 1024 * 1024 + 1);
    const oversized = await h.runService
      .stageInput({ name: "big.md", bytes: big })
      .catch((error) => error);
    expect(oversized.code).toBe("payload_too_large");
    expect(oversized.details).toEqual({
      limit: "run_input_file_bytes",
      limitValue: 8 * 1024 * 1024,
      actualValue: big.byteLength,
    });

    const rows = await ctx.db.query<{ count: string }>("select count(*) as count from run_input");
    expect(Number(rows[0]?.count)).toBe(0);
  });

  test("TC-RUN-028 文件名清洗：路径/非法字符/回退/长度/Windows 保留名/去重", () => {
    expect(sanitizeInputName("../dir\\..\\报告  v1.MD", "text/markdown")).toBe("报告 v1.MD");
    expect(sanitizeInputName("a<b>.md", "text/markdown")).toBe("a-b-.md");
    expect(sanitizeInputName("a\u0000\u001fb.md", "text/markdown")).toBe("ab.md");
    expect(sanitizeInputName("..hidden.md", "text/markdown")).toBe("hidden.md");
    expect(sanitizeInputName("trailing. ", "application/octet-stream")).toBe("trailing");
    expect(sanitizeInputName("", "application/octet-stream")).toBe("file");
    expect(sanitizeInputName("...", "application/octet-stream")).toBe("file");
    expect(sanitizeInputName("", "image/png")).toBe("image.png");
    expect(sanitizeInputName("CON.md", "text/markdown")).toBe("_CON.md");
    expect(sanitizeInputName("con", "application/octet-stream")).toBe("_con");
    expect(sanitizeInputName("LPT1.ZIP", "application/zip")).toBe("_LPT1.ZIP");
    expect(sanitizeInputName("CON", "image/png")).toBe("_CON.png");

    const longMd = sanitizeInputName("a".repeat(130) + ".md", "text/markdown");
    expect(longMd).toBe("a".repeat(117) + ".md");
    expect(longMd.length).toBe(120);
    expect(sanitizeInputName("b".repeat(130), "application/octet-stream")).toBe("b".repeat(120));
    const surrogate = sanitizeInputName("a" + "😀".repeat(60) + ".md", "text/markdown");
    expect(surrogate.length).toBeLessThanOrEqual(120);
    expect(surrogate.endsWith(".md")).toBe(true);
    expect(() => encodeURIComponent(surrogate)).not.toThrow();

    const used = new Set<string>();
    expect(sanitizeInputName("note.md", "text/markdown", used)).toBe("note.md");
    expect(sanitizeInputName("note.md", "text/markdown", used)).toBe("note-2.md");
    expect(sanitizeInputName("note.md", "text/markdown", used)).toBe("note-3.md");
    const usedNoExt = new Set<string>();
    expect(sanitizeInputName("README", "application/octet-stream", usedNoExt)).toBe("README");
    expect(sanitizeInputName("README", "application/octet-stream", usedNoExt)).toBe("README-2");
    const usedLong = new Set<string>();
    const firstLong = sanitizeInputName("d".repeat(130) + ".md", "text/markdown", usedLong);
    const secondLong = sanitizeInputName("d".repeat(130) + ".md", "text/markdown", usedLong);
    expect(firstLong.length).toBe(120);
    expect(secondLong.length).toBeLessThanOrEqual(120);
    expect(secondLong.endsWith("-2.md")).toBe(true);
  });

  test("TC-RUN-090 附件能力协商：旧 client 拒附件、纯图片可用、缺失引用行仍 400", async () => {
    const md = new TextEncoder().encode("# 说明");
    const oldClient = await makeHarness(graphLinear, "/work/inputs-old-client", {
      capabilities: ["run-inputs"],
    });
    const stagedMd = await oldClient.runService.stageInput({ name: "note.md", bytes: md });
    const rejected = await oldClient.runService
      .start({
        workflowId: oldClient.workflowId,
        harnessId: oldClient.harnessId,
        workspacePath: "/work/inputs-old-client",
        intentMarkdown: "x",
        inputs: [{ inputId: stagedMd.inputId }],
        actor: null,
      })
      .catch((error) => error);
    expect(rejected.code).toBe("client_unsupported");
    expect(rejected.message).toBe("执行节点不支持该能力");
    expect(rejected.details).toEqual({
      capability: "run-input-attachments",
      reason: "capability_missing",
    });
    expect((await oldClient.runService.list({ page: { limit: 10, offset: 0 } })).items).toHaveLength(0);
    await oldClient.runService.deleteStagedInput(stagedMd.inputId);

    const stagedPng = await oldClient.runService.stageInput({ name: "only.png", bytes: PNG });
    const imageRun = await oldClient.runService.start({
      workflowId: oldClient.workflowId,
      harnessId: oldClient.harnessId,
      workspacePath: "/work/inputs-old-image",
      intentMarkdown: "x",
      inputs: [{ inputId: stagedPng.inputId }],
      actor: null,
    });
    expect((await oldClient.runService.listInputs(imageRun.runId)).map((item) => item.mediaType)).toEqual([
      "image/png",
    ]);

    const unknown = "0191f2f0-9999-7000-8000-000000000099";
    const missing = await oldClient.runService
      .start({
        workflowId: oldClient.workflowId,
        harnessId: oldClient.harnessId,
        workspacePath: "/work/inputs-missing",
        intentMarkdown: "x",
        inputs: [{ inputId: unknown }],
        actor: null,
      })
      .catch((error) => error);
    expect(missing.code).toBe("validation_error");
    expect(missing.details).toEqual({ field: "inputs", reason: "包含不存在的暂存项" });
  });

  test("TC-RUN-092 附件能力声明后混合启动：绑定顺序、mediaType 与 prompt 文案", async () => {
    const md = new TextEncoder().encode("# 说明");
    const capable = await makeHarness(graphLinear, "/work/inputs-capable", {
      capabilities: ["run-inputs", "run-input-attachments"],
    });
    const mixedMd = await capable.runService.stageInput({ name: "note.md", bytes: md });
    const mixedZip = await capable.runService.stageInput({
      name: "pack.zip",
      bytes: new Uint8Array([0x50, 0x4b, 0x05, 0x06, 0, 0]),
    });
    const mixedPng = await capable.runService.stageInput({ name: "pic.png", bytes: PNG });
    const mixed = await capable.runService.start({
      workflowId: capable.workflowId,
      harnessId: capable.harnessId,
      workspacePath: "/work/inputs-capable",
      intentMarkdown: "混合初始资料",
      inputs: [
        { inputId: mixedPng.inputId },
        { inputId: mixedMd.inputId },
        { inputId: mixedZip.inputId },
      ],
      actor: null,
    });
    const bound = await capable.runService.listInputs(mixed.runId);
    expect(bound.map((item) => `${item.name}:${item.mediaType}`)).toEqual([
      "pic.png:image/png",
      "note.md:text/markdown",
      "pack.zip:application/zip",
    ]);
    const prompt = capable.scheduler.enqueued[0]!.tasks[0]!.prompt;
    expect(prompt).toContain("[初始资料] 本次启动带 3 个初始资料（图片 1 个、附件 2 个）");
    expect(prompt).toContain("- note.md（text/markdown，");
    expect(prompt).toContain("图片需要用 read_image 读取上面的绝对路径");
    expect(prompt).toContain("附件按上面的绝对路径读取");
    expect(prompt).toContain("把这份清单写入 intent.md 的「初始资料」一节。");
    const mdContent = await capable.runService.readInput(mixed.runId, mixedMd.inputId);
    expect(mdContent.mediaType).toBe("text/markdown");
    expect(new Uint8Array(await new Response(mdContent.stream).arrayBuffer())).toEqual(md);
  });

  test("TC-RUN-091 附件重名绑定去重保留扩展名且顺序不变", async () => {
    const h = await makeHarness(graphLinear, "/work/inputs-dedupe", {
      capabilities: ["run-inputs", "run-input-attachments"],
    });
    const first = await h.runService.stageInput({ name: "report.md", bytes: Buffer.from("a") });
    const second = await h.runService.stageInput({ name: "report.md", bytes: Buffer.from("bb") });
    const third = await h.runService.stageInput({ name: "pack.zip", bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]) });
    expect(first.name).toBe("report.md");
    expect(second.name).toBe("report.md");
    const run = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/inputs-dedupe",
      intentMarkdown: "附件去重",
      inputs: [
        { inputId: second.inputId },
        { inputId: first.inputId },
        { inputId: third.inputId },
      ],
      actor: null,
    });
    const bound = await h.runService.listInputs(run.runId);
    expect(bound.map((item) => `${item.name}:${item.mediaType}`)).toEqual([
      "report.md:text/markdown",
      "report-2.md:text/markdown",
      "pack.zip:application/zip",
    ]);
  });
});

describe("同工作区排队与人工等待调度（REQ-0011）", () => {
  async function linearWorkflow(expertId: string): Promise<string> {
    const created = await ctx.workflowService.create({
      name: `线性-${Math.random().toString(16).slice(2, 8)}`,
      type: "研发",
      description: "",
      graph: graphLinear(expertId),
    });
    return created.id;
  }

  test("TC-RUN-041 人工等待释放工作区；答复后等当前节点结束再按答复优先恢复", async () => {
    const h = await makeHarness(graphConfirm, "/work/sched-human");
    const linearId = await linearWorkflow(h.expertId);
    const first = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-human",
      intentMarkdown: "甲",
      actor: null,
    });
    expect(first.state).toBe("running");
    await driveSucceeded(h, first.runId, 1);
    expect((await h.runService.get(first.runId)).state).toBe("waiting_confirm");

    const second = await h.runService.start({
      workflowId: linearId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-human",
      intentMarkdown: "乙",
      actor: null,
    });
    expect(second.state).toBe("running");

    const enqueuedBefore = h.scheduler.enqueued.length;
    const decided = await h.runService.decide({
      runId: first.runId,
      nodeId: "n2",
      decision: "pass",
      comment: null,
      actor: null,
    });
    expect(decided.state).toBe("queued");
    expect(h.scheduler.enqueued.length).toBe(enqueuedBefore);
    expect((await h.runService.get(second.runId)).state).toBe("running");

    await driveSucceeded(h, second.runId, 1);
    const firstAfter = await h.runService.get(first.runId);
    expect(firstAfter.state).toBe("running");
    expect(firstAfter.nodes.find((node) => node.nodeId === "n3")?.state).toBe("dispatched");
    const secondAfter = await h.runService.get(second.runId);
    expect(secondAfter.state).toBe("queued");
    expect(secondAfter.nodes.find((node) => node.nodeId === "n2")?.state).toBe("queued");

    await driveSucceeded(h, first.runId, 1);
    expect((await h.runService.get(first.runId)).state).toBe("done");
    const secondSelected = await h.runService.get(second.runId);
    expect(secondSelected.state).toBe("running");
    expect(secondSelected.nodes.find((node) => node.nodeId === "n2")?.state).toBe("dispatched");
  });

  test("TC-RUN-042 多个已答复按答复时间先后恢复；无答复时当前 run 继续", async () => {
    const h = await makeHarness(graphConfirm, "/work/sched-answers");
    const linearId = await linearWorkflow(h.expertId);
    const first = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-answers",
      intentMarkdown: "甲",
      actor: null,
    });
    await driveSucceeded(h, first.runId, 1);
    const second = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-answers",
      intentMarkdown: "乙",
      actor: null,
    });
    await driveSucceeded(h, second.runId, 1);
    const third = await h.runService.start({
      workflowId: linearId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-answers",
      intentMarkdown: "丙",
      actor: null,
    });
    expect(third.state).toBe("running");

    await h.runService.decide({
      runId: second.runId,
      nodeId: "n2",
      decision: "pass",
      comment: null,
      actor: null,
    });
    await Bun.sleep(5);
    await h.runService.decide({
      runId: first.runId,
      nodeId: "n2",
      decision: "pass",
      comment: null,
      actor: null,
    });

    await driveSucceeded(h, third.runId, 1);
    expect((await h.runService.get(second.runId)).state).toBe("running");
    expect((await h.runService.get(first.runId)).state).toBe("queued");

    await driveSucceeded(h, second.runId, 1);
    expect((await h.runService.get(second.runId)).state).toBe("done");
    expect((await h.runService.get(first.runId)).state).toBe("running");

    await driveSucceeded(h, first.runId, 1);
    expect((await h.runService.get(first.runId)).state).toBe("done");
    const thirdAfter = await h.runService.get(third.runId);
    expect(thirdAfter.state).toBe("running");
    expect(thirdAfter.nodes.find((node) => node.nodeId === "n2")?.state).toBe("dispatched");
  });

  test("TC-RUN-043 waiting_resume 释放执行位；续跑在当前节点结束后优先恢复", async () => {
    const h = await makeHarness(graphLinear, "/work/sched-resume");
    const first = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-resume",
      intentMarkdown: "甲",
      actor: null,
    });
    await driveSucceeded(h, first.runId, 1);
    const waitingTaskId = await dispatchedTaskId(h.runService, first.runId);
    await attachLog(h.runService, waitingTaskId);
    await report(h.runService, h.clientId, waitingTaskId, "timeout", "超时", "session-wait");
    expect((await h.runService.get(first.runId)).state).toBe("waiting_resume");

    const second = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-resume",
      intentMarkdown: "乙",
      actor: null,
    });
    expect(second.state).toBe("running");

    const resumed = await h.runService.resumeNode({
      runId: first.runId,
      nodeId: "n2",
      actor: null,
    });
    expect(resumed.state).toBe("queued");
    expect(h.scheduler.resumed).toEqual([]);

    await driveSucceeded(h, second.runId, 1);
    expect((await h.runService.get(first.runId)).state).toBe("running");
    expect(h.scheduler.resumed).toEqual([
      { taskId: waitingTaskId, sessionId: "session-wait" },
    ]);
    const secondAfter = await h.runService.get(second.runId);
    expect(secondAfter.state).toBe("queued");
    expect(secondAfter.nodes.find((node) => node.nodeId === "n2")?.state).toBe("queued");
  });

  test("TC-RUN-044 取消排队 run 不影响运行中的 run；取消运行中的 run 释放给下一条", async () => {
    const h = await makeHarness(graphLinear, "/work/sched-cancel");
    const first = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-cancel",
      intentMarkdown: "甲",
      actor: null,
    });
    const firstTask = await dispatchedTaskId(h.runService, first.runId);
    const second = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-cancel",
      intentMarkdown: "乙",
      actor: null,
    });
    const third = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-cancel",
      intentMarkdown: "丙",
      actor: null,
    });
    expect(second.state).toBe("queued");
    expect(third.state).toBe("queued");
    const queuedList = await h.runService.list({
      states: ["queued"],
      page: { limit: 10, offset: 0 },
    });
    expect(queuedList.items.map((item) => item.runId).sort()).toEqual(
      [second.runId, third.runId].sort(),
    );

    const cancelledSecond = await h.runService.cancel(second.runId, "tester");
    expect(cancelledSecond.state).toBe("done");
    expect(cancelledSecond.outcome).toBe("cancelled");
    expect(h.scheduler.cancelledTasks).toEqual([]);
    expect((await h.runService.get(first.runId)).state).toBe("running");

    const cancelledFirst = await h.runService.cancel(first.runId, "tester");
    expect(cancelledFirst.state).toBe("done");
    expect(h.scheduler.cancelledTasks).toEqual([firstTask]);
    const thirdSelected = await h.runService.get(third.runId);
    expect(thirdSelected.state).toBe("running");
    expect(thirdSelected.nodes.find((node) => node.nodeId === "n1")?.state).toBe("dispatched");
  });
});

describe("回退与重启恢复（REQ-0011）", () => {
  test("TC-RUN-047 重启扫描补结算已接受任务；当前 run 继续、排队 run 保持顺序", async () => {
    const h = await makeHarness(graphLinear, "/work/sched-recover");
    const first = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-recover",
      intentMarkdown: "甲",
      actor: null,
    });
    const second = await h.runService.start({
      workflowId: h.workflowId,
      harnessId: h.harnessId,
      workspacePath: "/work/sched-recover",
      intentMarkdown: "乙",
      actor: null,
    });
    expect(second.state).toBe("queued");
    const firstTask = await dispatchedTaskId(h.runService, first.runId);
    await h.scheduler.acceptResult(h.clientId, {
      taskId: firstTask,
      attempt: 1,
      status: "succeeded",
      message: "重启前完成",
      truncated: false,
      stopReason: "end_turn",
      usage: null,
      error: null,
    });

    await h.runService.resumePending();
    const recovered = await h.runService.get(first.runId);
    expect(recovered.state).toBe("running");
    expect(recovered.nodes.find((node) => node.nodeId === "n2")?.state).toBe("dispatched");
    expect((await h.runService.get(second.runId)).state).toBe("queued");

    await driveSucceeded(h, first.runId, 2);
    expect((await h.runService.get(first.runId)).state).toBe("done");
    expect((await h.runService.get(second.runId)).state).toBe("running");
  });
});
