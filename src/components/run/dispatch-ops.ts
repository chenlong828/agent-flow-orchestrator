import { NotFoundError, ValidationError } from "../../core/kernel/index.ts";
import type { WorkflowNode } from "../workflow/index.ts";
import type { RunCore } from "./core.ts";
import { startNode } from "./graph-checks.ts";
import { resolveEntry, resolveReentrySession } from "./entry.ts";
import { composeNodePrompt, type PromptConfirmation, type PromptEntry, type PromptExpert } from "./prompt.ts";
import { confirmationForNode, signalForNode } from "./signals.ts";
import type { RunNodeRow, RunRow } from "./types.ts";

export type DispatchOptions = {
  resumeSessionId?: string;
  confirmation?: PromptConfirmation;
};

export type DispatchOps = {
  dispatch(run: RunRow, node: WorkflowNode, row: RunNodeRow, options?: DispatchOptions): Promise<void>;
  readExpertOrInvalid(
    nodeId: string,
    expertId: string,
  ): Promise<Awaited<ReturnType<RunCore["deps"]["expertRead"]["get"]>>>;
};

/** 回退重跑缺少上一轮 session：不变量破坏，节点与 run 直接失败，不新建 session。 */
async function failMissingSession(
  core: RunCore,
  run: RunRow,
  node: WorkflowNode,
  row: RunNodeRow,
): Promise<void> {
  const { deps, store } = core;
  const message = `节点 ${node.id} 回退重跑缺少上一轮 session`;
  const error = { code: "session_missing", message };
  await deps.db.transaction((tx) =>
    store.settleNode(tx, {
      runId: run.id,
      nodeId: node.id,
      visit: row.visit,
      state: "failed",
      verdict: null,
      message,
      error,
      sessionId: null,
      now: deps.clock.now(),
    }),
  );
  await core.finish(run.id, "failed", error, null);
}

/** 组装派发 prompt：初始资料、进入原因、首节点诉求与人工确认都只在这一处拼接。 */
async function composeDispatchPrompt(
  core: RunCore,
  run: RunRow,
  node: WorkflowNode,
  expert: PromptExpert & { skillIds: readonly string[] },
  extras: { entry?: PromptEntry; confirmation?: PromptConfirmation },
): Promise<string> {
  const { deps, store } = core;
  const initialInputs = await store.listBoundInputs(deps.db, run.id);
  const start = startNode(core.graphFor(run));
  return composeNodePrompt({
    node,
    expert,
    taskSpacePath: run.task_space_path,
    hasSkills: expert.skillIds.length > 0,
    ...(initialInputs.length === 0
      ? {}
      : {
          inputs: initialInputs.map((item) => ({
            name: item.name,
            mediaType: item.media_type,
            sizeBytes: Number(item.size_bytes),
          })),
        }),
    ...(extras.entry === undefined ? {} : { entry: extras.entry }),
    ...(start?.id === node.id ? { intentMarkdown: run.intent_markdown } : {}),
    ...(extras.confirmation === undefined ? {} : { confirmation: extras.confirmation }),
  });
}

/** 派发原语：组装 prompt、入队并回填 taskId；专家缺失按启动校验错误处理。 */
async function dispatchNode(
  core: RunCore,
  run: RunRow,
  node: WorkflowNode,
  row: RunNodeRow,
  options: DispatchOptions = {},
): Promise<void> {
  const { deps, store, graphFor } = core;
  if (node.expertId === null) {
    throw new ValidationError(`graph.nodes.${node.id}.expertId`, "执行节点必须绑定专家");
  }
  const expert = await deps.expertRead.get(node.expertId);
  const entry = await resolveEntry(store, deps.db, graphFor(run), run, row);
  // 回退重跑续跑该节点上一轮的 session；不存在属于不变量破坏，直接让 run 失败。
  const resumeSessionId =
    options.resumeSessionId ?? (await resolveReentrySession(store, deps.db, run, row)) ?? undefined;
  if (entry !== undefined && resumeSessionId === undefined) {
    await failMissingSession(core, run, node, row);
    return;
  }
  const prompt = await composeDispatchPrompt(core, run, node, expert, {
    ...(entry === undefined ? {} : { entry }),
    ...(options.confirmation === undefined ? {} : { confirmation: options.confirmation }),
  });
  const resultSignal = signalForNode(node.type);
  const confirmationSignal = confirmationForNode(node.type);
  const now = deps.clock.now();
  let clientId: string | undefined;
  // 任务行与 run_node.task_id 必须同一次提交：否则被唤醒的 poll 可能读到尚无 task_id 的节点，
  // 导致下发的任务缺 runId（观测面与运行文件面都依赖它）。
  await deps.db.transaction(async (tx) => {
    const enqueued = await deps.scheduler.enqueue(
      {
        tasks: [
          {
            instanceId: run.instance_id,
            nodeId: node.id,
            prompt,
            taskSpacePath: run.task_space_path,
            timeoutMs: deps.defaultTimeoutMs,
            skillIds: expert.skillIds,
            ...(resultSignal === undefined ? {} : { resultSignal }),
            ...(confirmationSignal === undefined ? {} : { confirmation: confirmationSignal }),
            ...(resumeSessionId === undefined ? {} : { resumeSessionId }),
          },
        ],
      },
      { tx },
    );
    const firstTaskId = enqueued.taskIds[0];
    if (firstTaskId === undefined) {
      throw new ValidationError("taskIds", "调度器未返回任务 ID");
    }
    clientId = enqueued.clientIds[0];
    await store.setNodeDispatched(tx, {
      runId: run.id,
      nodeId: node.id,
      visit: row.visit,
      taskId: firstTaskId,
      now,
    });
    await store.setRunProgress(tx, run.id, { state: "running", currentNodeId: node.id, now });
  });
  if (clientId !== undefined) deps.scheduler.notifyClient(clientId);
}

async function readExpertOrInvalid(
  core: RunCore,
  nodeId: string,
  expertId: string,
): Promise<Awaited<ReturnType<RunCore["deps"]["expertRead"]["get"]>>> {
  try {
    return await core.deps.expertRead.get(expertId);
  } catch (error) {
    if (error instanceof NotFoundError) {
      throw new ValidationError(`graph.nodes.${nodeId}.expertId`, "专家不存在");
    }
    throw error;
  }
}

export function createDispatchOps(core: RunCore): DispatchOps {
  return {
    dispatch: (run, node, row, options) => dispatchNode(core, run, node, row, options),
    readExpertOrInvalid: (nodeId, expertId) => readExpertOrInvalid(core, nodeId, expertId),
  };
}
