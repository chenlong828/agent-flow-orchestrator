import { describe, expect, test } from "bun:test";
import { computeRunTiming } from "../../../src/components/run/run-timing.ts";
import type {
  RunNodeRow,
  RunRow,
  RunTimingAttemptRow,
  RunTimingTaskRow,
} from "../../../src/components/run/types.ts";

const BASE = Date.UTC(2026, 2, 1, 0, 0, 0);
const at = (offsetMs: number): string => new Date(BASE + offsetMs).toISOString();
const nowAt = (offsetMs: number): Date => new Date(BASE + offsetMs);

function makeRun(overrides: Partial<RunRow> = {}): RunRow {
  return {
    id: "0191f2f0-7a5e-7c3b-9d1a-3f2b4c5d0001",
    workflow_id: null,
    workflow_ref_id: "0191f2f0-7a5e-7c3b-9d1a-3f2b4c5d0002",
    workflow_name: "流程",
    workflow_revision: 1,
    graph_snapshot: { stages: [], nodes: [], edges: [] },
    intent_markdown: "意图",
    harness_id: null,
    harness_ref_id: "0191f2f0-7a5e-7c3b-9d1a-3f2b4c5d0003",
    harness_name: "节点",
    client_id: "client-1",
    instance_id: "0191f2f0-7a5e-7c3b-9d1a-3f2b4c5d0004",
    workspace_path: "/work",
    task_space_path: "/workspace",
    auto_confirm: false,
    state: "done",
    outcome: "succeeded",
    queued_at: null,
    answered_at: null,
    continuation_at: null,
    current_node_id: "n1",
    final_message: null,
    error: null,
    archive_state: "none",
    hidden: false,
    started_at: at(0),
    finished_at: at(10_000),
    created_at: at(0),
    updated_at: at(10_000),
    created_by: "tester",
    ...overrides,
  };
}

function makeNode(overrides: Partial<RunNodeRow> = {}): RunNodeRow {
  return {
    run_id: "0191f2f0-7a5e-7c3b-9d1a-3f2b4c5d0001",
    node_id: "n1",
    visit: 1,
    node_type: "agent",
    expert_id: null,
    expert_name: null,
    state: "succeeded",
    interrupt_kind: null,
    resume_count: 0,
    resume_prompt: null,
    task_id: null,
    session_id: null,
    verdict: null,
    enter_reason: null,
    message: null,
    error: null,
    dispatched_at: null,
    finished_at: null,
    created_at: at(0),
    pending_answer: null,
    ...overrides,
  };
}

function makeTask(overrides: Partial<RunTimingTaskRow> = {}): RunTimingTaskRow {
  return {
    id: "0191f2f0-7a5e-7c3b-9d1a-3f2b4c5d0100",
    run_id: "0191f2f0-7a5e-7c3b-9d1a-3f2b4c5d0001",
    node_id: "n1",
    state: "done",
    attempt: 1,
    created_at: at(0),
    finished_at: at(1_000),
    answered_at: null,
    ...overrides,
  };
}

function makeAttempt(overrides: Partial<RunTimingAttemptRow> = {}): RunTimingAttemptRow {
  return {
    task_id: "0191f2f0-7a5e-7c3b-9d1a-3f2b4c5d0100",
    attempt: 1,
    dispatched_at: at(100),
    settled_at: at(900),
    ...overrides,
  };
}

describe("run timing 纯函数派生", () => {
  test("终态成功：总耗时、智能体累计、其余等待为差额", () => {
    const result = computeRunTiming({
      run: makeRun({ created_at: at(0), finished_at: at(10_000) }),
      nodes: [
        makeNode({
          node_id: "n1",
          state: "succeeded",
          task_id: "t1",
          dispatched_at: at(100),
          finished_at: at(3_000),
        }),
        makeNode({
          node_id: "n2",
          state: "succeeded",
          task_id: "t2",
          dispatched_at: at(3_500),
          finished_at: at(10_000),
        }),
      ],
      tasks: [
        makeTask({ id: "t1", node_id: "n1", created_at: at(100), finished_at: at(3_000) }),
        makeTask({ id: "t2", node_id: "n2", created_at: at(3_500), finished_at: at(10_000) }),
      ],
      attempts: [
        makeAttempt({ task_id: "t1", dispatched_at: at(200), settled_at: at(2_800) }),
        makeAttempt({ task_id: "t2", dispatched_at: at(4_000), settled_at: at(9_800) }),
      ],
      now: nowAt(20_000),
    });
    expect(result).toEqual({
      durationMs: 10_000,
      agentRunMs: 2_600 + 5_800,
      humanWaitMs: 0,
      otherWaitMs: 1_600,
    });
  });

  test("进行中按 now 动态计算；倒挂区间与总耗时下限 0", () => {
    const input = {
      run: makeRun({ state: "running", outcome: null, finished_at: null, created_at: at(100) }),
      nodes: [
        makeNode({
          node_id: "n1",
          state: "dispatched",
          task_id: "t1",
          dispatched_at: at(100),
        }),
      ],
      tasks: [makeTask({ id: "t1", state: "dispatched", created_at: at(100), finished_at: null })],
      attempts: [makeAttempt({ task_id: "t1", dispatched_at: at(500), settled_at: null })],
    };
    const early = computeRunTiming({ ...input, now: nowAt(1_500) });
    expect(early).toMatchObject({ durationMs: 1_400, agentRunMs: 1_000, humanWaitMs: 0 });
    expect(early.otherWaitMs).toBe(400);
    const later = computeRunTiming({ ...input, now: nowAt(3_500) });
    expect(later).toMatchObject({ durationMs: 3_400, agentRunMs: 3_000, humanWaitMs: 0 });
    expect(later.otherWaitMs).toBe(400);

    const inverted = computeRunTiming({
      run: makeRun({ created_at: at(5_000), finished_at: at(1_000) }),
      nodes: [makeNode({ state: "succeeded", task_id: "t1" })],
      tasks: [makeTask({ id: "t1", finished_at: at(900) })],
      attempts: [makeAttempt({ dispatched_at: at(800), settled_at: at(500) })],
      now: nowAt(9_000),
    });
    expect(inverted.durationMs).toBe(0);
    expect(inverted.agentRunMs).toBe(0);
    expect(inverted.otherWaitMs).toBe(0);
  });

  test("confirm 节点等待：进行中/已决策、auto_confirm 不计、忽略预建 queued 行", () => {
    const startNodes = [
      makeNode({
        node_id: "n1",
        node_type: "start",
        state: "succeeded",
        task_id: "t0",
        created_at: at(0),
        dispatched_at: at(100),
        finished_at: at(1_000),
      }),
      makeNode({
        node_id: "n2",
        node_type: "confirm",
        state: "waiting_confirm",
        created_at: at(1_000),
        finished_at: null,
      }),
      makeNode({
        node_id: "n2",
        node_type: "confirm",
        visit: 2,
        state: "queued",
        created_at: at(500),
        finished_at: null,
      }),
    ];
    const startTasks = [makeTask({ id: "t0", node_id: "n1", finished_at: at(1_000) })];
    const startAttempts = [
      makeAttempt({ task_id: "t0", dispatched_at: at(100), settled_at: at(900) }),
    ];
    const waiting = computeRunTiming({
      run: makeRun({ state: "waiting_confirm", outcome: null, finished_at: null, created_at: at(0) }),
      nodes: startNodes,
      tasks: startTasks,
      attempts: startAttempts,
      now: nowAt(5_000),
    });
    expect(waiting).toEqual({
      durationMs: 5_000,
      agentRunMs: 800,
      humanWaitMs: 4_000,
      otherWaitMs: 200,
    });

    const decided = computeRunTiming({
      run: makeRun({ created_at: at(0), finished_at: at(9_000) }),
      nodes: [
        startNodes[0]!,
        makeNode({
          node_id: "n2",
          node_type: "confirm",
          state: "succeeded",
          created_at: at(1_000),
          finished_at: at(6_000),
        }),
        startNodes[2]!,
      ],
      tasks: startTasks,
      attempts: startAttempts,
      now: nowAt(12_000),
    });
    expect(decided.humanWaitMs).toBe(5_000);

    const auto = computeRunTiming({
      run: makeRun({ auto_confirm: true, created_at: at(0), finished_at: at(9_000) }),
      nodes: [
        makeNode({
          node_id: "n2",
          node_type: "confirm",
          state: "succeeded",
          created_at: at(1_000),
          finished_at: at(6_000),
        }),
      ],
      tasks: [],
      attempts: [],
      now: nowAt(12_000),
    });
    expect(auto.humanWaitMs).toBe(0);
  });

  test("confirm 回退重入：wait_start 用其它已完成节点的最晚 finished_at 修正，不被预建 created_at 提前", () => {
    const result = computeRunTiming({
      run: makeRun({ created_at: at(0), finished_at: at(20_000) }),
      nodes: [
        makeNode({ node_id: "n1", state: "succeeded", finished_at: at(1_000) }),
        makeNode({
          node_id: "n2",
          visit: 2,
          state: "succeeded",
          created_at: at(5_000),
          finished_at: at(12_000),
        }),
        makeNode({
          node_id: "n3",
          node_type: "confirm",
          visit: 1,
          state: "rejected",
          created_at: at(12_000),
          finished_at: at(14_000),
        }),
        // 预建 visit 2：created_at 早于实际到达（实际到达 = n2 visit2 finished_at 12_000）
        makeNode({
          node_id: "n3",
          node_type: "confirm",
          visit: 2,
          state: "succeeded",
          created_at: at(14_000),
          finished_at: at(17_000),
        }),
      ],
      tasks: [],
      attempts: [],
      now: nowAt(30_000),
    });
    // n3 v1: 12_000→14_000 = 2_000；n3 v2: max(14_000, n2 v2 12_000)=14_000 → 17_000 = 3_000。
    expect(result.humanWaitMs).toBe(5_000);
  });

  test("执行中确认点：等待中/决策后新 task.answered_at 还原/多轮不重复/取消等待", () => {
    const baseTasks = [
      makeTask({
        id: "t1",
        node_id: "n2",
        finished_at: at(3_000),
        created_at: at(1_000),
      }),
    ];
    const waiting = computeRunTiming({
      run: makeRun({ state: "waiting_confirm", outcome: null, finished_at: null, created_at: at(0) }),
      nodes: [
        makeNode({
          node_id: "n2",
          state: "waiting_confirm",
          task_id: "t1",
          created_at: at(1_000),
          dispatched_at: at(1_000),
          finished_at: null,
        }),
      ],
      tasks: baseTasks,
      attempts: [makeAttempt({ task_id: "t1", dispatched_at: at(1_200), settled_at: at(3_000) })],
      now: nowAt(8_000),
    });
    expect(waiting).toEqual({
      durationMs: 8_000,
      agentRunMs: 1_800,
      humanWaitMs: 5_000,
      otherWaitMs: 1_200,
    });

    const decided = computeRunTiming({
      run: makeRun({ state: "running", outcome: null, finished_at: null, created_at: at(0) }),
      nodes: [
        makeNode({
          node_id: "n2",
          state: "dispatched",
          task_id: "t2",
          created_at: at(1_000),
          dispatched_at: at(6_000),
          finished_at: null,
        }),
      ],
      tasks: [
        baseTasks[0]!,
        makeTask({
          id: "t2",
          node_id: "n2",
          state: "dispatched",
          created_at: at(6_000),
          finished_at: null,
          answered_at: at(6_000),
        }),
      ],
      attempts: [
        makeAttempt({ task_id: "t1", dispatched_at: at(1_200), settled_at: at(3_000) }),
        makeAttempt({ task_id: "t2", dispatched_at: at(7_000), settled_at: null }),
      ],
      now: nowAt(9_000),
    });
    // wait1 = 6_000 - 3_000 = 3_000；t2 进行中 2_000；其余 = 9_000 - 4_000 - 3_000 = 2_000。
    expect(decided).toEqual({
      durationMs: 9_000,
      agentRunMs: 1_800 + 2_000,
      humanWaitMs: 3_000,
      otherWaitMs: 2_200,
    });

    const secondRound = computeRunTiming({
      run: makeRun({ state: "waiting_confirm", outcome: null, finished_at: null, created_at: at(0) }),
      nodes: [
        makeNode({
          node_id: "n2",
          state: "waiting_confirm",
          task_id: "t2",
          created_at: at(1_000),
          finished_at: null,
        }),
      ],
      tasks: [
        baseTasks[0]!,
        makeTask({
          id: "t2",
          node_id: "n2",
          created_at: at(6_000),
          finished_at: at(8_000),
          answered_at: at(6_000),
        }),
      ],
      attempts: [
        makeAttempt({ task_id: "t1", dispatched_at: at(1_200), settled_at: at(3_000) }),
        makeAttempt({ task_id: "t2", dispatched_at: at(7_000), settled_at: at(8_000) }),
      ],
      now: nowAt(10_000),
    });
    expect(secondRound.agentRunMs).toBe(1_800 + 1_000);
    expect(secondRound.humanWaitMs).toBe(6_000 - 3_000 + (10_000 - 8_000));

    const cancelled = computeRunTiming({
      run: makeRun({ state: "done", outcome: "cancelled", finished_at: at(9_000), created_at: at(0) }),
      nodes: [
        makeNode({
          node_id: "n2",
          state: "failed",
          error: { code: "cancelled", message: "运行已取消" },
          task_id: "t1",
          created_at: at(1_000),
          finished_at: at(9_000),
        }),
      ],
      tasks: baseTasks,
      attempts: [makeAttempt({ task_id: "t1", dispatched_at: at(1_200), settled_at: at(3_000) })],
      now: nowAt(20_000),
    });
    expect(cancelled.humanWaitMs).toBe(9_000 - 3_000);
    expect(cancelled.durationMs).toBe(9_000);
  });

  test("超时等待继续：等待中、恢复决策后、二次超时等待累计、≥2 次恢复 null", () => {
    const task = (overrides: Partial<RunTimingTaskRow> = {}) =>
      makeTask({
        id: "t1",
        node_id: "n2",
        state: "done",
        attempt: 1,
        created_at: at(1_000),
        finished_at: at(3_000),
        answered_at: null,
        ...overrides,
      });
    const node = (state: string, overrides: Partial<RunNodeRow> = {}) =>
      makeNode({
        node_id: "n2",
        state: state as RunNodeRow["state"],
        task_id: "t1",
        created_at: at(1_000),
        finished_at: null,
        ...overrides,
      });
    const waiting = computeRunTiming({
      run: makeRun({ state: "waiting_resume", outcome: null, finished_at: null, created_at: at(0) }),
      nodes: [node("waiting_resume")],
      tasks: [task()],
      attempts: [makeAttempt({ task_id: "t1", dispatched_at: at(1_200), settled_at: at(3_000) })],
      now: nowAt(6_000),
    });
    expect(waiting.humanWaitMs).toBe(3_000);
    expect(waiting.agentRunMs).toBe(1_800);

    const resumed = computeRunTiming({
      run: makeRun({ state: "running", outcome: null, finished_at: null, created_at: at(0) }),
      nodes: [node("dispatched")],
      tasks: [
        task({
          state: "dispatched",
          attempt: 2,
          finished_at: null,
          answered_at: at(5_000),
        }),
      ],
      attempts: [
        makeAttempt({ task_id: "t1", attempt: 1, dispatched_at: at(1_200), settled_at: at(3_000) }),
        makeAttempt({ task_id: "t1", attempt: 2, dispatched_at: at(6_000), settled_at: null }),
      ],
      now: nowAt(7_000),
    });
    expect(resumed.humanWaitMs).toBe(5_000 - 3_000);
    expect(resumed.agentRunMs).toBe(1_800 + 1_000);

    const secondWaiting = computeRunTiming({
      run: makeRun({ state: "waiting_resume", outcome: null, finished_at: null, created_at: at(0) }),
      nodes: [node("waiting_resume")],
      tasks: [
        task({
          state: "done",
          attempt: 2,
          finished_at: at(9_000),
          answered_at: at(5_000),
        }),
      ],
      attempts: [
        makeAttempt({ task_id: "t1", attempt: 1, dispatched_at: at(1_200), settled_at: at(3_000) }),
        makeAttempt({ task_id: "t1", attempt: 2, dispatched_at: at(6_000), settled_at: at(9_000) }),
      ],
      now: nowAt(11_000),
    });
    expect(secondWaiting.humanWaitMs).toBe((5_000 - 3_000) + (11_000 - 9_000));

    const twiceRecovered = computeRunTiming({
      run: makeRun({ state: "running", outcome: null, finished_at: null, created_at: at(0) }),
      nodes: [node("dispatched")],
      tasks: [
        task({
          state: "dispatched",
          attempt: 3,
          finished_at: null,
          answered_at: at(10_000),
        }),
      ],
      attempts: [
        makeAttempt({ task_id: "t1", attempt: 1, dispatched_at: at(1_200), settled_at: at(3_000) }),
        makeAttempt({ task_id: "t1", attempt: 2, dispatched_at: at(6_000), settled_at: at(9_000) }),
        makeAttempt({ task_id: "t1", attempt: 3, dispatched_at: at(11_000), settled_at: null }),
      ],
      now: nowAt(12_000),
    });
    expect(twiceRecovered.humanWaitMs).toBeNull();
    expect(twiceRecovered.otherWaitMs).toBeNull();
    expect(twiceRecovered.agentRunMs).toBe(1_800 + 3_000 + 1_000);
  });

  test("requeue 未结算 attempt → agentRunMs=null；历史无 task 但节点执行过 → null；无执行证据 → 0", () => {
    const requeued = computeRunTiming({
      run: makeRun({ state: "running", outcome: null, finished_at: null, created_at: at(0) }),
      nodes: [makeNode({ node_id: "n2", state: "dispatched", task_id: "t1" })],
      tasks: [makeTask({ id: "t1", node_id: "n2", state: "queued", attempt: 2, finished_at: null })],
      attempts: [
        makeAttempt({ task_id: "t1", attempt: 1, dispatched_at: at(100), settled_at: null }),
      ],
      now: nowAt(5_000),
    });
    expect(requeued.agentRunMs).toBeNull();
    expect(requeued.otherWaitMs).toBeNull();
    expect(requeued.durationMs).toBe(5_000);
    expect(requeued.humanWaitMs).toBe(0);

    const missingTask = computeRunTiming({
      run: makeRun({ state: "done", finished_at: at(5_000), created_at: at(0) }),
      nodes: [
        makeNode({
          node_id: "n1",
          state: "succeeded",
          task_id: "0191f2f0-7a5e-7c3b-9d1a-3f2b4c5d9999",
          finished_at: at(5_000),
        }),
      ],
      tasks: [],
      attempts: [],
      now: nowAt(10_000),
    });
    expect(missingTask.agentRunMs).toBeNull();
    expect(missingTask.humanWaitMs).toBe(0);
    expect(missingTask.otherWaitMs).toBeNull();

    const noEvidence = computeRunTiming({
      run: makeRun({ state: "queued", outcome: null, finished_at: null, created_at: at(1_000) }),
      nodes: [
        makeNode({
          node_id: "n1",
          state: "queued",
          task_id: null,
          created_at: at(1_000),
        }),
      ],
      tasks: [],
      attempts: [],
      now: nowAt(4_000),
    });
    expect(noEvidence).toEqual({
      durationMs: 3_000,
      agentRunMs: 0,
      humanWaitMs: 0,
      otherWaitMs: 3_000,
    });
  });

  test("决策后等待工作区执行位：确认点 queued 与超时续跑 queued 都截止到 run.answered_at", () => {
    const confirmQueued = computeRunTiming({
      run: makeRun({
        state: "queued",
        outcome: null,
        finished_at: null,
        created_at: at(0),
        queued_at: at(7_000),
        answered_at: at(7_000),
      }),
      nodes: [
        makeNode({
          node_id: "n2",
          state: "queued",
          task_id: "t1",
          pending_answer: { decision: "pass", comment: null },
          created_at: at(1_000),
          finished_at: null,
        }),
      ],
      tasks: [makeTask({ id: "t1", node_id: "n2", finished_at: at(3_000) })],
      attempts: [makeAttempt({ task_id: "t1", dispatched_at: at(1_200), settled_at: at(3_000) })],
      now: nowAt(9_000),
    });
    // 人工等待 3_000→7_000 = 4_000；7_000→9_000 为排队其余等待。
    expect(confirmQueued.humanWaitMs).toBe(4_000);
    expect(confirmQueued.agentRunMs).toBe(1_800);
    expect(confirmQueued.otherWaitMs).toBe(9_000 - 1_800 - 4_000);

    const resumeQueued = computeRunTiming({
      run: makeRun({
        state: "queued",
        outcome: null,
        finished_at: null,
        created_at: at(0),
        answered_at: at(6_000),
      }),
      nodes: [
        makeNode({
          node_id: "n2",
          state: "queued",
          task_id: "t1",
          pending_answer: null,
          created_at: at(1_000),
          finished_at: null,
        }),
      ],
      tasks: [
        makeTask({
          id: "t1",
          node_id: "n2",
          state: "done",
          attempt: 1,
          finished_at: at(3_000),
        }),
      ],
      attempts: [makeAttempt({ task_id: "t1", dispatched_at: at(1_200), settled_at: at(3_000) })],
      now: nowAt(8_000),
    });
    expect(resumeQueued.humanWaitMs).toBe(6_000 - 3_000);
    expect(resumeQueued.agentRunMs).toBe(1_800);
    expect(resumeQueued.otherWaitMs).toBe(8_000 - 1_800 - 3_000);
  });

  test("同一 visit 多 task 且末 task 处于 waiting_resume 时只对当前 task 计进行中等待", () => {
    const result = computeRunTiming({
      run: makeRun({ state: "waiting_resume", outcome: null, finished_at: null, created_at: at(0) }),
      nodes: [
        makeNode({
          node_id: "n2",
          state: "waiting_resume",
          task_id: "t2",
          created_at: at(1_000),
          finished_at: null,
        }),
      ],
      tasks: [
        makeTask({
          id: "t1",
          node_id: "n2",
          finished_at: at(3_000),
          answered_at: at(4_000),
        }),
        makeTask({
          id: "t2",
          node_id: "n2",
          attempt: 1,
          created_at: at(4_000),
          finished_at: at(6_000),
          answered_at: at(4_000),
        }),
      ],
      attempts: [
        makeAttempt({ task_id: "t1", dispatched_at: at(1_200), settled_at: at(3_000) }),
        makeAttempt({ task_id: "t2", dispatched_at: at(4_500), settled_at: at(6_000) }),
      ],
      now: nowAt(9_000),
    });
    // 确认点等待 4_000 - 3_000 = 1_000；t2 超时等待 9_000 - 6_000 = 3_000；合计 4_000。
    expect(result.humanWaitMs).toBe(4_000);
    expect(result.agentRunMs).toBe(1_800 + 1_500);
  });

  test("otherWaitMs 下限 0：数据异常导致 agent+human 超过总耗时时兜底 0，不出现负值", () => {
    const result = computeRunTiming({
      run: makeRun({ created_at: at(0), finished_at: at(1_000) }),
      nodes: [
        makeNode({
          node_id: "n2",
          state: "waiting_confirm",
          task_id: "t1",
          created_at: at(0),
          finished_at: null,
        }),
      ],
      tasks: [makeTask({ id: "t1", node_id: "n2", created_at: at(0), finished_at: at(500) })],
      attempts: [makeAttempt({ task_id: "t1", dispatched_at: at(100), settled_at: at(900) })],
      now: nowAt(5_000),
    });
    // 终态 duration=1_000，agent=800，human=5_000-500=4_500（异常），other=max(0, 1_000-800-4_500)=0。
    expect(result.agentRunMs).toBe(800);
    expect(result.humanWaitMs).toBe(4_500);
    expect(result.otherWaitMs).toBe(0);
  });

  test("外部中断与人工暂停等待继续沿用等待公式；暂停任务未结算期间 humanWaitMs=null", () => {
    const waitingNode = (state: string, interruptKind: string) =>
      makeNode({
        node_id: "n2",
        state: state as RunNodeRow["state"],
        interrupt_kind: interruptKind,
        task_id: "t1",
        created_at: at(1_000),
        finished_at: null,
      });
    const settledTask = () =>
      makeTask({
        id: "t1",
        node_id: "n2",
        state: "done",
        attempt: 1,
        created_at: at(1_000),
        finished_at: at(3_000),
      });
    for (const interruptKind of ["external", "manual_pause"] as const) {
      const waiting = computeRunTiming({
        run: makeRun({ state: "waiting_resume", outcome: null, finished_at: null, created_at: at(0) }),
        nodes: [waitingNode("waiting_resume", interruptKind)],
        tasks: [settledTask()],
        attempts: [makeAttempt({ task_id: "t1", dispatched_at: at(1_200), settled_at: at(3_000) })],
        now: nowAt(6_000),
      });
      expect(waiting.humanWaitMs, interruptKind).toBe(3_000);
      expect(waiting.agentRunMs, interruptKind).toBe(1_800);
      expect(waiting.otherWaitMs, interruptKind).toBe(6_000 - 1_800 - 3_000);
    }

    // 暂停已派发但任务尚未结算：没有 settled_at 证据 → humanWaitMs/otherWaitMs 为 null。
    const unsettled = computeRunTiming({
      run: makeRun({ state: "waiting_resume", outcome: null, finished_at: null, created_at: at(0) }),
      nodes: [waitingNode("waiting_resume", "manual_pause")],
      tasks: [
        makeTask({
          id: "t1",
          node_id: "n2",
          state: "dispatched",
          attempt: 1,
          created_at: at(1_000),
          finished_at: null,
        }),
      ],
      attempts: [makeAttempt({ task_id: "t1", dispatched_at: at(1_200), settled_at: null })],
      now: nowAt(6_000),
    });
    expect(unsettled.humanWaitMs).toBeNull();
    expect(unsettled.otherWaitMs).toBeNull();
    expect(unsettled.agentRunMs).toBe(4_800);
  });
});
