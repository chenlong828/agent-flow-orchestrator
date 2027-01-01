import { toIso, toIsoOrNull } from "../../core/kernel/index.ts";
import { RUN_INTERRUPT_KINDS, type RunInterruptKind } from "../scheduler/index.ts";
import { intentPreviewOf } from "./intent-preview.ts";
import type {
  RunInitiatorLink,
  RunInitiatorType,
  RunNodeRow,
  RunNodeView,
  RunRow,
  RunSummary,
  RunTiming,
} from "./types.ts";

function parseJson<T>(value: T | string | null): T | null {
  if (value === null) return null;
  return typeof value === "string" ? (JSON.parse(value) as T) : value;
}

function nameOrNull(value: string | null | undefined): string | null {
  return value === undefined || value === null || value === "" ? null : value;
}

/** 中断原因归一：未知/旧数据缺失回退 timeout，保证 waiting_resume 对外始终有可展示原因。 */
export function normalizeInterruptKind(value: unknown): RunInterruptKind {
  return typeof value === "string" && (RUN_INTERRUPT_KINDS as readonly string[]).includes(value)
    ? (value as RunInterruptKind)
    : "timeout";
}

/** 发起方只读判定：trigger_execution 关联或 created_by='trigger' → trigger；非空 actor → manual；否则 unknown。 */
function initiatorTypeOf(actor: string | null, linked: boolean): RunInitiatorType {
  if (linked || actor === "trigger") return "trigger";
  if (actor !== null && actor.trim() !== "") return "manual";
  return "unknown";
}

/** 列表摘要只含契约字段；workspace/task-space 等详情字段在详情响应里补。 */
export function toRunSummary(
  row: RunRow,
  initiator: RunInitiatorLink | undefined,
  timing: RunTiming,
  interruptKind: RunInterruptKind | null,
): RunSummary {
  const actor = row.created_by ?? null;
  return {
    runId: row.id,
    workflowId: row.workflow_ref_id,
    workflowName: row.workflow_name,
    workflowRevision: row.workflow_revision,
    harnessId: row.harness_ref_id,
    harnessName: row.harness_name,
    clientId: row.client_id,
    instanceId: row.instance_id,
    state: row.state,
    outcome: row.outcome,
    interruptKind,
    currentNodeId: row.current_node_id,
    archiveState: row.archive_state,
    hidden: row.hidden,
    createdAt: toIso(row.created_at),
    startedAt: toIsoOrNull(row.started_at),
    finishedAt: toIsoOrNull(row.finished_at),
    intentPreview: intentPreviewOf(row.intent_markdown),
    initiatorType: initiatorTypeOf(actor, initiator !== undefined),
    initiatorActor: actor,
    triggerId: initiator?.trigger_id ?? null,
    triggerName: nameOrNull(initiator?.trigger_name),
    predefinedTaskId: initiator?.predefined_task_id ?? null,
    predefinedTaskName: nameOrNull(initiator?.predefined_task_name),
    durationMs: timing.durationMs,
    agentRunMs: timing.agentRunMs,
    humanWaitMs: timing.humanWaitMs,
    otherWaitMs: timing.otherWaitMs,
  };
}

export function toNodeView(row: RunNodeRow): RunNodeView {
  return {
    nodeId: row.node_id,
    nodeType: row.node_type,
    visit: row.visit,
    state: row.state,
    interruptKind: row.state === "waiting_resume" ? normalizeInterruptKind(row.interrupt_kind) : null,
    resumeCount: row.resume_count,
    taskId: row.task_id,
    verdict: parseJson(row.verdict),
    enterReason: parseJson(row.enter_reason),
    message: row.message ?? "",
    error: parseJson(row.error),
    expertName: row.expert_name,
    dispatchedAt: toIsoOrNull(row.dispatched_at),
    finishedAt: toIsoOrNull(row.finished_at),
  };
}
