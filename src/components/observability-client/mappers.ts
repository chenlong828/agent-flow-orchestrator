import {
  ClientObservabilityInvalidError,
  type ClientRunFileContent,
  type ClientRunFileEntry,
  type ClientSessionEvent,
  type ClientSessionView,
  type ClientSubagentAvailability,
  type ClientSubagentDetail,
  type ClientSubagentEndReason,
  type ClientSubagentError,
  type ClientSubagentEvent,
  type ClientSubagentEventError,
  type ClientSubagentList,
  type ClientSubagentMode,
  type ClientSubagentOutput,
  type ClientSubagentState,
  type ClientSubagentSummary,
  type ClientSubagentTool,
  type ClientSubagentUsage,
  type ClientWorkspaceFileContent,
} from "../../core/kernel/index.ts";

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ClientObservabilityInvalidError(`${label} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

export function toEntry(value: unknown): ClientRunFileEntry {
  const item = asRecord(value, "files.entries[]");
  const type = item.type;
  if (type !== "file" && type !== "dir" && type !== "symlink" && type !== "other") {
    throw new ClientObservabilityInvalidError("files.entries[].type 非法");
  }
  if (typeof item.name !== "string") throw new ClientObservabilityInvalidError("files.entries[].name 非法");
  return {
    name: item.name,
    type,
    sizeBytes: typeof item.sizeBytes === "number" ? item.sizeBytes : null,
    modifiedAt: typeof item.modifiedAt === "string" ? item.modifiedAt : "",
  };
}

export function toContent(data: Record<string, unknown>): ClientRunFileContent {
  if (typeof data.name !== "string" || typeof data.sizeBytes !== "number") {
    throw new ClientObservabilityInvalidError("file content 字段非法");
  }
  return {
    name: data.name,
    sizeBytes: data.sizeBytes,
    modifiedAt: typeof data.modifiedAt === "string" ? data.modifiedAt : "",
    content: typeof data.content === "string" ? data.content : null,
    encoding: data.encoding === "utf-8" ? "utf-8" : null,
    binary: data.binary === true,
    truncated: data.truncated === true,
  };
}

export function toWorkspaceContent(data: Record<string, unknown>): ClientWorkspaceFileContent {
  if (typeof data.path !== "string") {
    throw new ClientObservabilityInvalidError("workspace file content.path 非法");
  }
  const content = toContent(data);
  return { path: data.path, ...content };
}

export function toSession(data: Record<string, unknown>): ClientSessionView {
  if (typeof data.sessionId !== "string" || typeof data.status !== "string") {
    throw new ClientObservabilityInvalidError("session 字段非法");
  }
  const archive = asRecord(data.archive ?? {}, "session.archive");
  return {
    sessionId: data.sessionId,
    ...(typeof data.attemptId === "string" ? { attemptId: data.attemptId } : {}),
    instanceId: typeof data.instanceId === "string" ? data.instanceId : "",
    nodeId: typeof data.nodeId === "string" ? data.nodeId : "",
    ...(typeof data.runId === "string" ? { runId: data.runId } : {}),
    cwd: typeof data.cwd === "string" ? data.cwd : "",
    status: data.status,
    startedAt: typeof data.startedAt === "string" ? data.startedAt : "",
    finishedAt: typeof data.finishedAt === "string" ? data.finishedAt : null,
    eventCount: typeof data.eventCount === "number" ? data.eventCount : 0,
    archive: {
      status: typeof archive.status === "string" ? archive.status : "pending",
      sizeBytes: typeof archive.sizeBytes === "number" ? archive.sizeBytes : null,
      sha256: typeof archive.sha256 === "string" ? archive.sha256 : null,
    },
  };
}

export function toEvent(value: unknown): ClientSessionEvent {
  const item = asRecord(value, "events.items[]");
  if (typeof item.seq !== "number" || typeof item.kind !== "string" || typeof item.event !== "string") {
    throw new ClientObservabilityInvalidError("events.items[] 字段非法");
  }
  return {
    seq: item.seq,
    ts: typeof item.ts === "string" ? item.ts : "",
    ...(typeof item.sessionId === "string" ? { sessionId: item.sessionId } : {}),
    ...(typeof item.attemptId === "string" ? { attemptId: item.attemptId } : {}),
    kind: item.kind,
    event: item.event,
    ...(typeof item.message === "string" ? { message: item.message } : {}),
    ...(typeof item.data === "object" && item.data !== null && !Array.isArray(item.data)
      ? { data: item.data as Record<string, unknown> }
      : {}),
  };
}

/** 客户端 O-11 SSE 透传前剥掉 sessionId/attemptId；snapshot 与单事件都处理。 */
export function stripSseIds(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        let index = buffer.indexOf("\n\n");
        while (index >= 0) {
          const frame = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          controller.enqueue(encoder.encode(`${rewriteFrame(frame)}\n\n`));
          index = buffer.indexOf("\n\n");
        }
      },
      flush(controller) {
        if (buffer.trim() !== "") controller.enqueue(encoder.encode(`${rewriteFrame(buffer)}\n\n`));
      },
    }),
  );
}

function rewriteFrame(frame: string): string {
  const lines = frame.split("\n");
  let event = "";
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length !== 1) return frame;
  let parsed: unknown;
  try {
    parsed = JSON.parse(dataLines[0] as string);
  } catch {
    return frame;
  }
  if (event === "snapshot" && typeof parsed === "object" && parsed !== null) {
    const snapshot = parsed as Record<string, unknown>;
    const events = Array.isArray(snapshot.events) ? snapshot.events.map(stripIds) : snapshot.events;
    return lines.map((line) => line.startsWith("data:") ? `data: ${JSON.stringify({ ...snapshot, events })}` : line).join("\n");
  }
  if (event === "event") {
    return lines.map((line) => line.startsWith("data:") ? `data: ${JSON.stringify(stripIds(parsed))}` : line).join("\n");
  }
  return frame;
}

function stripIds(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const copy = { ...(value as Record<string, unknown>) };
  delete copy.sessionId;
  delete copy.attemptId;
  return copy;
}

const SUBAGENT_MODES: readonly ClientSubagentMode[] = ["continuable", "one-shot", "external", "unknown"];
const SUBAGENT_STATES: readonly ClientSubagentState[] = [
  "active",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "unknown",
];
const SUBAGENT_END_REASONS: readonly Exclude<ClientSubagentEndReason, null>[] = [
  "completed",
  "error",
  "aborted",
  "max-tokens",
  "blocked",
  "interrupted",
  "forked",
  "refusal",
  "unknown",
];
const SUBAGENT_AVAILABILITIES: readonly ClientSubagentAvailability[] = [
  "available",
  "external",
  "missing",
  "corrupt",
  "unsupported",
];
const SUBAGENT_EVENT_KINDS: readonly ClientSubagentEvent["kind"][] = [
  "message",
  "thought",
  "tool_call",
  "tool_result",
  "usage",
  "phase",
  "error",
  "other",
];
const SUBAGENT_EVENT_NAMES: readonly ClientSubagentEvent["event"][] = [
  "agent_message_chunk",
  "agent_thought_chunk",
  "user_message",
  "tool_call",
  "tool_call_update",
  "usage_update",
  "turn_start",
  "turn_end",
  "assistant_attempt",
];
const SUBAGENT_TOOL_STATUSES: readonly NonNullable<ClientSubagentTool["status"]>[] = [
  "in_progress",
  "completed",
  "failed",
];
const INTERNAL_SUBAGENT_KEYS = new Set(["sessionId", "attemptId", "childId", "rootSessionId"]);

function invalid(message: string): never {
  throw new ClientObservabilityInvalidError(message);
}

function requireString(item: Record<string, unknown>, key: string, label: string): string {
  const value = item[key];
  if (typeof value !== "string") invalid(`${label}.${key} 非法`);
  return value;
}

function requireNullableString(item: Record<string, unknown>, key: string, label: string): string | null {
  const value = item[key];
  if (value !== null && typeof value !== "string") invalid(`${label}.${key} 非法`);
  return value;
}

function optionalString(item: Record<string, unknown>, key: string, label: string): string | undefined {
  const value = item[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") invalid(`${label}.${key} 非法`);
  return value;
}

function optionalBoolean(item: Record<string, unknown>, key: string, label: string): boolean | undefined {
  const value = item[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") invalid(`${label}.${key} 非法`);
  return value;
}

function optionalNumber(item: Record<string, unknown>, key: string, label: string): number | undefined {
  const value = item[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    invalid(`${label}.${key} 非法`);
  }
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) invalid(`${label} 非法`);
  return value as T;
}

/** 递归丢弃内部标识键；用于事件 tool.input 等任意 JSON 值。 */
export function stripSubagentInternalIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSubagentInternalIds);
  if (value === null || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(source)) {
    if (INTERNAL_SUBAGENT_KEYS.has(key)) continue;
    out[key] = stripSubagentInternalIds(item);
  }
  return out;
}

function toTokenUsage(value: unknown, label: string): ClientSubagentUsage {
  const item = asRecord(value, label);
  const tokens = ["inputTokens", "outputTokens", "totalTokens", "cacheReadTokens"] as const;
  const out: Partial<ClientSubagentUsage> = {};
  for (const key of tokens) {
    const token = item[key];
    if (typeof token !== "number" || !Number.isFinite(token) || token < 0) {
      invalid(`${label}.${key} 非法`);
    }
    out[key] = token;
  }
  return out as ClientSubagentUsage;
}

export function toSubagentSummary(value: unknown): ClientSubagentSummary {
  const item = asRecord(value, "subagents.items[]");
  const label = "subagents.items[]";
  const subagentRef = requireString(item, "subagentRef", label);
  if (subagentRef === "") invalid(`${label}.subagentRef 非法`);
  const mode = oneOf(item.mode, SUBAGENT_MODES, `${label}.mode`);
  const state = oneOf(item.state, SUBAGENT_STATES, `${label}.state`);
  const availability = oneOf(item.availability, SUBAGENT_AVAILABILITIES, `${label}.availability`);
  const endReason =
    item.endReason === null
      ? null
      : oneOf(item.endReason, SUBAGENT_END_REASONS, `${label}.endReason`);
  if (!Array.isArray(item.path) || !item.path.every((segment) => typeof segment === "string")) {
    invalid(`${label}.path 非法`);
  }
  const depth = item.depth;
  if (typeof depth !== "number" || !Number.isInteger(depth) || depth < 1) invalid(`${label}.depth 非法`);
  const turnCount = item.turnCount;
  if (typeof turnCount !== "number" || !Number.isInteger(turnCount) || turnCount < 0) {
    invalid(`${label}.turnCount 非法`);
  }
  return {
    subagentRef,
    name: requireNullableString(item, "name", label),
    label: requireNullableString(item, "label", label),
    mode,
    provider: requireNullableString(item, "provider", label),
    agentProvider: requireNullableString(item, "agentProvider", label),
    agentModel: requireNullableString(item, "agentModel", label),
    reasoningEffort: requireNullableString(item, "reasoningEffort", label),
    state,
    endReason,
    availability,
    depth,
    path: [...(item.path as string[])],
    parentRef: requireNullableString(item, "parentRef", label),
    createdAt: requireNullableString(item, "createdAt", label),
    startedAt: requireNullableString(item, "startedAt", label),
    finishedAt: requireNullableString(item, "finishedAt", label),
    lastEventAt: requireNullableString(item, "lastEventAt", label),
    turnCount,
  };
}

function toSubagentTool(value: unknown, label: string): ClientSubagentTool {
  const item = asRecord(value, label);
  const tool: ClientSubagentTool = {};
  const name = optionalString(item, "name", label);
  if (name !== undefined) tool.name = name;
  if (item.status !== undefined) {
    tool.status = oneOf(item.status, SUBAGENT_TOOL_STATUSES, `${label}.status`);
  }
  if (item.input !== undefined) tool.input = stripSubagentInternalIds(item.input);
  const output = optionalString(item, "output", label);
  if (output !== undefined) tool.output = output;
  return tool;
}

function toSubagentEventError(value: unknown, label: string): ClientSubagentEventError {
  const item = asRecord(value, label);
  const out: ClientSubagentEventError = {};
  const code = optionalString(item, "code", label);
  if (code !== undefined) out.code = code;
  const message = optionalString(item, "message", label);
  if (message !== undefined) out.message = message;
  const truncated = optionalBoolean(item, "truncated", label);
  if (truncated !== undefined) out.truncated = truncated;
  const originalBytes = optionalNumber(item, "originalBytes", label);
  if (originalBytes !== undefined) out.originalBytes = originalBytes;
  return out;
}

export function toSubagentEvent(value: unknown): ClientSubagentEvent {
  const item = asRecord(value, "events.items[]");
  const label = "events.items[]";
  const seq = item.seq;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 1) invalid(`${label}.seq 非法`);
  const ts = requireString(item, "ts", label);
  const kind = oneOf(item.kind, SUBAGENT_EVENT_KINDS, `${label}.kind`);
  const event = oneOf(item.event, SUBAGENT_EVENT_NAMES, `${label}.event`);
  const message = requireString(item, "message", label);
  const out: ClientSubagentEvent = { seq, ts, kind, event, message };
  const toolCallId = optionalString(item, "toolCallId", label);
  if (toolCallId !== undefined) out.toolCallId = toolCallId;
  if (item.tool !== undefined) out.tool = toSubagentTool(item.tool, `${label}.tool`);
  if (item.usage !== undefined) out.usage = toTokenUsage(item.usage, `${label}.usage`);
  const stopReason = optionalString(item, "stopReason", label);
  if (stopReason !== undefined) out.stopReason = stopReason;
  if (item.error !== undefined) out.error = toSubagentEventError(item.error, `${label}.error`);
  if (item.data !== undefined) {
    const data = asRecord(item.data, `${label}.data`);
    const dataOut: { turn?: number; step?: number } = {};
    if (data.turn !== undefined) {
      if (typeof data.turn !== "number" || !Number.isInteger(data.turn)) invalid(`${label}.data.turn 非法`);
      dataOut.turn = data.turn;
    }
    if (data.step !== undefined) {
      if (typeof data.step !== "number" || !Number.isInteger(data.step)) invalid(`${label}.data.step 非法`);
      dataOut.step = data.step;
    }
    if (Object.keys(dataOut).length > 0) out.data = dataOut;
  }
  const truncated = optionalBoolean(item, "truncated", label);
  if (truncated !== undefined) out.truncated = truncated;
  const originalBytes = optionalNumber(item, "originalBytes", label);
  if (originalBytes !== undefined) out.originalBytes = originalBytes;
  return out;
}

export function toSubagentList(value: unknown): ClientSubagentList {
  const data = asRecord(value, "subagents");
  if (!Array.isArray(data.items)) invalid("subagents.items 非法");
  if (typeof data.truncated !== "boolean") invalid("subagents.truncated 非法");
  const nextCursor = optionalString(data, "nextCursor", "subagents");
  return {
    items: data.items.map(toSubagentSummary),
    ...(nextCursor === undefined ? {} : { nextCursor }),
    truncated: data.truncated,
  };
}

function toSubagentOutput(value: unknown): ClientSubagentOutput | null {
  if (value === null) return null;
  const item = asRecord(value, "subagent.output");
  const text = requireString(item, "text", "subagent.output");
  if (typeof item.truncated !== "boolean") invalid("subagent.output.truncated 非法");
  const originalBytes = item.originalBytes;
  if (typeof originalBytes !== "number" || !Number.isFinite(originalBytes) || originalBytes < 0) {
    invalid("subagent.output.originalBytes 非法");
  }
  return { text, truncated: item.truncated, originalBytes };
}

function toSubagentError(value: unknown): ClientSubagentError | null {
  if (value === null) return null;
  const item = asRecord(value, "subagent.error");
  const label = "subagent.error";
  const kind = requireString(item, "kind", label);
  if (typeof item.truncated !== "boolean") invalid(`${label}.truncated 非法`);
  const code = item.code === undefined ? null : requireNullableString(item, "code", label);
  const message = item.message === undefined ? null : requireNullableString(item, "message", label);
  let originalBytes: number | null = null;
  if (item.originalBytes !== undefined && item.originalBytes !== null) {
    if (typeof item.originalBytes !== "number" || !Number.isFinite(item.originalBytes) || item.originalBytes < 0) {
      invalid(`${label}.originalBytes 非法`);
    }
    originalBytes = item.originalBytes;
  }
  return { kind, code, message, truncated: item.truncated, originalBytes };
}

function toSubagentEventPage(value: unknown): ClientSubagentDetail["events"] {
  const item = asRecord(value, "subagent.events");
  if (!Array.isArray(item.items)) invalid("subagent.events.items 非法");
  const nextCursor = optionalString(item, "nextCursor", "subagent.events");
  return {
    items: item.items.map(toSubagentEvent),
    ...(nextCursor === undefined ? {} : { nextCursor }),
  };
}

export function toSubagentDetail(value: unknown): ClientSubagentDetail {
  const data = asRecord(value, "subagent detail");
  if (!Object.hasOwn(data, "subagent")) invalid("subagent detail.subagent 缺失");
  if (!Object.hasOwn(data, "output")) invalid("subagent detail.output 缺失");
  if (!Object.hasOwn(data, "error")) invalid("subagent detail.error 缺失");
  if (!Object.hasOwn(data, "usage")) invalid("subagent detail.usage 缺失");
  if (!Object.hasOwn(data, "eventsTruncated") || typeof data.eventsTruncated !== "boolean") {
    invalid("subagent detail.eventsTruncated 非法");
  }
  if (!Object.hasOwn(data, "events")) invalid("subagent detail.events 缺失");
  const eventCount = data.eventCount;
  if (typeof eventCount !== "number" || !Number.isInteger(eventCount) || eventCount < 0) {
    invalid("subagent detail.eventCount 非法");
  }
  return {
    subagent: toSubagentSummary(data.subagent),
    output: toSubagentOutput(data.output),
    error: toSubagentError(data.error),
    usage: data.usage === null ? null : toTokenUsage(data.usage, "subagent.usage"),
    eventCount,
    eventsTruncated: data.eventsTruncated,
    events: toSubagentEventPage(data.events),
  };
}
