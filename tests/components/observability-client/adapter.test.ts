import { afterAll, describe, expect, test } from "bun:test";
import {
  ClientObservabilityHttpError,
  PreviewImageTooLargeError,
  UnsupportedFileError,
  ClientObservabilityInvalidError,
  ClientObservabilityUnauthorizedError,
  ClientObservabilityUnavailableError,
  type ClientSubagentSummary,
} from "../../../src/core/kernel/index.ts";
import { createObservabilityClient } from "../../../src/components/observability-client/index.ts";

let requireToken = true;
const seen: {
  path: string;
  auth: string | null;
  lastEventId: string | null;
  method: string;
  body: string;
}[] = [];

const SUBAGENT_REF = "sa_AbCdEf0123456789-_XyZ1";

function subagentSummary(overrides: Partial<ClientSubagentSummary> = {}): ClientSubagentSummary {
  return {
    subagentRef: SUBAGENT_REF,
    name: "t1",
    label: "执行 T1 需求卡与口径确认",
    mode: "continuable",
    provider: "spawn",
    agentProvider: "hundsun-public",
    agentModel: "hs-deepseek-flash-latest",
    reasoningEffort: null,
    state: "active",
    endReason: null,
    availability: "available",
    depth: 1,
    path: ["t1"],
    parentRef: null,
    createdAt: "2026-12-27T22:15:02.048Z",
    startedAt: "2026-12-27T22:15:02.120Z",
    finishedAt: null,
    lastEventAt: "2026-12-27T22:20:31.004Z",
    turnCount: 1,
    ...overrides,
  };
}

function subagentListPayload() {
  return {
    items: [
      {
        ...subagentSummary(),
        sessionId: "leak-session",
        attemptId: "leak-attempt",
        childId: "leak-child",
        rootSessionId: "leak-root",
        unknownField: "drop",
      },
      {
        ...subagentSummary({
          subagentRef: "sa_BbCdEf0123456789-_XyZ2",
          name: "t2",
          label: "执行 T2 实证",
          state: "completed",
          endReason: "completed",
          depth: 2,
          path: ["t1", "t2"],
          parentRef: SUBAGENT_REF,
          finishedAt: "2026-12-27T22:30:00.000Z",
          turnCount: 2,
        }),
        sessionId: "leak-session-2",
      },
    ],
    nextCursor: "2",
    truncated: false,
    sessionId: "leak-root",
  };
}

function subagentDetailPayload() {
  return {
    subagent: { ...subagentSummary(), sessionId: "leak-session", childId: "leak-child" },
    output: { text: "最终输出", truncated: false, originalBytes: 12, unknownField: "drop" },
    error: {
      kind: "error",
      code: "AUTH",
      message: "401: unauthorized",
      truncated: false,
      originalBytes: 18,
      unknownField: "drop",
    },
    usage: {
      inputTokens: 12000,
      outputTokens: 3400,
      totalTokens: 15400,
      cacheReadTokens: 228352,
      unknownField: 1,
    },
    eventCount: 3,
    eventsTruncated: false,
    events: {
      items: [
        {
          seq: 1,
          ts: "2026-12-27T22:15:03.000Z",
          kind: "message",
          event: "agent_message_chunk",
          message: "hello",
          sessionId: "leak-session",
          unknownField: "drop",
        },
        {
          seq: 2,
          ts: "2026-12-27T22:15:04.000Z",
          kind: "tool_call",
          event: "tool_call",
          message: "tool call: browser",
          toolCallId: "call-1",
          tool: {
            name: "browser",
            status: "in_progress",
            input: {
              path: "/work",
              sessionId: "leak-session",
              nested: { attemptId: "leak-attempt", childId: "leak-child", rootSessionId: "leak-root", keep: true },
              list: [{ sessionId: "leak-session", ok: 1 }],
            },
            output: "output preview",
            unknownField: "drop",
          },
          data: { turn: 1, step: 2, sessionId: "leak-session", unknownField: "drop" },
          unknownField: "drop",
        },
        {
          seq: 3,
          ts: "2026-12-27T22:15:05.000Z",
          kind: "error",
          event: "turn_end",
          message: "turn 1 ended: error",
          stopReason: "error",
          error: {
            code: "E",
            message: "failed",
            truncated: false,
            originalBytes: 6,
            sessionId: "leak-session",
            unknownField: "drop",
          },
          usage: {
            inputTokens: 1,
            outputTokens: 2,
            totalTokens: 3,
            cacheReadTokens: 4,
            unknownField: 5,
          },
          truncated: true,
          originalBytes: 100,
          unknownField: "drop",
        },
      ],
      nextCursor: "3",
    },
  };
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    seen.push({
      path: url.pathname + url.search,
      auth: request.headers.get("authorization"),
      lastEventId: request.headers.get("last-event-id"),
      method: request.method,
      body: await request.clone().text(),
    });
    if (requireToken && request.headers.get("authorization") !== "Bearer token-1") {
      return new Response(JSON.stringify({ error: { code: "unauthorized", message: "no" } }), {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.pathname.endsWith("/workspace/files")) {
      const path = url.searchParams.get("path");
      if (path === "/missing") {
        return Response.json({ error: { code: "file_not_found", message: "missing" } }, { status: 404 });
      }
      return Response.json({
        home: "/Users/me",
        path: path ?? "/Users/me",
        entries: [{ name: "projects", type: "dir", sizeBytes: null, modifiedAt: "2026-12-19T00:00:00Z" }],
        truncated: false,
      });
    }
    if (url.pathname.endsWith("/workspace/files/content")) {
      const path = url.searchParams.get("path");
      if (path === "/missing") {
        return Response.json({ error: { code: "file_not_found", message: "missing" } }, { status: 404 });
      }
      return Response.json({
        path,
        name: "a.md",
        sizeBytes: 3,
        modifiedAt: "2026-12-19T00:00:00Z",
        content: "hi\n",
        encoding: "utf-8",
        binary: false,
        truncated: false,
      });
    }
    if (url.pathname.endsWith("/workspace/directories") && request.method === "POST") {
      const body = (await request.json()) as { path?: string };
      if (body.path === "/Users/me/existing") {
        return Response.json({ error: { code: "path_exists", message: "exists" } }, { status: 409 });
      }
      return Response.json({ path: body.path }, { status: 201 });
    }
    if (url.pathname.endsWith("/runs/run-404/files")) {
      return new Response(JSON.stringify({ error: { code: "run_not_found", message: "missing" } }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.pathname.endsWith("/runs/run-500/files")) {
      return new Response("boom", { status: 500 });
    }
    if (url.pathname.endsWith("/runs/run-slow/files")) {
      await Bun.sleep(80);
    }
    if (url.pathname.endsWith("/attempts")) {
      return Response.json({
        items: [
          { attemptId: "a1", attemptNo: 1, runId: "run-1", nodeId: "n3", taskId: "task-1", sessionId: "s1", status: "running" },
          { attemptId: "a2", attemptNo: 2, runId: "run-1", nodeId: "n3", taskId: "task-1", status: "running" },
        ],
      });
    }
    if (url.pathname.endsWith("/runs/run-1/files")) {
      return Response.json({
        runId: "run-1",
        root: "task-space",
        path: "reports",
        entries: [{ name: "a.md", type: "file", sizeBytes: 5, modifiedAt: "2026-11-17T00:00:00Z" }],
        truncated: false,
      });
    }
    if (url.pathname.endsWith("/runs/run-1/files/content")) {
      return Response.json({
        runId: "run-1",
        root: "task-space",
        path: "reports/a.md",
        name: "a.md",
        sizeBytes: 5,
        modifiedAt: "2026-11-17T00:00:00Z",
        content: "# hi\n",
        encoding: "utf-8",
        binary: false,
        truncated: false,
      });
    }
    if (url.pathname.endsWith("/runs/run-1/files/raw")) {
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
        headers: { "content-type": "image/png", "content-length": "8" },
      });
    }
    if (url.pathname.endsWith("/runs/run-413/files/raw")) {
      return Response.json(
        { error: { code: "payload_too_large", message: "too large" } },
        { status: 413 },
      );
    }
    if (url.pathname.endsWith("/runs/run-415/files/raw")) {
      return Response.json(
        { error: { code: "unsupported_file", message: "unsupported" } },
        { status: 415 },
      );
    }
    if (url.pathname.endsWith("/runs/run-404/files/raw")) {
      return Response.json(
        { error: { code: "run_not_found", message: "missing" } },
        { status: 404 },
      );
    }
    if (url.pathname.endsWith("/workspace/files/raw")) {
      if (url.searchParams.get("path") === "/missing") {
        return Response.json({ error: { code: "file_not_found", message: "missing" } }, { status: 404 });
      }
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), {
        headers: { "content-type": "image/png", "content-length": "8" },
      });
    }
    const subagentMatch = /^\/api\/v1\/observability\/sessions\/([^/]+)\/subagents(?:\/([^/]+))?$/.exec(url.pathname);
    if (subagentMatch !== null) {
      const sessionId = decodeURIComponent(subagentMatch[1] as string);
      const ref = subagentMatch[2] === undefined ? undefined : decodeURIComponent(subagentMatch[2] as string);
      if (sessionId === "s-gone") {
        return Response.json(
          { error: { code: "observation_gone", message: "根日志缺失", details: { reason: "log_missing", sessionId: "s-gone" } } },
          { status: 410 },
        );
      }
      if (sessionId === "s-gone-subagent" && ref !== undefined) {
        return Response.json(
          { error: { code: "subagent_gone", message: "子日志缺失", details: { reason: "external_mode", childId: "leak-child" } } },
          { status: 410 },
        );
      }
      if (sessionId === "s-unreadable") {
        return Response.json(
          {
            error: {
              code: "subagent_unreadable",
              message: "日志不可读",
              details: ref === undefined
                ? { scope: "root", reason: "corrupt_log", path: "/secret/root" }
                : { scope: "subagent", reason: "corrupt_log", path: "/secret/child" },
            },
          },
          { status: 422 },
        );
      }
      if (sessionId === "s-404") {
        return Response.json(
          { error: { code: "subagent_not_found", message: "不存在" } },
          { status: 404 },
        );
      }
      if (sessionId === "s-401") {
        return Response.json({ error: { code: "unauthorized", message: "no" } }, { status: 401 });
      }
      if (sessionId === "s-500") {
        return new Response("boom", { status: 500 });
      }
      if (sessionId === "s-slow") {
        await Bun.sleep(80);
      }
      if (ref === undefined) {
        return Response.json(subagentListPayload());
      }
      return Response.json(subagentDetailPayload());
    }
    if (url.pathname.endsWith("/sessions/s1")) {
      return Response.json({
        sessionId: "s1",
        attemptId: "a1",
        instanceId: "i",
        nodeId: "n3",
        runId: "run-1",
        cwd: "/ws",
        status: "running",
        startedAt: "2026-11-17T00:00:00Z",
        finishedAt: null,
        eventCount: 2,
        archive: { status: "pending", sizeBytes: null, sha256: null },
      });
    }
    if (url.pathname.endsWith("/sessions/s1/events")) {
      return Response.json({
        items: [
          { seq: 1, ts: "2026-11-17T00:00:01Z", sessionId: "s1", attemptId: "a1", kind: "acp", event: "agent_message_chunk", message: "hi" },
        ],
        nextCursor: "1",
      });
    }
    if (url.pathname.endsWith("/sessions/s1/events/stream")) {
      const body = [
        'event: snapshot\nid: 1\ndata: {"events":[{"seq":1,"sessionId":"s1","attemptId":"a1","kind":"message","text":"hi"}],"reset":false}\n\n',
        'event: event\nid: 2\ndata: {"seq":2,"sessionId":"s1","attemptId":"a1","kind":"message","text":"yo"}\n\n',
      ].join("");
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    }
    if (url.pathname.endsWith("/sessions/s1/raw")) {
      return new Response("raw", {
        headers: {
          "content-type": "application/zstd",
          "content-length": "3",
          "x-checksum-sha256": "abc",
          etag: '"sha256-abc"',
        },
      });
    }
    return new Response(JSON.stringify({ error: { code: "not_found", message: "no" } }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  },
});

const base = `http://127.0.0.1:${server.port}/api/v1/observability`;

function makeClient(token: string | null = "token-1", timeoutMs = 500) {
  const targets = new Map<string, string>([["client-1", base]]);
  return createObservabilityClient({
    directory: {
      register: (id, url) => void targets.set(id, url),
      resolve: (id) => (targets.has(id) ? { url: targets.get(id) as string } : null),
    },
    credentials: { clientToken: async () => token },
    timeoutMs,
  });
}

afterAll(() => {
  server.stop(true);
});

describe("client 观测面 HTTP 适配器", () => {
  test("文件/会话请求带 token 与路径参数", async () => {
    const client = makeClient();
    const listing = await client.listFiles({ clientId: "client-1", runId: "run-1", root: "task-space", path: "reports" });
    expect(listing.entries[0]).toMatchObject({ name: "a.md", type: "file" });
    const content = await client.readFile({ clientId: "client-1", runId: "run-1", root: "task-space", path: "reports/a.md" });
    expect(content.content).toBe("# hi\n");
    const session = await client.getSession({ clientId: "client-1", sessionId: "s1" });
    expect(session.sessionId).toBe("s1");
    const page = await client.listEvents({ clientId: "client-1", sessionId: "s1" });
    expect(page.items[0]?.seq).toBe(1);
    const fileCall = seen.find((item) => item.path.includes("/runs/run-1/files?"));
    expect(fileCall?.auth).toBe("Bearer token-1");
    expect(fileCall?.path).toContain("root=task-space");
  });

  test("O-11 SSE 剥 sessionId/attemptId，透传 Last-Event-ID", async () => {
    const client = makeClient();
    const stream = await client.openEvents({ clientId: "client-1", sessionId: "s1", lastEventId: "1" });
    const text = await new Response(stream).text();
    expect(text).toContain("event: snapshot");
    expect(text).toContain('"text":"hi"');
    expect(text).not.toContain("sessionId");
    expect(text).not.toContain("attemptId");
    expect(seen.find((item) => item.path.endsWith("/events/stream"))?.lastEventId).toBe("1");
  });

  test("TC-IMG-001 图片原始读取：字节流、头校验与 413/415 映射", async () => {
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const client = makeClient();

    const runRaw = await client.readFileRaw({
      clientId: "client-1",
      runId: "run-1",
      root: "task-space",
      path: "reports/a.png",
    });
    expect(runRaw.mediaType).toBe("image/png");
    expect(runRaw.sizeBytes).toBe(8);
    expect([...new Uint8Array(await new Response(runRaw.stream).arrayBuffer())]).toEqual(png);
    const runCall = seen.find((item) => item.path.includes("/runs/run-1/files/raw?"));
    expect(runCall?.auth).toBe("Bearer token-1");
    expect(runCall?.path).toContain("root=task-space");
    expect(runCall?.path).toContain("path=reports%2Fa.png");

    const workspaceRaw = await client.readWorkspaceFileRaw({
      clientId: "client-1",
      path: "/Users/me/a.png",
    });
    expect(workspaceRaw.mediaType).toBe("image/png");
    expect(workspaceRaw.sizeBytes).toBe(8);
    expect([...new Uint8Array(await new Response(workspaceRaw.stream).arrayBuffer())]).toEqual(png);

    await expect(
      client.readFileRaw({ clientId: "client-1", runId: "run-413", root: "task-space", path: "a.png" }),
    ).rejects.toBeInstanceOf(PreviewImageTooLargeError);
    await expect(
      client.readFileRaw({ clientId: "client-1", runId: "run-415", root: "task-space", path: "a.png" }),
    ).rejects.toBeInstanceOf(UnsupportedFileError);
    await expect(
      client.readFileRaw({ clientId: "client-1", runId: "run-404", root: "task-space", path: "a.png" }),
    ).rejects.toMatchObject({ status: 404, clientCode: "run_not_found" });
    await expect(
      client.readWorkspaceFileRaw({ clientId: "client-1", path: "/missing" }),
    ).rejects.toMatchObject({ status: 404, clientCode: "file_not_found" });
    await expect(
      makeClient(null).readFileRaw({
        clientId: "client-1",
        runId: "run-1",
        root: "task-space",
        path: "a.png",
      }),
    ).rejects.toBeInstanceOf(ClientObservabilityUnauthorizedError);

    const rawResponse = (headers: Record<string, string>) =>
      createObservabilityClient({
        directory: { register: () => undefined, resolve: () => ({ url: base }) },
        credentials: { clientToken: async () => "token-1" },
        fetchImpl: (async () => new Response(new Uint8Array(png), { headers })) as unknown as typeof fetch,
      });
    await expect(
      rawResponse({ "content-type": "text/plain", "content-length": "8" }).readFileRaw({
        clientId: "client-1",
        runId: "run-1",
        root: "task-space",
        path: "a.png",
      }),
    ).rejects.toBeInstanceOf(UnsupportedFileError);
    await expect(
      rawResponse({ "content-type": "image/png", "content-length": "8388609" }).readFileRaw({
        clientId: "client-1",
        runId: "run-1",
        root: "task-space",
        path: "a.png",
      }),
    ).rejects.toBeInstanceOf(PreviewImageTooLargeError);
    await expect(
      rawResponse({ "content-type": "image/png" }).readFileRaw({
        clientId: "client-1",
        runId: "run-1",
        root: "task-space",
        path: "a.png",
      }),
    ).rejects.toBeInstanceOf(ClientObservabilityInvalidError);
  });

  test("raw 返回流与校验头", async () => {
    const client = makeClient();
    const raw = await client.openRaw({ clientId: "client-1", sessionId: "s1" });
    expect(raw.sizeBytes).toBe(3);
    expect(raw.sha256).toBe("abc");
    expect(raw.etag).toBe('"sha256-abc"');
    expect(await new Response(raw.stream).text()).toBe("raw");
  });

  test("错误映射：401/404/500/超时/缺地址/非法 URL", async () => {
    await expect(makeClient(null).listFiles({ clientId: "client-1", runId: "run-1", root: "task-space", path: "" }))
      .rejects.toBeInstanceOf(ClientObservabilityUnauthorizedError);
    await expect(makeClient().listFiles({ clientId: "client-1", runId: "run-404", root: "task-space", path: "" }))
      .rejects.toMatchObject({ status: 404, clientCode: "run_not_found" });
    await expect(makeClient().listFiles({ clientId: "client-1", runId: "run-500", root: "task-space", path: "" }))
      .rejects.toBeInstanceOf(ClientObservabilityUnavailableError);
    await expect(makeClient("token-1", 10).listFiles({ clientId: "client-1", runId: "run-slow", root: "task-space", path: "" }))
      .rejects.toBeInstanceOf(ClientObservabilityUnavailableError);
    await expect(makeClient().listFiles({ clientId: "unknown", runId: "run-1", root: "task-space", path: "" }))
      .rejects.toBeInstanceOf(ClientObservabilityUnavailableError);
    const bad = createObservabilityClient({
      directory: { register: () => undefined, resolve: () => ({ url: "ftp://example.com/x" }) },
      credentials: { clientToken: async () => null },
    });
    await expect(bad.listFiles({ clientId: "client-1", runId: "run-1", root: "task-space", path: "" }))
      .rejects.toBeInstanceOf(ClientObservabilityInvalidError);
  });

  test("连接失败归一为 unavailable（不是 500）", async () => {
    const client = createObservabilityClient({
      directory: { register: () => undefined, resolve: () => ({ url: "http://127.0.0.1:1" }) },
      credentials: { clientToken: async () => null },
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    });
    await expect(client.listFiles({ clientId: "c", runId: "r", root: "task-space", path: "" }))
      .rejects.toBeInstanceOf(ClientObservabilityUnavailableError);
  });


  test("工作区文件面：列目录、读文本、建目录与 4xx 映射", async () => {
    const client = makeClient();
    const home = await client.listDirectory({ clientId: "client-1" });
    expect(home).toEqual({
      home: "/Users/me",
      path: "/Users/me",
      entries: [
        { name: "projects", type: "dir", sizeBytes: null, modifiedAt: "2026-12-19T00:00:00Z" },
      ],
      truncated: false,
    });
    expect(seen.find((item) => item.path.endsWith("/workspace/files"))?.path).not.toContain("path=");

    const listing = await client.listDirectory({ clientId: "client-1", path: "/Users/me/projects" });
    expect(listing.path).toBe("/Users/me/projects");
    expect(
      seen.find((item) => item.path.includes("/workspace/files?") && item.path.includes("path="))?.path,
    ).toContain("path=%2FUsers%2Fme%2Fprojects");

    const content = await client.readWorkspaceFile({
      clientId: "client-1",
      path: "/Users/me/projects/a.md",
    });
    expect(content).toMatchObject({
      path: "/Users/me/projects/a.md",
      name: "a.md",
      content: "hi\n",
      encoding: "utf-8",
      binary: false,
      truncated: false,
    });

    const created = await client.createDirectory({ clientId: "client-1", path: "/Users/me/new" });
    expect(created).toEqual({ path: "/Users/me/new" });
    const post = seen.filter((item) => item.method === "POST").at(-1);
    expect(post?.path).toBe("/api/v1/observability/workspace/directories");
    expect(JSON.parse(post!.body)).toEqual({ path: "/Users/me/new" });

    await expect(
      client.readWorkspaceFile({ clientId: "client-1", path: "/missing" }),
    ).rejects.toMatchObject({ status: 404, clientCode: "file_not_found" });
    await expect(
      client.createDirectory({ clientId: "client-1", path: "/Users/me/existing" }),
    ).rejects.toMatchObject({ status: 409, clientCode: "path_exists" });
    await expect(makeClient(null).listDirectory({ clientId: "client-1" }))
      .rejects.toBeInstanceOf(ClientObservabilityUnauthorizedError);
  });

  test("工作区文本 JSON 转义后可超过 2 MiB（默认上限 8 MiB）", async () => {
    const content = '"'.repeat(1024 * 1024);
    const payload = {
      path: "/Users/me/quotes.txt",
      name: "quotes.txt",
      sizeBytes: content.length,
      modifiedAt: "2026-12-19T00:00:00Z",
      content,
      encoding: "utf-8",
      binary: false,
      truncated: false,
    };
    expect(JSON.stringify(payload).length).toBeGreaterThan(2 * 1024 * 1024);
    const client = createObservabilityClient({
      directory: { register: () => undefined, resolve: () => ({ url: base }) },
      credentials: { clientToken: async () => "token-1" },
      fetchImpl: (async () =>
        new Response(JSON.stringify(payload), {
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    });
    const result = await client.readWorkspaceFile({
      clientId: "client-1",
      path: payload.path,
    });
    expect(result.content).toBe(content);
    expect(result.sizeBytes).toBe(1024 * 1024);
  });

  test("工作区文件面响应缺字段归为 invalid", async () => {
    const invalid = createObservabilityClient({
      directory: { register: () => undefined, resolve: () => ({ url: base }) },
      credentials: { clientToken: async () => "token-1" },
      fetchImpl: (async () => Response.json({ home: "/h", path: "/h" })) as unknown as typeof fetch,
    });
    await expect(invalid.listDirectory({ clientId: "client-1" }))
      .rejects.toBeInstanceOf(ClientObservabilityInvalidError);
  });

  test("O-02 反查运行中 sessionId", async () => {
    const client = makeClient();
    const sessionId = await client.findSession({ clientId: "client-1", runId: "run-1", nodeId: "n3", taskId: "task-1" });
    expect(sessionId).toBe("s1");
    const call = seen.find((item) => item.path.includes("/attempts?"));
    expect(call?.path).toContain("runId=run-1");
    expect(call?.path).toContain("nodeId=n3");
    expect(call?.path).toContain("taskId=task-1");
  });

  test("TC-RUN-064 O-13/O-14 URL/query/编码、DTO 映射与内部字段剥离", async () => {
    const client = makeClient();
    const list = await client.listSubagents({
      clientId: "client-1",
      sessionId: "s1",
      createdAfter: "2026-12-27T22:00:00.000Z",
      createdBefore: "2026-12-27T23:00:00.000Z",
      cursor: "0",
      limit: 50,
    });
    expect(list.items).toHaveLength(2);
    expect(list.items[0]).toEqual(subagentSummary());
    expect(list.items[1]).toMatchObject({
      subagentRef: "sa_BbCdEf0123456789-_XyZ2",
      name: "t2",
      state: "completed",
      endReason: "completed",
      depth: 2,
      path: ["t1", "t2"],
      parentRef: SUBAGENT_REF,
    });
    expect(list.nextCursor).toBe("2");
    expect(list.truncated).toBe(false);
    expect(list).not.toHaveProperty("sessionId");
    expect(JSON.stringify(list)).not.toMatch(/sessionId|attemptId|childId|rootSessionId|leak-/);
    const listCall = seen.filter((item) => item.path.includes("/sessions/s1/subagents?")).at(-1);
    expect(listCall?.auth).toBe("Bearer token-1");
    const listQuery = new URL(`http://x${listCall?.path ?? ""}`).searchParams;
    expect(listQuery.get("createdAfter")).toBe("2026-12-27T22:00:00.000Z");
    expect(listQuery.get("createdBefore")).toBe("2026-12-27T23:00:00.000Z");
    expect(listQuery.get("cursor")).toBe("0");
    expect(listQuery.get("limit")).toBe("50");

    const detail = await client.getSubagent({
      clientId: "client-1",
      sessionId: "s1",
      subagentRef: SUBAGENT_REF,
      createdAfter: "2026-12-27T22:00:00.000Z",
      createdBefore: "2026-12-27T23:00:00.000Z",
      cursor: "2",
      limit: 50,
    });
    expect(detail.subagent).toEqual(subagentSummary());
    expect(detail.output).toEqual({ text: "最终输出", truncated: false, originalBytes: 12 });
    expect(detail.error).toEqual({
      kind: "error",
      code: "AUTH",
      message: "401: unauthorized",
      truncated: false,
      originalBytes: 18,
    });
    expect(detail.usage).toEqual({
      inputTokens: 12000,
      outputTokens: 3400,
      totalTokens: 15400,
      cacheReadTokens: 228352,
    });
    expect(detail.eventCount).toBe(3);
    expect(detail.eventsTruncated).toBe(false);
    expect(detail.events.nextCursor).toBe("3");
    expect(detail.events.items[0]).toEqual({
      seq: 1,
      ts: "2026-12-27T22:15:03.000Z",
      kind: "message",
      event: "agent_message_chunk",
      message: "hello",
    });
    expect(detail.events.items[1]?.tool).toEqual({
      name: "browser",
      status: "in_progress",
      input: {
        path: "/work",
        nested: { keep: true },
        list: [{ ok: 1 }],
      },
      output: "output preview",
    });
    expect(detail.events.items[1]?.data).toEqual({ turn: 1, step: 2 });
    expect(detail.events.items[2]).toMatchObject({
      seq: 3,
      stopReason: "error",
      error: { code: "E", message: "failed", truncated: false, originalBytes: 6 },
      usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, cacheReadTokens: 4 },
      truncated: true,
      originalBytes: 100,
    });
    expect(JSON.stringify(detail)).not.toMatch(/sessionId|attemptId|childId|rootSessionId|leak-/);
    const detailCall = seen.filter((item) => item.path.includes(`/sessions/s1/subagents/${SUBAGENT_REF}?`)).at(-1);
    const detailQuery = new URL(`http://x${detailCall?.path ?? ""}`).searchParams;
    expect(detailQuery.get("cursor")).toBe("2");
    expect(detailQuery.get("limit")).toBe("50");
    expect(detailQuery.get("createdAfter")).toBe("2026-12-27T22:00:00.000Z");
  });

  test("O-13/O-14 URL 组件编码与缺字段 invalid", async () => {
    const urls: string[] = [];
    const client = createObservabilityClient({
      directory: { register: () => undefined, resolve: () => ({ url: base }) },
      credentials: { clientToken: async () => "token-1" },
      fetchImpl: (async (input: RequestInfo | URL) => {
        const url = String(input);
        urls.push(url);
        if (url.includes("/subagents/sa_")) {
          return Response.json({
            subagent: subagentSummary(),
            output: null,
            error: null,
            usage: null,
            eventCount: 0,
            eventsTruncated: false,
            events: { items: [] },
          });
        }
        return Response.json({ items: [], truncated: false });
      }) as unknown as typeof fetch,
    });
    const listed = await client.listSubagents({
      clientId: "client-1",
      sessionId: "s 1/x",
      limit: 200,
    });
    expect(listed).toEqual({ items: [], truncated: false });
    expect(urls[0]).toContain("/sessions/s%201%2Fx/subagents?limit=200");
    const detail = await client.getSubagent({
      clientId: "client-1",
      sessionId: "s 1/x",
      subagentRef: SUBAGENT_REF,
    });
    expect(detail.subagent).toEqual(subagentSummary());
    expect(urls[1]).toContain(`/sessions/s%201%2Fx/subagents/${SUBAGENT_REF}`);

    const invalidClient = (payload: unknown) =>
      createObservabilityClient({
        directory: { register: () => undefined, resolve: () => ({ url: base }) },
        credentials: { clientToken: async () => "token-1" },
        fetchImpl: (async () => Response.json(payload)) as unknown as typeof fetch,
      });
    await expect(
      invalidClient({ items: [], truncated: false }).listSubagents({ clientId: "client-1", sessionId: "s1" }).then(() => null),
    ).resolves.toBeNull();
    await expect(
      invalidClient({ items: [subagentSummary({ label: undefined })], truncated: false })
        .listSubagents({ clientId: "client-1", sessionId: "s1" }),
    ).rejects.toBeInstanceOf(ClientObservabilityInvalidError);
    await expect(
      invalidClient({ items: [{ ...subagentSummary(), state: "running" }], truncated: false })
        .listSubagents({ clientId: "client-1", sessionId: "s1" }),
    ).rejects.toBeInstanceOf(ClientObservabilityInvalidError);
    await expect(
      invalidClient({ items: [], truncated: false }).getSubagent({
        clientId: "client-1",
        sessionId: "s1",
        subagentRef: SUBAGENT_REF,
      }),
    ).rejects.toBeInstanceOf(ClientObservabilityInvalidError);
    await expect(
      invalidClient({
        subagent: subagentSummary(),
        output: null,
        error: null,
        usage: { inputTokens: "bad" },
        eventCount: 0,
        eventsTruncated: false,
        events: { items: [] },
      }).getSubagent({ clientId: "client-1", sessionId: "s1", subagentRef: SUBAGENT_REF }),
    ).rejects.toBeInstanceOf(ClientObservabilityInvalidError);
    await expect(
      invalidClient({
        subagent: subagentSummary(),
        output: null,
        error: null,
        usage: null,
        eventCount: 1,
        eventsTruncated: false,
        events: {
          items: [{ seq: 1, ts: "t", kind: "message", event: "agent_message_chunk", message: "hi", tool: { status: "weird" } }],
        },
      }).getSubagent({ clientId: "client-1", sessionId: "s1", subagentRef: SUBAGENT_REF }),
    ).rejects.toBeInstanceOf(ClientObservabilityInvalidError);
  });

  test("O-13/O-14 4xx 保留状态/码与 details 白名单，5xx/超时映射", async () => {
    const client = makeClient();
    await expect(
      client.listSubagents({ clientId: "client-1", sessionId: "s-gone" }),
    ).rejects.toMatchObject({
      status: 410,
      clientCode: "observation_gone",
      details: { reason: "log_missing" },
      clientDetails: { reason: "log_missing" },
    });
    const goneError = (await client
      .listSubagents({ clientId: "client-1", sessionId: "s-gone" })
      .catch((error: unknown) => error)) as ClientObservabilityHttpError;
    expect(JSON.stringify(goneError.details)).not.toContain("s-gone");

    const subagentGone = (await client
      .getSubagent({ clientId: "client-1", sessionId: "s-gone-subagent", subagentRef: SUBAGENT_REF })
      .catch((error: unknown) => error)) as ClientObservabilityHttpError;
    expect(subagentGone).toMatchObject({
      status: 410,
      clientCode: "subagent_gone",
      details: { reason: "external_mode" },
    });
    expect(JSON.stringify(subagentGone.details)).not.toContain("leak-child");

    const unreadable = (await client
      .getSubagent({ clientId: "client-1", sessionId: "s-unreadable", subagentRef: SUBAGENT_REF })
      .catch((error: unknown) => error)) as ClientObservabilityHttpError;
    expect(unreadable).toMatchObject({
      status: 422,
      clientCode: "subagent_unreadable",
      details: { scope: "subagent", reason: "corrupt_log" },
    });
    expect(JSON.stringify(unreadable.details)).not.toContain("/secret");
    const rootUnreadable = (await client
      .listSubagents({ clientId: "client-1", sessionId: "s-unreadable" })
      .catch((error: unknown) => error)) as ClientObservabilityHttpError;
    expect(rootUnreadable).toMatchObject({
      status: 422,
      clientCode: "subagent_unreadable",
      details: { scope: "root", reason: "corrupt_log" },
    });

    await expect(
      client.getSubagent({ clientId: "client-1", sessionId: "s-404", subagentRef: SUBAGENT_REF }),
    ).rejects.toMatchObject({ status: 404, clientCode: "subagent_not_found" });
    await expect(
      client.listSubagents({ clientId: "client-1", sessionId: "s-401" }),
    ).rejects.toBeInstanceOf(ClientObservabilityUnauthorizedError);
    await expect(
      client.listSubagents({ clientId: "client-1", sessionId: "s-500" }),
    ).rejects.toBeInstanceOf(ClientObservabilityUnavailableError);
    await expect(
      makeClient("token-1", 10).listSubagents({ clientId: "client-1", sessionId: "s-slow" }),
    ).rejects.toBeInstanceOf(ClientObservabilityUnavailableError);
    await expect(
      makeClient(null).getSubagent({ clientId: "client-1", sessionId: "s1", subagentRef: SUBAGENT_REF }),
    ).rejects.toBeInstanceOf(ClientObservabilityUnauthorizedError);
  });

});
