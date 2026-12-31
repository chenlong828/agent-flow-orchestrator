import { describe, expect, test } from "bun:test";
import {
  ClientObservabilityHttpError,
  ClientObservabilityInvalidError,
  ClientObservabilityProxyError,
  ClientObservabilityUnauthorizedError,
  ClientObservabilityUnavailableError,
  ClientUnsupportedError,
  NotFoundError,
  PreviewImageTooLargeError,
  RunNotFoundError,
  SessionNotLinkedError,
  UnsupportedFileError,
  ValidationError,
} from "../../../src/core/kernel/index.ts";
import { errorResponse } from "../../../src/components/http-gateway/respond.ts";
import { handleRun } from "../../../src/components/http-gateway/routes/run.ts";
import type { RouteContext, RouteDeps } from "../../../src/components/http-gateway/routes/types.ts";
import type { RunService } from "../../../src/components/run/index.ts";

const runId = "01a1e986-043c-7122-aa62-55d6a71254db";
const fake = {
  listFiles: async () => ({
    runId,
    root: "task-space",
    path: "",
    entries: [],
    truncated: false,
    fetchedAt: "2026-11-17T12:00:00Z",
  }),
  readFile: async () => ({
    runId,
    root: "task-space",
    path: "a.md",
    name: "a.md",
    sizeBytes: 5,
    modifiedAt: "2026-11-17T11:00:00Z",
    contentType: "text/markdown; charset=utf-8",
    language: "markdown",
    content: "# hi\n",
    truncated: false,
    reason: null,
    fetchedAt: "2026-11-17T12:00:00Z",
  }),
  readFileRaw: async () => ({
    runId,
    root: "task-space",
    path: "a.png",
    name: "a.png",
    sizeBytes: 8,
    mediaType: "image/png",
    stream: new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])).body as ReadableStream<Uint8Array>,
  }),
  getSession: async () => ({
    runId,
    nodeId: "n3",
    visit: 1,
    status: "running",
    cwd: "/ws",
    startedAt: "t",
    finishedAt: null,
    eventCount: 1,
    archive: { status: "pending", sizeBytes: null, sha256: null },
  }),
  listSessionEvents: async () => ({ items: [{ seq: 1, ts: "t", kind: "acp", event: "x" }] }),
  openSessionEvents: async () => new Response("event: snapshot\n\n").body as ReadableStream<Uint8Array>,
  openSessionRaw: async () => ({
    stream: new Response("raw").body as ReadableStream<Uint8Array>,
    sizeBytes: 3,
    sha256: "abc",
    etag: '"sha256-abc"',
  }),
  listNodeSubagents: async () => ({
    runId,
    nodeId: "n3",
    visit: 1,
    sessionLinked: true,
    items: [],
    truncated: false,
    fetchedAt: "2026-11-17T12:00:00Z",
  }),
  getNodeSubagent: async () => ({
    runId,
    nodeId: "n3",
    visit: 1,
    subagent: {
      subagentRef: SUBAGENT_REF,
      name: "t1",
      label: null,
      mode: "continuable",
      provider: "spawn",
      agentProvider: null,
      agentModel: null,
      reasoningEffort: null,
      state: "completed",
      endReason: "completed",
      availability: "available",
      depth: 1,
      path: ["t1"],
      parentRef: null,
      createdAt: "2026-11-17T10:00:00Z",
      startedAt: "2026-11-17T10:00:00Z",
      finishedAt: "2026-11-17T11:00:00Z",
      lastEventAt: "2026-11-17T11:00:00Z",
      turnCount: 1,
    },
    output: null,
    error: null,
    usage: null,
    eventCount: 0,
    eventsTruncated: false,
    events: { items: [] },
    fetchedAt: "2026-11-17T12:00:00Z",
  }),
} as unknown as RunService;

const SUBAGENT_REF = "sa_AbCdEf0123456789-_XyZ1";

function context(
  path: string,
  segments: string[],
  init?: RequestInit,
  service: RunService = fake,
): RouteContext {
  const url = new URL(`http://x${path}`);
  return {
    request: new Request(url, init),
    url,
    path,
    segments,
    deps: { runService: service } as unknown as RouteDeps,
  };
}

describe("run 观测产品路由", () => {
  test("files/content/session/events/raw/stream 路由与头", async () => {
    const files = await handleRun(context(`/api/v1/runs/${runId}/files?root=task-space&path=`, ["runs", runId, "files"]));
    expect(files.status).toBe(200);
    expect(await files.json()).toMatchObject({ runId, root: "task-space" });

    const content = await handleRun(
      context(`/api/v1/runs/${runId}/files/content?path=a.md`, ["runs", runId, "files", "content"]),
    );
    expect(content.status).toBe(200);
    expect(await content.json()).toMatchObject({ path: "a.md" });

    const session = await handleRun(
      context(`/api/v1/runs/${runId}/nodes/n3/session`, ["runs", runId, "nodes", "n3", "session"]),
    );
    expect(session.status).toBe(200);
    expect(await session.json()).not.toHaveProperty("sessionId");

    const events = await handleRun(
      context(`/api/v1/runs/${runId}/nodes/n3/session/events`, ["runs", runId, "nodes", "n3", "session", "events"]),
    );
    expect(events.status).toBe(200);
    expect(await events.json()).toMatchObject({ items: [{ seq: 1 }] });

    const raw = await handleRun(
      context(`/api/v1/runs/${runId}/nodes/n3/session/raw`, ["runs", runId, "nodes", "n3", "session", "raw"]),
    );
    expect(raw.headers.get("content-type")).toBe("application/zstd");
    expect(raw.headers.get("x-checksum-sha256")).toBe("abc");
    expect(await raw.text()).toBe("raw");

    const stream = await handleRun(
      context(`/api/v1/runs/${runId}/nodes/n3/session/events/stream`, [
        "runs",
        runId,
        "nodes",
        "n3",
        "session",
        "events",
        "stream",
      ], { headers: { "last-event-id": "1" } }),
    );
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    expect(await stream.text()).toContain("event: snapshot");
  });

  test("TC-IMG-003 API-69 图片原始字节与响应头", async () => {
    const fileRaw = await handleRun(
      context(`/api/v1/runs/${runId}/files/raw?path=a.png`, ["runs", runId, "files", "raw"]),
    );
    expect(fileRaw.status).toBe(200);
    expect(fileRaw.headers.get("content-type")).toBe("image/png");
    expect(fileRaw.headers.get("content-length")).toBe("8");
    expect(fileRaw.headers.get("content-disposition")).toBe("inline; filename*=UTF-8''a.png");
    expect(fileRaw.headers.get("cache-control")).toBe("no-store");
    expect(fileRaw.headers.get("x-content-type-options")).toBe("nosniff");
    expect(fileRaw.headers.get("x-checksum-sha256")).toBeNull();
    expect([...new Uint8Array(await fileRaw.arrayBuffer())]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
  });

  test("图片错误映射：415 unsupported_file 与 413 payload_too_large details", async () => {
    const unsupported = errorResponse(new UnsupportedFileError());
    expect(unsupported.status).toBe(415);
    expect(await unsupported.json()).toMatchObject({
      error: { code: "unsupported_file", details: { reason: "unsupported_image_format" } },
    });

    const tooLarge = errorResponse(new PreviewImageTooLargeError());
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toMatchObject({
      error: {
        code: "payload_too_large",
        details: { limit: "preview_image_bytes", maxBytes: 8388608 },
      },
    });
  });

  test("非法 root / 缺 path / 非法 visit 被拒", async () => {
    await expect(
      handleRun(context(`/api/v1/runs/${runId}/files?root=bad`, ["runs", runId, "files"])),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      handleRun(context(`/api/v1/runs/${runId}/files/content`, ["runs", runId, "files", "content"])),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      handleRun(context(`/api/v1/runs/${runId}/files/raw`, ["runs", runId, "files", "raw"])),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      handleRun(context(`/api/v1/runs/${runId}/files/raw?path=a.png&root=bad`, ["runs", runId, "files", "raw"])),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      handleRun(context(`/api/v1/runs/${runId}/nodes/n3/session?visit=0`, ["runs", runId, "nodes", "n3", "session"])),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("节点子代理观测产品路由", () => {
  test("TC-RUN-062 API-88/API-89 参数校验、方法与错误映射", async () => {
    const calls: { list: unknown[]; get: unknown[] } = { list: [], get: [] };
    const service = {
      ...fake,
      listNodeSubagents: async (input: unknown) => {
        calls.list.push(input);
        return {
          runId,
          nodeId: "n3",
          visit: 2,
          sessionLinked: true,
          items: [],
          truncated: false,
          fetchedAt: "2026-11-17T12:00:00Z",
        };
      },
      getNodeSubagent: async (input: unknown) => {
        calls.get.push(input);
        return {
          runId,
          nodeId: "n3",
          visit: 2,
          subagent: {
            subagentRef: SUBAGENT_REF,
            name: "t1",
            label: null,
            mode: "continuable" as const,
            provider: "spawn",
            agentProvider: null,
            agentModel: null,
            reasoningEffort: null,
            state: "active" as const,
            endReason: null,
            availability: "available" as const,
            depth: 1,
            path: ["t1"],
            parentRef: null,
            createdAt: null,
            startedAt: null,
            finishedAt: null,
            lastEventAt: null,
            turnCount: 0,
          },
          output: null,
          error: null,
          usage: null,
          eventCount: 0,
          eventsTruncated: false,
          events: { items: [], nextCursor: "1" },
          fetchedAt: "2026-11-17T12:00:00Z",
        };
      },
    } as unknown as RunService;

    const list = await handleRun(
      context(
        `/api/v1/runs/${runId}/nodes/n3/subagents?visit=2&cursor=abc&limit=50`,
        ["runs", runId, "nodes", "n3", "subagents"],
        undefined,
        service,
      ),
    );
    expect(list.status).toBe(200);
    expect(list.headers.get("content-type")).toContain("application/json");
    expect(await list.json()).toMatchObject({
      runId,
      nodeId: "n3",
      visit: 2,
      sessionLinked: true,
      items: [],
      truncated: false,
    });
    expect(calls.list[0]).toEqual({
      runId,
      nodeId: "n3",
      visit: 2,
      cursor: "abc",
      limit: 50,
    });

    const detail = await handleRun(
      context(
        `/api/v1/runs/${runId}/nodes/n3/subagents/${SUBAGENT_REF}?visit=2&cursor=12&limit=20`,
        ["runs", runId, "nodes", "n3", "subagents", SUBAGENT_REF],
        undefined,
        service,
      ),
    );
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({
      runId,
      nodeId: "n3",
      visit: 2,
      events: { items: [], nextCursor: "1" },
    });
    expect(calls.get[0]).toEqual({
      runId,
      nodeId: "n3",
      visit: 2,
      subagentRef: SUBAGENT_REF,
      cursor: "12",
      limit: 20,
    });

    const rejectValidation = async (
      path: string,
      segments: string[],
      field: string,
      init?: RequestInit,
    ) => {
      try {
        await handleRun(context(path, segments, init, service));
        throw new Error("应被拒绝");
      } catch (error) {
        expect(error).toBeInstanceOf(ValidationError);
        expect((error as ValidationError).details).toMatchObject({ field });
      }
    };
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/bad!/subagents`,
      ["runs", runId, "nodes", "bad!", "subagents"],
      "nodeId",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents?visit=0`,
      ["runs", runId, "nodes", "n3", "subagents"],
      "visit",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents?visit=abc`,
      ["runs", runId, "nodes", "n3", "subagents"],
      "visit",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents?limit=0`,
      ["runs", runId, "nodes", "n3", "subagents"],
      "limit",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents?limit=201`,
      ["runs", runId, "nodes", "n3", "subagents"],
      "limit",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents?limit=abc`,
      ["runs", runId, "nodes", "n3", "subagents"],
      "limit",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents?cursor=`,
      ["runs", runId, "nodes", "n3", "subagents"],
      "cursor",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents?cursor=${"x".repeat(129)}`,
      ["runs", runId, "nodes", "n3", "subagents"],
      "cursor",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents/bad`,
      ["runs", runId, "nodes", "n3", "subagents", "bad"],
      "subagentRef",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents/sa_short`,
      ["runs", runId, "nodes", "n3", "subagents", "sa_short"],
      "subagentRef",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents/${SUBAGENT_REF}?cursor=abc`,
      ["runs", runId, "nodes", "n3", "subagents", SUBAGENT_REF],
      "cursor",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents/${SUBAGENT_REF}?cursor=-1`,
      ["runs", runId, "nodes", "n3", "subagents", SUBAGENT_REF],
      "cursor",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents/${SUBAGENT_REF}?cursor=1.5`,
      ["runs", runId, "nodes", "n3", "subagents", SUBAGENT_REF],
      "cursor",
    );
    await rejectValidation(
      `/api/v1/runs/${runId}/nodes/n3/subagents/${SUBAGENT_REF}?limit=201`,
      ["runs", runId, "nodes", "n3", "subagents", SUBAGENT_REF],
      "limit",
    );

    await expect(
      handleRun(context(
        `/api/v1/runs/${runId}/nodes/n3/subagents`,
        ["runs", runId, "nodes", "n3", "subagents"],
        { method: "POST" },
        service,
      )),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      handleRun(context(
        `/api/v1/runs/${runId}/nodes/n3/subagents/${SUBAGENT_REF}`,
        ["runs", runId, "nodes", "n3", "subagents", SUBAGENT_REF],
        { method: "DELETE" },
        service,
      )),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      handleRun(context(
        `/api/v1/runs/${runId}/nodes/n3/subagents/${SUBAGENT_REF}/extra`,
        ["runs", runId, "nodes", "n3", "subagents", SUBAGENT_REF, "extra"],
      )),
    ).rejects.toBeInstanceOf(NotFoundError);

    const mapped: Array<{
      error: unknown;
      status: number;
      code: string;
      details?: Record<string, unknown>;
    }> = [
      { error: new RunNotFoundError(runId), status: 404, code: "run_not_found" },
      { error: new NotFoundError("节点", "x"), status: 404, code: "not_found" },
      { error: new SessionNotLinkedError(runId, "n3"), status: 404, code: "session_not_linked" },
      {
        error: new ClientUnsupportedError("subagent-observability", "client_not_seen"),
        status: 409,
        code: "client_unsupported",
        details: { capability: "subagent-observability", reason: "client_not_seen" },
      },
      {
        error: new ClientUnsupportedError("subagent-observability", "capability_missing"),
        status: 409,
        code: "client_unsupported",
        details: { capability: "subagent-observability", reason: "capability_missing" },
      },
      {
        error: new ClientObservabilityHttpError(404, "subagent_not_found", "not found"),
        status: 404,
        code: "subagent_not_found",
      },
      {
        error: new ClientObservabilityHttpError(410, "observation_gone", "gone", { reason: "log_missing" }),
        status: 410,
        code: "observation_gone",
        details: { reason: "log_missing" },
      },
      {
        error: new ClientObservabilityHttpError(410, "subagent_gone", "gone", { reason: "external_mode" }),
        status: 410,
        code: "subagent_gone",
        details: { reason: "external_mode" },
      },
      {
        error: new ClientObservabilityHttpError(422, "subagent_unreadable", "bad", {
          scope: "subagent",
          reason: "corrupt_log",
        }),
        status: 422,
        code: "subagent_unreadable",
        details: { scope: "subagent", reason: "corrupt_log" },
      },
      {
        error: new ClientObservabilityHttpError(400, "validation_error", "bad", { field: "limit", reason: "范围" }),
        status: 400,
        code: "validation_error",
        details: { field: "limit", reason: "范围" },
      },
      {
        error: new ClientObservabilityUnauthorizedError(),
        status: 502,
        code: "client_observability_unauthorized",
      },
      {
        error: new ClientObservabilityInvalidError("bad"),
        status: 502,
        code: "client_observability_invalid",
      },
      {
        error: new ClientObservabilityUnavailableError("down"),
        status: 504,
        code: "client_observability_unavailable",
      },
      {
        error: new ClientObservabilityProxyError(
          "代理认证失败（http 127.0.0.1:7890，HTTP 407）",
          { type: "http", host: "127.0.0.1", port: 7890, stage: "proxy_auth_failed" },
        ),
        status: 504,
        code: "client_observability_unavailable",
        details: {
          proxy: { type: "http", host: "127.0.0.1", port: 7890, stage: "proxy_auth_failed" },
        },
      },
    ];
    for (const item of mapped) {
      const response = errorResponse(item.error);
      expect(response.status).toBe(item.status);
      const body = (await response.json()) as { error: { code: string; details?: unknown } };
      expect(body.error.code).toBe(item.code);
      if (item.details !== undefined) {
        expect(body.error.details).toEqual(item.details);
      }
    }
  });
});
