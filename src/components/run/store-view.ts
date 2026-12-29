import { toIso, toIsoOrNull } from "../../core/kernel/index.ts";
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
