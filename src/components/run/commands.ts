import {
  InvalidStateError,
  NotFoundError,
  PayloadTooLargeError,
  TaskNotFoundError,
  ValidationError,
} from "../../core/kernel/index.ts";
import { isForeignKeyViolation, violationConstraint } from "../../core/platform/index.ts";
import type {
  DecideInput,
  ResumeNodeInput,
  RunDetail,
  RunInterruptKind,
  RunStopMode,
  RunInputStaged,
  RunInputUpload,
  RunNodeRow,
  RunRow,
  RunState,
  RunVisibilityPatch,
  RunVisibilityResult,
  StartRun,
} from "./types.ts";
import { advanceToReady } from "./advance.ts";
import { assertRunnableGraph, nodeById, startNode } from "./graph-checks.ts";
import type { RunRuntime } from "./runtime.ts";
import { confirmationFromVerdict } from "./signals.ts";
import { markRunReady, scheduleInstance } from "./run-queue.ts";
import {
  RUN_INTERRUPT_KINDS,
  isResumableExternalError,
  isResumableTaskError,
  isResumableTimeoutError,
} from "../scheduler/index.ts";
import type { WorkflowNode } from "../workflow/index.ts";
import { ensureAbsolutePath, normalizeResumePromptInput, taskSpaceFor } from "./validate.ts";
import { ensureInputId, isImageMediaType } from "./inputs.ts";

type CommandsDeps = {
  get(runId: string): Promise<RunDetail>;
};

type DecisionPhase = "already" | "waiting";

type TaskInspectSnapshot = Awaited<ReturnType<RunRuntime["deps"]["scheduler"]["inspect"]>>;

/** 任务重开资格与调度器 reopen SQL 同源：超时类/外部码失败，或人工暂停的 cancelled。 */
function canResumeSnapshot(snapshot: TaskInspectSnapshot): boolean {
  if (snapshot.state !== "done") return false;
  if (snapshot.outcome === "failed") return isResumableTaskError(snapshot.error);
  return snapshot.outcome === "cancelled" && snapshot.paused === true;
}

async function assertRunnableExperts(runtime: RunRuntime, graph: ReturnType<RunRuntime["graphFor"]>): Promise<void> {
  for (const node of graph.nodes) {
    if (node.expertId === null) continue;
    const expert = await runtime.readExpertOrInvalid(node.id, node.expertId);
    if (!expert.enabled) {
      throw new ValidationError(`graph.nodes.${node.id}.expertId`, "专家已停用");
    }
  }
}

async function resolveInstance(runtime: RunRuntime, clientId: string, workspacePath: string) {
  const existing = await runtime.deps.instance.getByBinding(clientId, workspacePath);
  if (existing !== null && existing.state === "retired") {
    throw new ValidationError("workspacePath", "实例已回收");
  }
  return (
    existing ??
    (await runtime.deps.instance.enroll({
      instanceId: runtime.deps.ids.next(),
      clientId,
      workspacePath,
    }))
  );
}

const MAX_INTENT_BYTES = 262144;

function ensureIntent(intentMarkdown: string): void {
  if (intentMarkdown.trim() === "") {
    throw new ValidationError("intentMarkdown", "必须是非空字符串");
  }
  if (new TextEncoder().encode(intentMarkdown).byteLength > MAX_INTENT_BYTES) {
    throw new ValidationError("intentMarkdown", `不能超过 ${MAX_INTENT_BYTES} 字节`);
  }
}

async function resolveStartInputs(
  runtime: RunRuntime,
  clientId: string,
  inputs: { inputId: string }[] | undefined,
): Promise<{ inputId: string }[]> {
  const refs = (inputs ?? []).map((ref, index) => ({
    inputId: ensureInputId(ref.inputId, `inputs[${index}].inputId`),
  }));
  if (refs.length > runtime.deps.maxInputFiles) {
    throw new PayloadTooLargeError("run_input_count", runtime.deps.maxInputFiles, refs.length);
  }
  if (new Set(refs.map((ref) => ref.inputId)).size !== refs.length) {
    throw new ValidationError("inputs", "inputId 不能重复");
  }
  if (refs.length > 0) {
    // 读取引用暂存行判断是否需要附件能力；缺失行不触发附件检查，交由 bindForStart 事务内返回既有 400。
    const rows = [];
    for (const ref of refs) {
      rows.push(await runtime.store.findInput(runtime.deps.db, ref.inputId));
    }
    const hasAttachment = rows.some(
      (row) => row !== null && !isImageMediaType(row.media_type),
    );
    await runtime.ensureClientSupports(clientId, hasAttachment);
  }
  return refs;
}

/** 同一秒内重复启动时追加 `-2`、`-3`；路径一旦写入 run 即冻结。 */
async function resolveTaskSpacePath(
  runtime: RunRuntime,
  workspacePath: string,
  now: Date,
): Promise<string> {
  for (let suffix = 1; suffix <= 100; suffix += 1) {
    const candidate = taskSpaceFor(workspacePath, now, suffix === 1 ? undefined : suffix);
    const taken = await runtime.deps.db.one<{ found: number }>(
      "select 1 as found from workflow_run where task_space_path = $1 limit 1",
      [candidate],
    );
    if (taken === null) return candidate;
  }
  throw new ValidationError("workspacePath", "同一秒内启动次数过多，请稍后重试");
}

async function start(input: StartRun, runtime: RunRuntime, deps: CommandsDeps): Promise<RunDetail> {
  ensureIntent(input.intentMarkdown);
  const workflow = await runtime.deps.workflowRead.get(input.workflowId);
  const graph = workflow.graph;
  assertRunnableGraph(graph);
  await assertRunnableExperts(runtime, graph);
  const harness = await runtime.deps.harnessRead.get(input.harnessId);
  const clientId = harness.clientId;
  if (clientId === null) throw new ValidationError("harnessId", "节点未绑定客户端");
  if (!harness.enabled) throw new ValidationError("harnessId", "节点已停用");
  const inputRefs = await resolveStartInputs(runtime, clientId, input.inputs);
  const workspacePath = ensureAbsolutePath("workspacePath", input.workspacePath);
  const instance = await resolveInstance(runtime, clientId, workspacePath);
  const runId = runtime.deps.ids.next();
  const startNodeValue = startNode(graph);
  if (startNodeValue === null) throw new ValidationError("graph.nodes", "缺少开始节点");
  const startExpert =
    startNodeValue.expertId === null
      ? null
      : await runtime.readExpertOrInvalid(startNodeValue.id, startNodeValue.expertId);
  const now = runtime.deps.clock.now();
  const taskSpacePath = await resolveTaskSpacePath(runtime, workspacePath, now);
  try {
    await runtime.deps.db.transaction(async (tx) => {
      await runtime.store.insertRun(tx, {
        id: runId,
        workflowId: input.workflowId,
        workflowName: workflow.name,
        workflowRevision: workflow.revision,
        graphSnapshot: graph,
        intentMarkdown: input.intentMarkdown,
        harnessId: input.harnessId,
        harnessName: harness.name,
        clientId,
        instanceId: instance.instanceId,
        workspacePath,
        taskSpacePath,
        autoConfirm: input.autoConfirm ?? false,
        now,
        actor: input.actor ?? null,
      });
      await runtime.store.insertNode(tx, {
        runId,
        nodeId: startNodeValue.id,
        visit: 1,
        nodeType: startNodeValue.type,
        expertId: startNodeValue.expertId,
        expertName: startExpert?.name ?? null,
        state: "queued",
        now,
      });
      await runtime.store.setCurrentNode(tx, runId, startNodeValue.id, now);
      await runtime.bindForStart(tx, runId, inputRefs, now);
    });
  } catch (error) {
    // 启动窗口内工作流/Harness 被并发删除：外键兜底，映射为 404 而不是 500。
    if (isForeignKeyViolation(error)) {
      const constraint = violationConstraint(error);
      if (constraint === "workflow_run_workflow_id_fkey") {
        throw new NotFoundError("工作流", input.workflowId);
      }
      if (constraint === "workflow_run_harness_id_fkey") {
        throw new NotFoundError("Harness", input.harnessId);
      }
    }
    throw error;
  }
  await scheduleInstance(runtime, instance.instanceId);
  return deps.get(runId);
}

function decisionPhase(row: RunNodeRow, decision: "pass" | "reject"): DecisionPhase {
  if (row.state === "succeeded" && decision === "pass") return "already";
  if (row.state === "rejected" && decision === "reject") return "already";
  if (row.state !== "waiting_confirm") throw new InvalidStateError("节点不在 waiting_confirm");
  return "waiting";
}

async function queueConfirmationPoint(
  runtime: RunRuntime,
  run: RunRow,
  row: RunNodeRow,
  input: DecideInput,
  now: Date,
): Promise<void> {
  if (row.session_id === null || row.session_id === "") {
    throw new InvalidStateError("确认点缺少 session，无法续跑");
  }
  await runtime.deps.db.transaction(async (tx) => {
    await runtime.store.setNodeQueuedForAnswer(tx, {
      runId: run.id,
      nodeId: row.node_id,
      visit: row.visit,
      pendingAnswer: { decision: input.decision, comment: input.comment },
      now,
    });
    await runtime.store.setRunQueued(tx, run.id, {
      currentNodeId: row.node_id,
      queuedAt: now,
      answeredAt: now,
      continuationAt: null,
      now,
    });
  });
}

async function applyConfirmNodeDecision(
  runtime: RunRuntime,
  run: RunRow,
  row: RunNodeRow,
  node: WorkflowNode,
  input: DecideInput,
): Promise<void> {
  if (input.decision === "pass") {
    await runtime.settleNode(run, node, row, { state: "succeeded", message: input.comment ?? "" });
  } else {
    await runtime.settleNode(run, node, row, {
      state: "rejected",
      message: input.comment ?? "",
      verdict: input.comment === null ? null : { decision: "reject", comment: input.comment },
    });
  }
  const outcome = await advanceToReady(runtime, run.id);
  if (outcome === "ready") {
    await markRunReady(runtime, run.id, { answeredAt: runtime.deps.clock.now() });
  }
}

async function decideLocked(
  input: DecideInput,
  runtime: RunRuntime,
  deps: CommandsDeps,
): Promise<RunDetail> {
  const run = await runtime.loadRun(input.runId);
  if (run.state === "done") throw new InvalidStateError("run 已结束");
  const row = await runtime.store.findNode(runtime.deps.db, run.id, input.nodeId);
  if (row === null) throw new NotFoundError("run_node", `${run.id}/${input.nodeId}`);
  if (decisionPhase(row, input.decision) === "already") return deps.get(run.id);
  const node = nodeById(runtime.graphFor(run), row.node_id);
  if (node === null) throw new NotFoundError("节点", row.node_id);
  const now = runtime.deps.clock.now();
  if (confirmationFromVerdict(row.verdict) !== null) {
    await queueConfirmationPoint(runtime, run, row, input, now);
  } else {
    await applyConfirmNodeDecision(runtime, run, row, node, input);
  }
  await scheduleInstance(runtime, run.instance_id);
  return deps.get(run.id);
}

async function decide(
  input: DecideInput,
  runtime: RunRuntime,
  deps: CommandsDeps,
): Promise<RunDetail> {
  return runtime.withLock(input.runId, () => decideLocked(input, runtime, deps));
}

/** 人工续跑状态分类：已排队/已派发视为幂等完成；其余非 waiting_resume 非法。 */
function resumePhase(run: RunRow, row: RunNodeRow): "already" | "waiting" {
  if (row.state === "dispatched") return "already";
  if (
    row.state === "queued"
    && run.state === "queued"
    && row.task_id !== null
    && row.pending_answer === null
  ) {
    return "already";
  }
  if (row.state !== "waiting_resume" || run.state !== "waiting_resume") {
    throw new InvalidStateError("node_not_waiting_resume");
  }
  return "waiting";
}

async function assertResumeDispatchable(
  runtime: RunRuntime,
  run: RunRow,
  row: RunNodeRow,
): Promise<void> {
  if (row.task_id === null) throw new InvalidStateError("task_missing");
  const harnessId = run.harness_id;
  if (harnessId === null) throw new InvalidStateError("harness_missing");
  const harness = await runtime.deps.harnessRead.get(harnessId);
  if (!harness.enabled || harness.clientId !== run.client_id) {
    throw new InvalidStateError("instance_not_dispatchable");
  }
  if (!(await runtime.deps.instance.isDispatchable(run.instance_id, run.client_id))) {
    throw new InvalidStateError("instance_not_dispatchable");
  }
  const snapshot = await runtime.deps.scheduler.inspect(row.task_id);
  if (snapshot.clientId !== run.client_id) throw new TaskNotFoundError(row.task_id);
  if (!canResumeSnapshot(snapshot)) throw new InvalidStateError("task_not_resumable");
  const sessionId = row.session_id;
  if (sessionId === null || sessionId === "") throw new InvalidStateError("session_missing");
}

async function queueResume(
  runtime: RunRuntime,
  run: RunRow,
  row: RunNodeRow,
  resumePrompt: string | undefined,
  now: Date,
): Promise<void> {
  await runtime.deps.db.transaction(async (tx) => {
    await runtime.store.setNodeQueuedForResume(tx, {
      runId: run.id,
      nodeId: row.node_id,
      visit: row.visit,
      resumePrompt: resumePrompt ?? null,
      now,
    });
    await runtime.store.setRunQueued(tx, run.id, {
      currentNodeId: row.node_id,
      queuedAt: now,
      answeredAt: now,
      continuationAt: null,
      now,
    });
  });
}

async function resumeLocked(
  input: ResumeNodeInput,
  runtime: RunRuntime,
  deps: CommandsDeps,
): Promise<RunDetail> {
  const run = await runtime.loadRun(input.runId);
  const row = await runtime.store.findNode(runtime.deps.db, run.id, input.nodeId);
  if (row === null) throw new NotFoundError("run_node", `${run.id}/${input.nodeId}`);
  if (resumePhase(run, row) === "already") return deps.get(run.id);
  await assertResumeDispatchable(runtime, run, row);
  const now = runtime.deps.clock.now();
  await queueResume(runtime, run, row, input.prompt, now);
  await scheduleInstance(runtime, run.instance_id);
  return deps.get(run.id);
}

/** 人工续跑：把 done(timeout) 的同一 task 重新排队；获得执行位后再重开 attempt。 */
async function resumeNode(
  input: ResumeNodeInput,
  runtime: RunRuntime,
  deps: CommandsDeps,
): Promise<RunDetail> {
  // 提示词校验先于幂等/状态检查：非法 prompt 在已排队/已派发时也返回 400，且不写任何状态。
  const normalizedPrompt = normalizeResumePromptInput(input.prompt);
  const { prompt: _rawPrompt, ...rest } = input;
  const lockedInput: ResumeNodeInput = {
    ...rest,
    ...(normalizedPrompt === undefined ? {} : { prompt: normalizedPrompt }),
  };
  return runtime.withLock(lockedInput.runId, () => resumeLocked(lockedInput, runtime, deps));
}

function pauseMessage(actor?: string): string {
  const label = actor === undefined ? "" : actor.trim().slice(0, 200);
  return label === "" ? "人工暂停" : `人工暂停（${label}）`;
}

function pauseError(actor?: string): { code: string; message: string } {
  return { code: "manual_pause", message: pauseMessage(actor) };
}

function interruptKindOf(value: unknown): RunInterruptKind | null {
  return typeof value === "string" && (RUN_INTERRUPT_KINDS as readonly string[]).includes(value)
    ? (value as RunInterruptKind)
    : null;
}

function kindFromSnapshot(snapshot: TaskInspectSnapshot): RunInterruptKind {
  if (isResumableTimeoutError(snapshot.error)) return "timeout";
  if (isResumableExternalError(snapshot.error)) return "external";
  if (snapshot.paused || snapshot.error?.code === "manual_pause") return "manual_pause";
  return "timeout";
}

function restoredWaitingError(
  kind: RunInterruptKind,
  snapshot: TaskInspectSnapshot,
  actor?: string,
): { code: string; message: string } {
  if (snapshot.error !== undefined) {
    return { code: snapshot.error.code, message: snapshot.error.message };
  }
  if (kind === "manual_pause") return pauseError(actor);
  return { code: "timeout", message: "执行超时" };
}

type PauseOutcome = { changed: boolean; notifyClientId?: string };

/** 人工暂停状态矩阵（T1 §6.2）：只由 mode="pause" 主动触发，不改他人 run 的 task。 */
async function applyPause(
  runtime: RunRuntime,
  run: RunRow,
  row: RunNodeRow | null,
  node: WorkflowNode | null,
  actor?: string,
): Promise<PauseOutcome> {
  const now = runtime.deps.clock.now();
  if (run.state === "waiting_resume") {
    if (row !== null && row.state === "waiting_resume") return { changed: false };
    throw new InvalidStateError("pause_not_supported");
  }
  if (run.state === "waiting_confirm") {
    if (row !== null && row.state === "waiting_confirm") return { changed: false };
    throw new InvalidStateError("pause_not_supported");
  }
  if (row === null || node === null) throw new InvalidStateError("pause_not_supported");
  if (
    row.state === "dispatched"
    && row.task_id !== null
    && (run.state === "running" || run.state === "queued")
  ) {
    const taskId = row.task_id;
    const error = pauseError(actor);
    await runtime.deps.db.transaction(async (tx) => {
      await runtime.deps.scheduler.pauseTasks([taskId], { tx });
      await runtime.store.setNodeWaitingResume(tx, {
        runId: run.id,
        nodeId: row.node_id,
        visit: row.visit,
        message: error.message,
        error,
        sessionId: null,
        interruptKind: "manual_pause",
        now,
      });
      await runtime.store.setRunProgress(tx, run.id, {
        state: "waiting_resume",
        currentNodeId: row.node_id,
        now,
      });
    });
    return { changed: true, notifyClientId: run.client_id };
  }
  if (run.state === "queued" && row.state === "queued") {
    if (row.task_id === null) throw new InvalidStateError("pause_not_supported");
    if (row.pending_answer !== null) {
      await runtime.deps.db.transaction(async (tx) => {
        await runtime.store.revertNodeToWaitingConfirm(tx, {
          runId: run.id,
          nodeId: row.node_id,
          visit: row.visit,
          now,
        });
        await runtime.store.setRunProgress(tx, run.id, {
          state: "waiting_confirm",
          currentNodeId: row.node_id,
          now,
        });
      });
      return { changed: true };
    }
    const snapshot = await runtime.deps.scheduler.inspect(row.task_id);
    const kind = interruptKindOf(row.interrupt_kind) ?? kindFromSnapshot(snapshot);
    const error = restoredWaitingError(kind, snapshot, actor);
    await runtime.deps.db.transaction(async (tx) => {
      await runtime.store.setNodeWaitingResume(tx, {
        runId: run.id,
        nodeId: row.node_id,
        visit: row.visit,
        message: error.message,
        error,
        sessionId: null,
        interruptKind: kind,
        now,
      });
      await runtime.store.setRunProgress(tx, run.id, {
        state: "waiting_resume",
        currentNodeId: row.node_id,
        now,
      });
    });
    return { changed: true };
  }
  throw new InvalidStateError("pause_not_supported");
}

async function cancel(
  runId: string,
  runtime: RunRuntime,
  deps: CommandsDeps,
  actor?: string,
  mode: RunStopMode = "terminate",
): Promise<RunDetail> {
  if (mode !== "pause" && mode !== "terminate") {
    throw new ValidationError("mode", "必须是 pause 或 terminate");
  }
  await runtime.withLock(runId, async () => {
    const initial = await runtime.loadRun(runId);
    if (initial.state === "done") return;
    let changed = false;
    let notifyClientId: string | undefined;
    await runtime.withInstanceLock(initial.instance_id, async () => {
      const fresh = await runtime.loadRun(runId);
      if (fresh.state === "done") return;
      const row =
        fresh.current_node_id === null
          ? null
          : await runtime.store.findNode(runtime.deps.db, fresh.id, fresh.current_node_id);
      const node = row === null ? null : nodeById(runtime.graphFor(fresh), row.node_id);
      if (mode === "pause") {
        const outcome = await applyPause(runtime, fresh, row, node, actor);
        changed = outcome.changed;
        notifyClientId = outcome.notifyClientId;
        return;
      }
      changed = true;
      const terminalNode =
        row !== null && (row.state === "succeeded" || row.state === "rejected" || row.state === "failed");
      // 彻底终止覆盖暂停意图：即使节点处于 waiting_resume/queued 也要清任务暂停标记并停止在途任务。
      const taskId = row !== null && !terminalNode ? row.task_id : null;
      if (taskId !== null) {
        await runtime.deps.scheduler.cancelTasks([taskId]);
      }
      if (row !== null && node !== null && !terminalNode) {
        await runtime.settleNode(fresh, node, row, {
          state: "failed",
          message: actor === undefined ? "运行已取消" : `运行已取消（${actor}）`,
          error: { code: "cancelled", message: "运行已取消" },
        });
      }
      await runtime.finish(fresh.id, "cancelled", { code: "cancelled", message: "运行已取消" }, null);
    });
    if (notifyClientId !== undefined) runtime.deps.scheduler.notifyClient(notifyClientId);
    if (changed) await scheduleInstance(runtime, initial.instance_id);
  });
  return deps.get(runId);
}

/** 批量设置列表可见性：先锁全部目标行，任一缺失或非 done 则整批不写。 */
async function setVisibility(
  input: RunVisibilityPatch,
  runtime: RunRuntime,
): Promise<RunVisibilityResult> {
  const now = runtime.deps.clock.now();
  return runtime.deps.db.transaction(async (tx) => {
    const rows = await tx.query<{ id: string; state: RunState; hidden: boolean }>(
      `select id, state, hidden from workflow_run
        where id = any($1::uuid[])
        for update`,
      [input.runIds],
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    let notDone = false;
    for (const runId of input.runIds) {
      const row = byId.get(runId);
      if (row === undefined) throw new NotFoundError("运行", runId);
      if (input.hidden && row.state !== "done") notDone = true;
    }
    if (notDone) throw new InvalidStateError("run_not_done");
    const updated = await runtime.store.setRunVisibility(tx, input.runIds, input.hidden, now);
    return { hidden: input.hidden, updated };
  });
}

export function createCommands(runtime: RunRuntime, deps: CommandsDeps) {
  return {
    start: (input: StartRun) => start(input, runtime, deps),
    stageInput: (input: RunInputUpload): Promise<RunInputStaged> => runtime.stageInput(input),
    deleteStagedInput: (inputId: string): Promise<void> => runtime.deleteStagedInput(inputId),
    decide: (input: DecideInput) => decide(input, runtime, deps),
    resumeNode: (input: ResumeNodeInput) => resumeNode(input, runtime, deps),
    cancel: (runId: string, actor?: string, mode?: RunStopMode) => cancel(runId, runtime, deps, actor, mode),
    setVisibility: (input: RunVisibilityPatch) => setVisibility(input, runtime),
  };
}
