import { NotFoundError } from "../../core/kernel/index.ts";
import type { RunInterruptKind } from "../scheduler/index.ts";
import type { WorkflowNode } from "../workflow/index.ts";
import type { RunCore } from "./core.ts";
import type { ErrorView } from "./internal.ts";
import type { EnterReason, RunNodeRow, RunRow } from "./types.ts";

export type NodeOps = {
  createNode(
    run: RunRow,
    node: WorkflowNode,
    state: "queued" | "waiting_confirm",
    enterReason?: EnterReason | null,
  ): Promise<RunNodeRow | null>;
  setNodeWaitingConfirm(
    run: RunRow,
    node: WorkflowNode,
    row: RunNodeRow,
    input: {
      verdict: Record<string, unknown> | null;
      message: string;
      sessionId?: string;
    },
  ): Promise<void>;
  setNodeWaitingResume(
    run: RunRow,
    node: WorkflowNode,
    row: RunNodeRow,
    input: {
      message: string;
      error: { code: string; message: string };
      sessionId?: string;
      interruptKind: RunInterruptKind;
    },
  ): Promise<void>;
  settleNode(
    run: RunRow,
    node: WorkflowNode,
    row: RunNodeRow,
    input: {
      state: "succeeded" | "rejected" | "failed";
      verdict?: Record<string, unknown> | null;
      message: string;
      error?: ErrorView;
      /** 任务结果里的 sessionId；非任务结算路径不传。 */
      sessionId?: string;
    },
  ): Promise<void>;
};

type SettleInput = {
  state: "succeeded" | "rejected" | "failed";
  verdict?: Record<string, unknown> | null;
  message: string;
  error?: ErrorView;
  sessionId?: string;
};

async function writeSettle(
  core: RunCore,
  run: RunRow,
  node: WorkflowNode,
  row: RunNodeRow,
  input: SettleInput,
): Promise<void> {
  const { deps, store } = core;
  const now = deps.clock.now();
  await deps.db.transaction((tx) =>
    store.settleNode(tx, {
      runId: run.id,
      nodeId: node.id,
      visit: row.visit,
      state: input.state,
      verdict: input.verdict ?? null,
      message: input.message,
      error: input.error ?? null,
      sessionId: input.sessionId ?? null,
      now,
    }),
  );
}

async function writeWaitingConfirm(
  core: RunCore,
  run: RunRow,
  node: WorkflowNode,
  row: RunNodeRow,
  input: { verdict: Record<string, unknown> | null; message: string; sessionId?: string },
): Promise<void> {
  const { deps, store } = core;
  const now = deps.clock.now();
  await deps.db.transaction(async (tx) => {
    await store.setNodeWaitingConfirm(tx, {
      runId: run.id,
      nodeId: node.id,
      visit: row.visit,
      verdict: input.verdict,
      message: input.message,
      sessionId: input.sessionId ?? null,
      now,
    });
    await store.setRunProgress(tx, run.id, {
      state: "waiting_confirm",
      currentNodeId: node.id,
      now,
    });
  });
}

async function writeWaitingResume(
  core: RunCore,
  run: RunRow,
  node: WorkflowNode,
  row: RunNodeRow,
  input: {
    message: string;
    error: { code: string; message: string };
    sessionId?: string;
    interruptKind: RunInterruptKind;
  },
): Promise<void> {
  const { deps, store } = core;
  const now = deps.clock.now();
  await deps.db.transaction(async (tx) => {
    await store.setNodeWaitingResume(tx, {
      runId: run.id,
      nodeId: node.id,
      visit: row.visit,
      message: input.message,
      error: input.error,
      sessionId: input.sessionId ?? null,
      interruptKind: input.interruptKind,
      now,
    });
    await store.setRunProgress(tx, run.id, {
      state: "waiting_resume",
      currentNodeId: node.id,
      now,
    });
  });
}

/** 节点行原语：建行与结算。 */
export function createNodeOps(core: RunCore): NodeOps {
  const { deps, store } = core;

  async function createNode(
    run: RunRow,
    node: WorkflowNode,
    state: "queued" | "waiting_confirm",
    enterReason?: EnterReason | null,
  ): Promise<RunNodeRow | null> {
    const visit = (await store.maxVisit(deps.db, run.id, node.id)) + 1;
    const now = deps.clock.now();
    const expertName =
      node.expertId === null ? null : (await deps.expertRead.get(node.expertId)).name;
    await deps.db.transaction(async (tx) => {
      await store.insertNode(tx, {
        runId: run.id,
        nodeId: node.id,
        visit,
        nodeType: node.type,
        expertId: node.expertId,
        expertName,
        state,
        ...(enterReason === undefined || enterReason === null ? {} : { enterReason }),
        now,
      });
      await store.setCurrentNode(tx, run.id, node.id, now);
      if (state === "waiting_confirm") {
        await store.setRunProgress(tx, run.id, {
          state: "waiting_confirm",
          currentNodeId: node.id,
          now,
        });
      }
    });
    const row = await store.findNode(deps.db, run.id, node.id, visit);
    if (row === null) throw new NotFoundError("run_node", `${run.id}/${node.id}/${visit}`);
    return row;
  }

  async function setNodeWaitingConfirm(
    run: RunRow,
    node: WorkflowNode,
    row: RunNodeRow,
    input: {
      verdict: Record<string, unknown> | null;
      message: string;
      sessionId?: string;
    },
  ): Promise<void> {
    await writeWaitingConfirm(core, run, node, row, input);
  }

  async function setNodeWaitingResume(
    run: RunRow,
    node: WorkflowNode,
    row: RunNodeRow,
    input: {
      message: string;
      error: { code: string; message: string };
      sessionId?: string;
      interruptKind: RunInterruptKind;
    },
  ): Promise<void> {
    await writeWaitingResume(core, run, node, row, input);
  }

  async function settleNode(
    run: RunRow,
    node: WorkflowNode,
    row: RunNodeRow,
    input: SettleInput,
  ): Promise<void> {
    await writeSettle(core, run, node, row, input);
  }

  return { createNode, setNodeWaitingConfirm, setNodeWaitingResume, settleNode };
}
