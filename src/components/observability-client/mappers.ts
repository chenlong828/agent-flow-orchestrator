import {
  ClientObservabilityInvalidError,
  type ClientRunFileContent,
  type ClientRunFileEntry,
  type ClientSessionEvent,
  type ClientSessionView,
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
