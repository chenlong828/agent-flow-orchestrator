import {
  ClientObservabilityUnavailableError,
  ClientUnsupportedError,
  NotFoundError,
  SessionNotLinkedError,
  ValidationError,
  type ClientSubagentDetail,
  type ClientSubagentEvent,
  type ClientSubagentList,
  type ClientSubagentSummary,
} from "../../core/kernel/index.ts";
import { graphOf, nodeById } from "./graph-checks.ts";
import type { RunRuntime } from "./runtime.ts";
import type {
  RunNodeRow,
  RunRow,
  RunSubagent,
  RunSubagentDetail,
  RunSubagentEvent,
  RunSubagentList,
} from "./types.ts";

function requireSessions(runtime: RunRuntime) {
  const port = runtime.deps.clientSessions;
  if (port === undefined) throw new ClientObservabilityUnavailableError("client 观测面未装配");
  return port;
}

const INTERNAL_SUBAGENT_KEYS = new Set(["sessionId", "attemptId", "childId", "rootSessionId"]);
const SUBAGENT_NODE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SUBAGENT_REF_PATTERN = /^sa_[A-Za-z0-9_-]{22}$/;
const SUBAGENT_SEQ_CURSOR_PATTERN = /^\d+$/;
const MAX_SUBAGENT_LIST_CURSOR_LENGTH = 128;

/** 防御性递归剥离子代理事件中的内部标识键（含 tool.input 任意嵌套）。 */
function stripInternalSubagentIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripInternalSubagentIds);
  if (value === null || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) {
    if (INTERNAL_SUBAGENT_KEYS.has(key)) continue;
    out[key] = stripInternalSubagentIds(item);
  }
  return out;
}

function toRunSubagent(summary: ClientSubagentSummary): RunSubagent {
  return {
    subagentRef: summary.subagentRef,
    name: summary.name,
    label: summary.label,
    mode: summary.mode,
    provider: summary.provider,
    agentProvider: summary.agentProvider,
    agentModel: summary.agentModel,
    reasoningEffort: summary.reasoningEffort,
    state: summary.state,
    endReason: summary.endReason,
    availability: summary.availability,
    depth: summary.depth,
    path: [...summary.path],
    parentRef: summary.parentRef,
    createdAt: summary.createdAt,
    startedAt: summary.startedAt,
    finishedAt: summary.finishedAt,
    lastEventAt: summary.lastEventAt,
    turnCount: summary.turnCount,
  };
}

function toRunSubagentEvent(event: ClientSubagentEvent): RunSubagentEvent {
  const out: RunSubagentEvent = {
    seq: event.seq,
    ts: event.ts,
    kind: event.kind,
    event: event.event,
    message: event.message,
  };
  if (event.toolCallId !== undefined) out.toolCallId = event.toolCallId;
  if (event.tool !== undefined) {
    const tool: NonNullable<RunSubagentEvent["tool"]> = {};
    if (event.tool.name !== undefined) tool.name = event.tool.name;
    if (event.tool.status !== undefined) tool.status = event.tool.status;
    if (event.tool.input !== undefined) tool.input = stripInternalSubagentIds(event.tool.input);
    if (event.tool.output !== undefined) tool.output = event.tool.output;
    out.tool = tool;
  }
  if (event.usage !== undefined) {
    out.usage = {
      inputTokens: event.usage.inputTokens,
      outputTokens: event.usage.outputTokens,
      totalTokens: event.usage.totalTokens,
      cacheReadTokens: event.usage.cacheReadTokens,
    };
  }
  if (event.stopReason !== undefined) out.stopReason = event.stopReason;
  if (event.error !== undefined) {
    const error: NonNullable<RunSubagentEvent["error"]> = {};
    if (event.error.code !== undefined) error.code = event.error.code;
    if (event.error.message !== undefined) error.message = event.error.message;
    if (event.error.truncated !== undefined) error.truncated = event.error.truncated;
    if (event.error.originalBytes !== undefined) error.originalBytes = event.error.originalBytes;
    out.error = error;
  }
  if (event.data !== undefined) {
    const data: NonNullable<RunSubagentEvent["data"]> = {};
    if (event.data.turn !== undefined) data.turn = event.data.turn;
    if (event.data.step !== undefined) data.step = event.data.step;
    if (Object.keys(data).length > 0) out.data = data;
  }
  if (event.truncated !== undefined) out.truncated = event.truncated;
  if (event.originalBytes !== undefined) out.originalBytes = event.originalBytes;
  return out;
}

function validateSubagentNodeId(value: string): void {
  if (typeof value !== "string" || !SUBAGENT_NODE_ID_PATTERN.test(value)) {
    throw new ValidationError("nodeId", "必须是 1–64 位的字母、数字、下划线或连字符");
  }
}

function validateSubagentVisit(value: number | undefined): void {
  if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
    throw new ValidationError("visit", "必须是正整数");
  }
}

function validateSubagentLimit(value: number | undefined): void {
  if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 200)) {
    throw new ValidationError("limit", "必须是 1..200 的整数");
  }
}

function validateSubagentListCursor(value: string | undefined): void {
  if (
    value !== undefined
    && (typeof value !== "string" || value === "" || value.length > MAX_SUBAGENT_LIST_CURSOR_LENGTH)
  ) {
    throw new ValidationError("cursor", "必须是非空字符串且不超过 128 字符");
  }
}

function validateSubagentDetailCursor(value: string | undefined): void {
  if (value !== undefined && (typeof value !== "string" || !SUBAGENT_SEQ_CURSOR_PATTERN.test(value))) {
    throw new ValidationError("cursor", "必须是非负整数字符串");
  }
}

function validateSubagentRef(value: string): void {
  if (typeof value !== "string" || !SUBAGENT_REF_PATTERN.test(value)) {
    throw new ValidationError("subagentRef", "必须形如 sa_ + 22 位 base64url 字符");
  }
}

type SubagentNodeTarget =
  | { kind: "empty"; runId: string; nodeId: string; visit: null }
  | { kind: "unlinked"; runId: string; nodeId: string; visit: number }
  | {
    kind: "target";
    runId: string;
    nodeId: string;
    visit: number;
    sessionId: string;
    clientId: string;
    createdAfter?: string;
    createdBefore?: string;
  };

function isoOrUndefined(value: Date | string | null | undefined): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

async function visitWindow(
  runtime: RunRuntime,
  runId: string,
  row: RunNodeRow,
): Promise<{ createdAfter?: string; createdBefore?: string }> {
  const createdAfter = isoOrUndefined(row.created_at) ?? isoOrUndefined(row.dispatched_at);
  const finished = isoOrUndefined(row.finished_at);
  if (finished !== undefined) {
    return {
      ...(createdAfter === undefined ? {} : { createdAfter }),
      createdBefore: finished,
    };
  }
  let until: string | undefined;
  if (typeof runtime.store.listNodes === "function") {
    const rows = await runtime.store.listNodes(runtime.deps.db, runId);
    for (const candidate of rows) {
      if (candidate.node_id !== row.node_id || candidate.visit <= row.visit) continue;
      const iso = isoOrUndefined(candidate.created_at);
      if (iso === undefined) continue;
      if (until === undefined || Date.parse(iso) < Date.parse(until)) until = iso;
    }
  }
  return {
    ...(createdAfter === undefined ? {} : { createdAfter }),
    ...(until === undefined ? {} : { createdBefore: until }),
  };
}

async function ensureSubagentObservabilityCapability(runtime: RunRuntime, clientId: string): Promise<void> {
  const [presence] = await runtime.deps.scheduler.presence([clientId]);
  if (presence === undefined || presence.lastPollAt === null) {
    throw new ClientUnsupportedError("subagent-observability", "client_not_seen");
  }
  if (!(presence.capabilities ?? []).includes("subagent-observability")) {
    throw new ClientUnsupportedError("subagent-observability", "capability_missing");
  }
}

async function resolveRootSessionId(
  runtime: RunRuntime,
  run: { id: string; client_id: string },
  row: RunNodeRow,
): Promise<string | null> {
  let sessionId = row.session_id;
  if ((sessionId === null || sessionId === "") && row.task_id !== null) {
    sessionId = await requireSessions(runtime).findSession({
      clientId: run.client_id,
      runId: run.id,
      nodeId: row.node_id,
      taskId: row.task_id,
    });
  }
  return sessionId;
}

function nodeInRunGraph(runtime: RunRuntime, run: RunRow, nodeId: string): boolean {
  if (typeof runtime.graphFor === "function") return nodeById(runtime.graphFor(run), nodeId) !== null;
  if (run.graph_snapshot !== undefined) return nodeById(graphOf(run.graph_snapshot), nodeId) !== null;
  return false;
}

async function resolveSubagentTarget(
  runtime: RunRuntime,
  input: { runId: string; nodeId: string; visit?: number },
  mode: "list" | "detail",
): Promise<SubagentNodeTarget> {
  const run = await runtime.loadRun(input.runId);
  let row: RunNodeRow | null;
  if (input.visit !== undefined) {
    row = await runtime.store.findNode(runtime.deps.db, run.id, input.nodeId, input.visit);
    if (row === null) throw new NotFoundError("节点", `${input.runId}/${input.nodeId}`);
  } else {
    row = await runtime.store.findNode(runtime.deps.db, run.id, input.nodeId);
    if (row === null) {
      if (!nodeInRunGraph(runtime, run, input.nodeId)) {
        throw new NotFoundError("节点", `${input.runId}/${input.nodeId}`);
      }
      if (mode === "list") return { kind: "empty", runId: run.id, nodeId: input.nodeId, visit: null };
      throw new SessionNotLinkedError(input.runId, input.nodeId);
    }
  }
  const sessionId = await resolveRootSessionId(runtime, run, row);
  if (sessionId === null || sessionId === "") {
    if (mode === "list") {
      return { kind: "unlinked", runId: run.id, nodeId: row.node_id, visit: row.visit };
    }
    throw new SessionNotLinkedError(input.runId, input.nodeId);
  }
  await ensureSubagentObservabilityCapability(runtime, run.client_id);
  const window = await visitWindow(runtime, run.id, row);
  return {
    kind: "target",
    runId: run.id,
    nodeId: row.node_id,
    visit: row.visit,
    sessionId,
    clientId: run.client_id,
    ...window,
  };
}

function mapSubagentOutput(
  output: ClientSubagentDetail["output"] | undefined,
): RunSubagentDetail["output"] {
  if (output === null || output === undefined) return null;
  return { text: output.text, truncated: output.truncated, originalBytes: output.originalBytes };
}

function mapSubagentError(
  error: ClientSubagentDetail["error"] | undefined,
): RunSubagentDetail["error"] {
  if (error === null || error === undefined) return null;
  return {
    kind: error.kind,
    code: error.code,
    message: error.message,
    truncated: error.truncated,
    originalBytes: error.originalBytes,
  };
}

function mapSubagentUsage(
  usage: ClientSubagentDetail["usage"] | undefined,
): RunSubagentDetail["usage"] {
  if (usage === null || usage === undefined) return null;
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    cacheReadTokens: usage.cacheReadTokens,
  };
}

async function listNodeSubagents(
  runtime: RunRuntime,
  input: { runId: string; nodeId: string; visit?: number; cursor?: string; limit?: number },
): Promise<RunSubagentList> {
  validateSubagentNodeId(input.nodeId);
  validateSubagentVisit(input.visit);
  validateSubagentLimit(input.limit);
  validateSubagentListCursor(input.cursor);
  const target = await resolveSubagentTarget(runtime, input, "list");
  if (target.kind !== "target") {
    return {
      runId: target.runId,
      nodeId: target.nodeId,
      visit: target.visit,
      sessionLinked: false,
      items: [],
      truncated: false,
      fetchedAt: runtime.deps.clock.now().toISOString(),
    };
  }
  const result = await requireSessions(runtime).listSubagents({
    clientId: target.clientId,
    sessionId: target.sessionId,
    ...(target.createdAfter === undefined ? {} : { createdAfter: target.createdAfter }),
    ...(target.createdBefore === undefined ? {} : { createdBefore: target.createdBefore }),
    ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
  });
  return {
    runId: target.runId,
    nodeId: target.nodeId,
    visit: target.visit,
    sessionLinked: true,
    items: result.items.map(toRunSubagent),
    ...(result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor }),
    truncated: result.truncated,
    fetchedAt: runtime.deps.clock.now().toISOString(),
  };
}

async function getNodeSubagent(
  runtime: RunRuntime,
  input: {
    runId: string;
    nodeId: string;
    subagentRef: string;
    visit?: number;
    cursor?: string;
    limit?: number;
  },
): Promise<RunSubagentDetail> {
  validateSubagentNodeId(input.nodeId);
  validateSubagentRef(input.subagentRef);
  validateSubagentVisit(input.visit);
  validateSubagentLimit(input.limit);
  validateSubagentDetailCursor(input.cursor);
  const target = await resolveSubagentTarget(runtime, input, "detail");
  if (target.kind !== "target") {
    throw new SessionNotLinkedError(input.runId, input.nodeId);
  }
  const result = await requireSessions(runtime).getSubagent({
    clientId: target.clientId,
    sessionId: target.sessionId,
    subagentRef: input.subagentRef,
    ...(target.createdAfter === undefined ? {} : { createdAfter: target.createdAfter }),
    ...(target.createdBefore === undefined ? {} : { createdBefore: target.createdBefore }),
    ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
  });
  return {
    runId: target.runId,
    nodeId: target.nodeId,
    visit: target.visit,
    subagent: toRunSubagent(result.subagent),
    output: mapSubagentOutput(result.output),
    error: mapSubagentError(result.error),
    usage: mapSubagentUsage(result.usage),
    eventCount: result.eventCount,
    eventsTruncated: result.eventsTruncated,
    events: {
      items: result.events.items.map(toRunSubagentEvent),
      ...(result.events.nextCursor === undefined ? {} : { nextCursor: result.events.nextCursor }),
    },
    fetchedAt: runtime.deps.clock.now().toISOString(),
  };
}


export function createSubagentQueries(runtime: RunRuntime) {
  return {
    listNodeSubagents: (input: {
      runId: string;
      nodeId: string;
      visit?: number;
      cursor?: string;
      limit?: number;
    }) => listNodeSubagents(runtime, input),
    getNodeSubagent: (input: {
      runId: string;
      nodeId: string;
      subagentRef: string;
      visit?: number;
      cursor?: string;
      limit?: number;
    }) => getNodeSubagent(runtime, input),
  };
}
