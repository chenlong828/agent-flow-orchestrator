import { describe, expect, test } from "bun:test";
import {
  ClientObservabilityHttpError,
  NotFoundError,
  SessionNotLinkedError,
  ValidationError,
  type ClientSubagentDetail,
  type ClientSubagentList,
  type ClientSubagentSummary,
} from "../../../src/core/kernel/index.ts";
import { createClientObservabilityQueries } from "../../../src/components/run/client-observability.ts";
import type { RunRuntime } from "../../../src/components/run/runtime.ts";

const run = { id: "run-1", client_id: "client-1" };

type NodeRow = {
  run_id: string;
  node_id: string;
  visit: number;
  session_id: string | null;
  task_id: string | null;
  created_at: string;
  dispatched_at: string;
  finished_at: string | null;
};

const node: NodeRow = {
  run_id: "run-1",
  node_id: "n3",
  visit: 2,
  session_id: "s1",
  task_id: "task-1",
  created_at: "2026-11-17T10:00:00.000Z",
  dispatched_at: "2026-11-17T10:00:01.000Z",
  finished_at: null,
};

const REF_ACTIVE = "sa_AbCdEf0123456789-_XyZ1";
const REF_DONE = "sa_BbCdEf0123456789-_XyZ2";
const REF_NESTED = "sa_CbCdEf0123456789-_XyZ3";

type RuntimeOptions = {
  sessionId?: string | null;
  capabilities?: string[];
  lastPollAt?: string | null;
  row?: Partial<NodeRow> | null;
  listNodes?: unknown[];
  run?: Record<string, unknown>;
  graphNodes?: string[];
  findSession?: (input: unknown) => Promise<string | null>;
  listSubagents?: (input: unknown) => Promise<ClientSubagentList>;
  getSubagent?: (input: unknown) => Promise<ClientSubagentDetail>;
  presenceCalls?: string[][];
  findNode?: (input: { nodeId: string; visit?: number }) => Promise<NodeRow | null> | NodeRow | null;
};

function summary(overrides: Partial<ClientSubagentSummary> = {}): ClientSubagentSummary {
  return {
    subagentRef: REF_ACTIVE,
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
    createdAt: "2026-12-27T10:15:00.000Z",
    startedAt: "2026-12-27T10:15:01.000Z",
    finishedAt: null,
    lastEventAt: "2026-12-27T10:20:00.000Z",
    turnCount: 1,
    ...overrides,
  };
}

function runtimeWith(overrides: RuntimeOptions = {}): RunRuntime {
  const currentNode = overrides.row === null
    ? null
    : {
      ...node,
      session_id: overrides.sessionId === undefined ? node.session_id : overrides.sessionId,
      ...(overrides.row ?? {}),
    };
  const graph = {
    stages: [],
    nodes: (overrides.graphNodes ?? ["n3"]).map((id) => ({
      id,
      type: "agent",
      name: id,
      stageId: "s1",
      expertId: null,
    })),
    edges: [],
  };
  const runRow = { ...run, graph_snapshot: graph, ...(overrides.run ?? {}) };
  const capabilities = overrides.capabilities ?? ["file-preview-images"];
  const lastPollAt = overrides.lastPollAt === undefined ? "2026-11-17T11:00:00Z" : overrides.lastPollAt;
  return {
    deps: {
      clock: { now: () => new Date("2026-11-17T12:00:00Z") },
      db: {},
      scheduler: {
        presence: async (clientIds: string[]) => {
          overrides.presenceCalls?.push(clientIds);
          return clientIds.map((clientId) => ({
            clientId,
            lastPollAt,
            free: 1,
            running: 0,
            capabilities,
          }));
        },
      },
      clientFiles: {
        listFiles: async () => ({
          entries: [
            { name: "a.md", type: "file", sizeBytes: 5, modifiedAt: "2026-11-17T11:00:00Z" },
            { name: ".secret.txt", type: "file", sizeBytes: 2, modifiedAt: "2026-11-17T11:00:00Z" },
            { name: "pixel.avif", type: "file", sizeBytes: 317, modifiedAt: "2026-11-17T11:00:00Z" },
          ],
          truncated: false,
        }),
        readFile: async () => ({
          name: "big.ts",
          sizeBytes: 2_000_000,
          modifiedAt: "2026-11-17T11:00:00Z",
          content: "const a = 1;",
          encoding: "utf-8" as const,
          binary: false,
          truncated: true,
        }),
        readFileRaw: async () => ({
          stream: new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
            .body as ReadableStream<Uint8Array>,
          sizeBytes: 8,
          mediaType: "image/png",
        }),
      },
      clientSessions: {
        findSession: overrides.findSession ?? (async () => null),
        getSession: async () => ({
          sessionId: "s1",
          attemptId: "a1",
          instanceId: "i1",
          nodeId: "n3",
          runId: "run-1",
          cwd: "/ws",
          status: "running",
          startedAt: "2026-11-17T11:00:00Z",
          finishedAt: null,
          eventCount: 2,
          archive: { status: "pending", sizeBytes: null, sha256: null },
        }),
        listEvents: async () => ({
          items: [
            { seq: 1, ts: "t", sessionId: "s1", attemptId: "a1", kind: "acp", event: "agent_message_chunk", message: "hi", data: { sessionId: "s1", attemptId: "a1", acpType: "x" } },
          ],
          nextCursor: "1",
        }),
        openEvents: async () => new Response("event: snapshot\n\n").body as ReadableStream<Uint8Array>,
        openRaw: async () => ({
          stream: new Response("raw").body as ReadableStream<Uint8Array>,
          sizeBytes: 3,
          sha256: "abc",
          etag: '"sha256-abc"',
        }),
        listSubagents: overrides.listSubagents ?? (async () => ({ items: [], truncated: false })),
        getSubagent: overrides.getSubagent ?? (async () => ({
          subagent: summary(),
          output: null,
          error: null,
          usage: null,
          eventCount: 0,
          eventsTruncated: false,
          events: { items: [] },
        })),
      },
    },
    loadRun: async () => runRow,
    graphFor: () => graph,
    store: {
      findNode: async (_db: unknown, _runId: string, nodeId: string, visit?: number) => {
        if (overrides.findNode !== undefined) return overrides.findNode({ nodeId, visit });
        return currentNode;
      },
      findNodeByTask: async (_db: unknown, taskId: string) => (taskId === "task-1" ? currentNode : null),
      listNodes: async () => overrides.listNodes ?? (currentNode === null ? [] : [currentNode]),
    },
  } as unknown as RunRuntime;
}

describe("run client 观测查询", () => {
  test("文件映射 path/hidden/language/truncated", async () => {
    const queries = createClientObservabilityQueries(runtimeWith());
    const listing = await queries.listFiles({ runId: "run-1", root: "task-space", path: "" });
    expect(listing.entries[0]).toMatchObject({
      name: "a.md",
      path: "a.md",
      hidden: false,
      language: "markdown",
      contentType: "text/markdown; charset=utf-8",
    });
    expect(listing.entries[1]?.hidden).toBe(true);
    expect(listing.entries[2]).toMatchObject({
      name: "pixel.avif",
      previewable: false,
      contentType: null,
      language: null,
    });
    const content = await queries.readFile({ runId: "run-1", root: "task-space", path: "big.ts" });
    expect(content).toMatchObject({ truncated: true, reason: "too_large", language: "typescript" });
  });

  test("TC-IMG-002 图片原始读取：成功返回字节流", async () => {
    const queries = createClientObservabilityQueries(runtimeWith());
    const raw = await queries.readFileRaw({ runId: "run-1", root: "task-space", path: "img/a.png" });
    expect(raw).toMatchObject({
      runId: "run-1",
      root: "task-space",
      path: "img/a.png",
      name: "a.png",
      sizeBytes: 8,
      mediaType: "image/png",
    });
    expect([...new Uint8Array(await new Response(raw.stream).arrayBuffer())]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
  });

  test("TC-IMG-004 图片原始读取：能力缺失与非法路径", async () => {
    const queries = createClientObservabilityQueries(runtimeWith());
    await expect(
      queries.readFileRaw({ runId: "run-1", root: "task-space", path: "" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      queries.readFileRaw({ runId: "run-1", root: "task-space", path: "../x.png" }),
    ).rejects.toBeInstanceOf(ValidationError);

    const missing = createClientObservabilityQueries(runtimeWith({ capabilities: [] }));
    await expect(
      missing.readFileRaw({ runId: "run-1", root: "task-space", path: "a.png" }),
    ).rejects.toMatchObject({
      code: "client_unsupported",
      details: { capability: "file-preview-images", reason: "capability_missing" },
    });

    const unseen = createClientObservabilityQueries(runtimeWith({ capabilities: [], lastPollAt: null }));
    await expect(
      unseen.readFileRaw({ runId: "run-1", root: "task-space", path: "a.png" }),
    ).rejects.toMatchObject({
      code: "client_unsupported",
      details: { capability: "file-preview-images", reason: "client_not_seen" },
    });
  });

  test("session 详情/事件不泄露 sessionId/attemptId", async () => {
    const queries = createClientObservabilityQueries(runtimeWith());
    const session = await queries.getSession({ runId: "run-1", nodeId: "n3" });
    expect(session).not.toHaveProperty("sessionId");
    expect(session).toMatchObject({ runId: "run-1", nodeId: "n3", visit: 2, status: "running" });
    const page = await queries.listSessionEvents({ runId: "run-1", nodeId: "n3" });
    expect(page.items[0]).not.toHaveProperty("sessionId");
    expect(page.items[0]).not.toHaveProperty("attemptId");
    expect(page.items[0]?.data).toEqual({ acpType: "x" });
    const runId = await queries.runIdForTask("task-1");
    expect(runId).toBe("run-1");
    expect(await queries.runIdForTask("unknown")).toBeNull();
  });


  test("运行中 session_id 为空时用 task_id 反查 O-02", async () => {
    const runtime = runtimeWith({ sessionId: null });
    const sessions = (runtime as any).deps.clientSessions;
    sessions.findSession = async (input: any) => {
      expect(input).toMatchObject({ clientId: "client-1", runId: "run-1", nodeId: "n3", taskId: "task-1" });
      return "s1";
    };
    const queries = createClientObservabilityQueries(runtime);
    const session = await queries.getSession({ runId: "run-1", nodeId: "n3" });
    expect(session).toMatchObject({ runId: "run-1", nodeId: "n3", visit: 2, status: "running" });
  });

  test("节点未关联 session 返回 session_not_linked", async () => {
    const queries = createClientObservabilityQueries(runtimeWith({ sessionId: null }));
    await expect(queries.getSession({ runId: "run-1", nodeId: "n3" })).rejects.toBeInstanceOf(SessionNotLinkedError);
  });
});

describe("节点子代理观测代理（subagent-observability-v1）", () => {
  test("TC-RUN-059 API-88 列表成功、递归顺序、visit 窗口与空态", async () => {
    const captured: unknown[] = [];
    const rows = [
      { ...node, visit: 1, created_at: "2026-12-27T09:00:00.000Z" },
      { ...node, visit: 2, created_at: "2026-12-27T10:00:00.000Z", finished_at: null },
      { ...node, visit: 3, created_at: "2026-12-27T13:00:00.000Z", finished_at: null },
    ];
    const maliciousItems = [
      {
        ...summary(),
        sessionId: "leak-session",
        attemptId: "leak-attempt",
        childId: "leak-child",
        rootSessionId: "leak-root",
        unknownField: "drop",
      },
      {
        ...summary({
          subagentRef: REF_DONE,
          name: "t2",
          label: "任务二",
          state: "completed",
          endReason: "completed",
          finishedAt: "2026-12-27T11:30:00.000Z",
        }),
        childId: "leak-child-2",
      },
      {
        ...summary({
          subagentRef: REF_NESTED,
          name: "t3",
          label: "嵌套",
          depth: 2,
          path: ["t1", "t3"],
          parentRef: REF_ACTIVE,
          state: "failed",
          endReason: "max-tokens",
          availability: "corrupt",
        }),
        extra: "drop",
      },
    ];
    const runtime = runtimeWith({
      row: { visit: 2, created_at: "2026-12-27T10:00:00.000Z", finished_at: null },
      listNodes: rows,
      capabilities: ["file-preview-images", "subagent-observability"],
      listSubagents: async (input) => {
        captured.push(input);
        return { items: maliciousItems as unknown as ClientSubagentSummary[], nextCursor: "100", truncated: false };
      },
    });
    const queries = createClientObservabilityQueries(runtime);
    const listed = await queries.listNodeSubagents({
      runId: "run-1",
      nodeId: "n3",
      visit: 2,
      cursor: "0",
      limit: 50,
    });
    expect(captured[0]).toEqual({
      clientId: "client-1",
      sessionId: "s1",
      createdAfter: "2026-12-27T10:00:00.000Z",
      createdBefore: "2026-12-27T13:00:00.000Z",
      cursor: "0",
      limit: 50,
    });
    expect(listed).toEqual({
      runId: "run-1",
      nodeId: "n3",
      visit: 2,
      sessionLinked: true,
      items: [
        summary(),
        summary({
          subagentRef: REF_DONE,
          name: "t2",
          label: "任务二",
          state: "completed",
          endReason: "completed",
          finishedAt: "2026-12-27T11:30:00.000Z",
        }),
        summary({
          subagentRef: REF_NESTED,
          name: "t3",
          label: "嵌套",
          depth: 2,
          path: ["t1", "t3"],
          parentRef: REF_ACTIVE,
          state: "failed",
          endReason: "max-tokens",
          availability: "corrupt",
        }),
      ],
      nextCursor: "100",
      truncated: false,
      fetchedAt: "2026-11-17T12:00:00.000Z",
    });
    expect(listed).not.toHaveProperty("sessionId");
    expect(JSON.stringify(listed)).not.toMatch(/sessionId|attemptId|childId|rootSessionId|leak-|unknownField/);

    const defaultVisit = await queries.listNodeSubagents({ runId: "run-1", nodeId: "n3" });
    expect(defaultVisit.visit).toBe(2);
    expect(captured[1]).toEqual({
      clientId: "client-1",
      sessionId: "s1",
      createdAfter: "2026-12-27T10:00:00.000Z",
      createdBefore: "2026-12-27T13:00:00.000Z",
    });
    expect(captured[1]).not.toHaveProperty("cursor");
    expect(captured[1]).not.toHaveProperty("limit");

    const presence: string[][] = [];
    const newEndpointCalls: unknown[] = [];
    const dispatcher = async (input: unknown) => {
      newEndpointCalls.push(input);
      return { items: [], truncated: false };
    };
    const emptyQueries = createClientObservabilityQueries(runtimeWith({
      row: null,
      capabilities: [],
      lastPollAt: null,
      presenceCalls: presence,
      listSubagents: dispatcher,
      getSubagent: async (input) => {
        newEndpointCalls.push(input);
        throw new Error("不应调用");
      },
    }));
    const empty = await emptyQueries.listNodeSubagents({ runId: "run-1", nodeId: "n3" });
    expect(empty).toEqual({
      runId: "run-1",
      nodeId: "n3",
      visit: null,
      sessionLinked: false,
      items: [],
      truncated: false,
      fetchedAt: "2026-11-17T12:00:00.000Z",
    });
    await expect(emptyQueries.getNodeSubagent({
      runId: "run-1",
      nodeId: "n3",
      subagentRef: REF_ACTIVE,
    })).rejects.toBeInstanceOf(SessionNotLinkedError);
    expect(presence).toHaveLength(0);
    expect(newEndpointCalls).toHaveLength(0);

    const unlinkedQueries = createClientObservabilityQueries(runtimeWith({
      row: { session_id: null, task_id: null },
      capabilities: [],
      lastPollAt: null,
      presenceCalls: presence,
      listSubagents: dispatcher,
    }));
    const unlinked = await unlinkedQueries.listNodeSubagents({ runId: "run-1", nodeId: "n3" });
    expect(unlinked).toMatchObject({ visit: 2, sessionLinked: false, items: [], truncated: false });
    await expect(unlinkedQueries.getNodeSubagent({
      runId: "run-1",
      nodeId: "n3",
      subagentRef: REF_ACTIVE,
    })).rejects.toBeInstanceOf(SessionNotLinkedError);
    expect(presence).toHaveLength(0);

    const o2Calls: unknown[] = [];
    const noSessionQueries = createClientObservabilityQueries(runtimeWith({
      row: { session_id: null, task_id: "task-1" },
      capabilities: [],
      lastPollAt: null,
      presenceCalls: presence,
      findSession: async (input) => {
        o2Calls.push(input);
        return null;
      },
      listSubagents: dispatcher,
    }));
    const viaO2Empty = await noSessionQueries.listNodeSubagents({ runId: "run-1", nodeId: "n3" });
    expect(viaO2Empty).toMatchObject({ visit: 2, sessionLinked: false, items: [] });
    expect(o2Calls[0]).toEqual({ clientId: "client-1", runId: "run-1", nodeId: "n3", taskId: "task-1" });
    expect(presence).toHaveLength(0);

    const o2NewEndpoint: unknown[] = [];
    const o2Queries = createClientObservabilityQueries(runtimeWith({
      row: { session_id: null, task_id: "task-1" },
      capabilities: ["subagent-observability"],
      findSession: async () => "s-from-o2",
      listSubagents: async (input) => {
        o2NewEndpoint.push(input);
        return { items: [], truncated: false };
      },
    }));
    const viaO2 = await o2Queries.listNodeSubagents({ runId: "run-1", nodeId: "n3" });
    expect(viaO2).toMatchObject({ sessionLinked: true, visit: 2 });
    expect(o2NewEndpoint[0]).toMatchObject({ sessionId: "s-from-o2" });

    const missingNodeQueries = createClientObservabilityQueries(runtimeWith({
      row: null,
      graphNodes: [],
      capabilities: ["subagent-observability"],
    }));
    await expect(
      missingNodeQueries.listNodeSubagents({ runId: "run-1", nodeId: "n3" }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      missingNodeQueries.getNodeSubagent({ runId: "run-1", nodeId: "n3", subagentRef: REF_ACTIVE }),
    ).rejects.toBeInstanceOf(NotFoundError);

    const explicitVisitQueries = createClientObservabilityQueries(runtimeWith({
      findNode: ({ visit }) => (visit === 9 ? null : { ...node, visit: 2 }),
      capabilities: ["subagent-observability"],
    }));
    await expect(
      explicitVisitQueries.listNodeSubagents({ runId: "run-1", nodeId: "n3", visit: 9 }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      explicitVisitQueries.getNodeSubagent({
        runId: "run-1",
        nodeId: "n3",
        visit: 9,
        subagentRef: REF_ACTIVE,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  test("TC-RUN-060 API-89 详情/事件映射、内部标识剥离与错误透传", async () => {
    const captured: unknown[] = [];
    const maliciousDetail = {
      subagent: {
        ...summary(),
        sessionId: "leak-session",
        attemptId: "leak-attempt",
        childId: "leak-child",
        rootSessionId: "leak-root",
        unknownField: "drop",
      },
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
      eventCount: 2,
      eventsTruncated: true,
      events: {
        items: [
          {
            seq: 1,
            ts: "2026-12-27T10:15:02.000Z",
            kind: "message",
            event: "agent_message_chunk",
            message: "hello",
            sessionId: "leak-session",
            unknownField: "drop",
          },
          {
            seq: 2,
            ts: "2026-12-27T10:15:03.000Z",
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
                list: [{ childId: "leak-child", ok: 1 }],
              },
              output: "ok",
              unknownField: "drop",
            },
            usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, cacheReadTokens: 4, unknownField: 5 },
            error: {
              code: "E",
              message: "failed",
              truncated: false,
              originalBytes: 6,
              sessionId: "leak-session",
              unknownField: "drop",
            },
            data: { turn: 1, step: 2, sessionId: "leak-session", unknownField: "drop" },
            truncated: true,
            originalBytes: 50,
            unknownField: "drop",
          },
        ],
        nextCursor: "2",
        sessionId: "leak-session",
      },
    } as unknown as ClientSubagentDetail;
    const runtime = runtimeWith({
      row: { visit: 2, created_at: "2026-12-27T10:00:00.000Z", finished_at: "2026-12-27T12:00:00.000Z" },
      capabilities: ["subagent-observability"],
      getSubagent: async (input) => {
        captured.push(input);
        return maliciousDetail;
      },
    });
    const queries = createClientObservabilityQueries(runtime);
    const detail = await queries.getNodeSubagent({
      runId: "run-1",
      nodeId: "n3",
      visit: 2,
      subagentRef: REF_ACTIVE,
      cursor: "1",
      limit: 20,
    });
    expect(captured[0]).toEqual({
      clientId: "client-1",
      sessionId: "s1",
      subagentRef: REF_ACTIVE,
      createdAfter: "2026-12-27T10:00:00.000Z",
      createdBefore: "2026-12-27T12:00:00.000Z",
      cursor: "1",
      limit: 20,
    });
    expect(detail).toMatchObject({
      runId: "run-1",
      nodeId: "n3",
      visit: 2,
      eventCount: 2,
      eventsTruncated: true,
      fetchedAt: "2026-11-17T12:00:00.000Z",
    });
    expect(detail.subagent).toEqual(summary());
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
    expect(detail.events.nextCursor).toBe("2");
    expect(detail.events.items[0]).toEqual({
      seq: 1,
      ts: "2026-12-27T10:15:02.000Z",
      kind: "message",
      event: "agent_message_chunk",
      message: "hello",
    });
    expect(detail.events.items[1]).toEqual({
      seq: 2,
      ts: "2026-12-27T10:15:03.000Z",
      kind: "tool_call",
      event: "tool_call",
      message: "tool call: browser",
      toolCallId: "call-1",
      tool: {
        name: "browser",
        status: "in_progress",
        input: { path: "/work", nested: { keep: true }, list: [{ ok: 1 }] },
        output: "ok",
      },
      usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3, cacheReadTokens: 4 },
      error: { code: "E", message: "failed", truncated: false, originalBytes: 6 },
      data: { turn: 1, step: 2 },
      truncated: true,
      originalBytes: 50,
    });
    expect(JSON.stringify(detail)).not.toMatch(/sessionId|attemptId|childId|rootSessionId|leak-|unknownField/);

    const passthrough = async (error: unknown) =>
      createClientObservabilityQueries(runtimeWith({
        capabilities: ["subagent-observability"],
        getSubagent: async () => {
          throw error;
        },
      })).getNodeSubagent({ runId: "run-1", nodeId: "n3", subagentRef: REF_ACTIVE });
    const notFound = new ClientObservabilityHttpError(404, "subagent_not_found", "not found");
    await expect(passthrough(notFound)).rejects.toBe(notFound);
    const gone = new ClientObservabilityHttpError(410, "subagent_gone", "gone", { reason: "external_mode" });
    await expect(passthrough(gone)).rejects.toMatchObject({
      status: 410,
      clientCode: "subagent_gone",
      details: { reason: "external_mode" },
    });
    const rootGone = new ClientObservabilityHttpError(410, "observation_gone", "gone");
    await expect(passthrough(rootGone)).rejects.toMatchObject({
      status: 410,
      clientCode: "observation_gone",
    });
    const unreadable = new ClientObservabilityHttpError(422, "subagent_unreadable", "bad", {
      scope: "subagent",
      reason: "corrupt_log",
    });
    await expect(passthrough(unreadable)).rejects.toMatchObject({
      status: 422,
      clientCode: "subagent_unreadable",
      details: { scope: "subagent", reason: "corrupt_log" },
    });

    const unlinkedQueries = createClientObservabilityQueries(runtimeWith({
      row: { session_id: null, task_id: null },
      capabilities: ["subagent-observability"],
    }));
    await expect(unlinkedQueries.getNodeSubagent({
      runId: "run-1",
      nodeId: "n3",
      subagentRef: REF_ACTIVE,
    })).rejects.toBeInstanceOf(SessionNotLinkedError);
  });

  test("TC-RUN-061 旧 client 能力门禁顺序与 API-50–53 回归", async () => {
    const presenceCalls: string[][] = [];
    const newCalls: unknown[] = [];
    const missingQueries = createClientObservabilityQueries(runtimeWith({
      capabilities: [],
      presenceCalls,
      listSubagents: async (input) => {
        newCalls.push(input);
        return { items: [], truncated: false };
      },
      getSubagent: async (input) => {
        newCalls.push(input);
        return {
          subagent: summary(),
          output: null,
          error: null,
          usage: null,
          eventCount: 0,
          eventsTruncated: false,
          events: { items: [] },
        };
      },
    }));
    await expect(
      missingQueries.listNodeSubagents({ runId: "run-1", nodeId: "n3" }),
    ).rejects.toMatchObject({
      code: "client_unsupported",
      details: { capability: "subagent-observability", reason: "capability_missing" },
    });
    await expect(
      missingQueries.getNodeSubagent({ runId: "run-1", nodeId: "n3", subagentRef: REF_ACTIVE }),
    ).rejects.toMatchObject({
      code: "client_unsupported",
      details: { capability: "subagent-observability", reason: "capability_missing" },
    });
    expect(presenceCalls).toEqual([["client-1"], ["client-1"]]);
    expect(newCalls).toHaveLength(0);

    const unseenQueries = createClientObservabilityQueries(runtimeWith({
      capabilities: [],
      lastPollAt: null,
      listSubagents: async (input) => {
        newCalls.push(input);
        return { items: [], truncated: false };
      },
    }));
    await expect(
      unseenQueries.listNodeSubagents({ runId: "run-1", nodeId: "n3" }),
    ).rejects.toMatchObject({
      code: "client_unsupported",
      details: { capability: "subagent-observability", reason: "client_not_seen" },
    });
    expect(newCalls).toHaveLength(0);

    const noSessionCalls: string[][] = [];
    const noSessionQueries = createClientObservabilityQueries(runtimeWith({
      row: { session_id: null, task_id: null },
      capabilities: [],
      lastPollAt: null,
      presenceCalls: noSessionCalls,
    }));
    const empty = await noSessionQueries.listNodeSubagents({ runId: "run-1", nodeId: "n3" });
    expect(empty).toMatchObject({ sessionLinked: false, items: [] });
    await expect(noSessionQueries.getNodeSubagent({
      runId: "run-1",
      nodeId: "n3",
      subagentRef: REF_ACTIVE,
    })).rejects.toBeInstanceOf(SessionNotLinkedError);
    expect(noSessionCalls).toHaveLength(0);

    const legacyQueries = createClientObservabilityQueries(runtimeWith({
      capabilities: [],
      lastPollAt: null,
    }));
    const session = await legacyQueries.getSession({ runId: "run-1", nodeId: "n3" });
    expect(session).toMatchObject({ runId: "run-1", nodeId: "n3", visit: 2, status: "running" });
    expect(session).not.toHaveProperty("sessionId");
    const events = await legacyQueries.listSessionEvents({ runId: "run-1", nodeId: "n3" });
    expect(events.items[0]).toEqual({ seq: 1, ts: "t", kind: "acp", event: "agent_message_chunk", message: "hi", data: { acpType: "x" } });
    const stream = await legacyQueries.openSessionEvents({ runId: "run-1", nodeId: "n3" });
    expect(await new Response(stream).text()).toContain("event: snapshot");
    const raw = await legacyQueries.openSessionRaw({ runId: "run-1", nodeId: "n3" });
    expect(raw).toMatchObject({ sizeBytes: 3, sha256: "abc", etag: '"sha256-abc"' });
    expect(await new Response(raw.stream).text()).toBe("raw");
  });

  test("TC-RUN-063 visit 窗口隔离：同根多 visit 与同 visit 多次 attempt", async () => {
    const rows = [
      { ...node, visit: 1, session_id: "s1", created_at: "2026-12-27T10:00:00.000Z", finished_at: null },
      { ...node, visit: 2, session_id: "s1", created_at: "2026-12-27T11:00:00.000Z", finished_at: "2026-12-27T12:00:00.000Z" },
      { ...node, visit: 3, session_id: "s1", created_at: "2026-12-27T12:30:00.000Z", finished_at: null },
    ];
    const allItems = [
      summary({ subagentRef: "sa_V1xxxxxxxxxxxxxxxxxxx1", createdAt: "2026-12-27T10:30:00.000Z" }),
      summary({ subagentRef: "sa_V2xxxxxxxxxxxxxxxxxxx2", createdAt: "2026-12-27T11:30:00.000Z" }),
      summary({ subagentRef: "sa_V3xxxxxxxxxxxxxxxxxxx3", createdAt: "2026-12-27T12:45:00.000Z" }),
    ];
    const inputs: any[] = [];
    const runtime = runtimeWith({
      findNode: ({ visit }) => rows.find((row) => row.visit === visit) ?? null,
      listNodes: rows,
      capabilities: ["subagent-observability"],
      listSubagents: async (input: any) => {
        inputs.push(input);
        const after = Date.parse(input.createdAfter);
        const before = input.createdBefore === undefined ? Number.POSITIVE_INFINITY : Date.parse(input.createdBefore);
        const items = allItems.filter((item) => {
          const time = Date.parse(item.createdAt as string);
          return time >= after && time < before;
        });
        return { items, truncated: false };
      },
    });
    const queries = createClientObservabilityQueries(runtime);
    const visit1 = await queries.listNodeSubagents({ runId: "run-1", nodeId: "n3", visit: 1 });
    expect(visit1.items.map((item) => item.subagentRef)).toEqual(["sa_V1xxxxxxxxxxxxxxxxxxx1"]);
    expect(inputs[0]).toEqual({
      clientId: "client-1",
      sessionId: "s1",
      createdAfter: "2026-12-27T10:00:00.000Z",
      createdBefore: "2026-12-27T11:00:00.000Z",
    });
    const visit2 = await queries.listNodeSubagents({ runId: "run-1", nodeId: "n3", visit: 2 });
    expect(visit2.items.map((item) => item.subagentRef)).toEqual(["sa_V2xxxxxxxxxxxxxxxxxxx2"]);
    expect(inputs[1]).toEqual({
      clientId: "client-1",
      sessionId: "s1",
      createdAfter: "2026-12-27T11:00:00.000Z",
      createdBefore: "2026-12-27T12:00:00.000Z",
    });
    const visit3 = await queries.listNodeSubagents({ runId: "run-1", nodeId: "n3", visit: 3 });
    expect(visit3.items.map((item) => item.subagentRef)).toEqual(["sa_V3xxxxxxxxxxxxxxxxxxx3"]);
    expect(inputs[2]).toEqual({
      clientId: "client-1",
      sessionId: "s1",
      createdAfter: "2026-12-27T12:30:00.000Z",
    });
    expect(inputs[2]).not.toHaveProperty("createdBefore");
    await queries.listNodeSubagents({ runId: "run-1", nodeId: "n3", visit: 1 });
    expect(inputs[3]).toEqual(inputs[0]);

    const fallbackInputs: any[] = [];
    const fallbackQueries = createClientObservabilityQueries(runtimeWith({
      row: {
        visit: 2,
        created_at: undefined as unknown as string,
        dispatched_at: "2026-12-27T09:00:00.000Z",
        finished_at: null,
      },
      listNodes: [],
      capabilities: ["subagent-observability"],
      listSubagents: async (input: any) => {
        fallbackInputs.push(input);
        return { items: [], truncated: false };
      },
    }));
    await fallbackQueries.listNodeSubagents({ runId: "run-1", nodeId: "n3" });
    expect(fallbackInputs[0]).toEqual({
      clientId: "client-1",
      sessionId: "s1",
      createdAfter: "2026-12-27T09:00:00.000Z",
    });

    const sameVisitDetail = await queries.getNodeSubagent({
      runId: "run-1",
      nodeId: "n3",
      visit: 1,
      subagentRef: "sa_V1xxxxxxxxxxxxxxxxxxx1",
    });
    expect(sameVisitDetail.visit).toBe(1);
  });

  test("子代理服务参数校验", async () => {
    const queries = createClientObservabilityQueries(runtimeWith({ capabilities: ["subagent-observability"] }));
    const invalid = async (input: Record<string, unknown>) => {
      try {
        if (typeof input.subagentRef === "string") {
          await queries.getNodeSubagent(input as never);
        } else {
          await queries.listNodeSubagents(input as never);
        }
        return null;
      } catch (error) {
        return error;
      }
    };
    expect(await invalid({ runId: "run-1", nodeId: "bad!", visit: 1 })).toMatchObject({
      code: "validation_error",
      details: { field: "nodeId" },
    });
    expect(await invalid({ runId: "run-1", nodeId: "n3", visit: 0 })).toMatchObject({
      code: "validation_error",
      details: { field: "visit" },
    });
    expect(await invalid({ runId: "run-1", nodeId: "n3", limit: 201 })).toMatchObject({
      code: "validation_error",
      details: { field: "limit" },
    });
    expect(await invalid({ runId: "run-1", nodeId: "n3", cursor: "" })).toMatchObject({
      code: "validation_error",
      details: { field: "cursor" },
    });
    expect(await invalid({ runId: "run-1", nodeId: "n3", cursor: "x".repeat(129) })).toMatchObject({
      code: "validation_error",
      details: { field: "cursor" },
    });
    expect(await invalid({
      runId: "run-1",
      nodeId: "n3",
      subagentRef: "sa_short",
    })).toMatchObject({ code: "validation_error", details: { field: "subagentRef" } });
    expect(await invalid({
      runId: "run-1",
      nodeId: "n3",
      subagentRef: REF_ACTIVE,
      cursor: "abc",
    })).toMatchObject({ code: "validation_error", details: { field: "cursor" } });
    expect(await invalid({
      runId: "run-1",
      nodeId: "n3",
      subagentRef: REF_ACTIVE,
      cursor: "-1",
    })).toMatchObject({ code: "validation_error", details: { field: "cursor" } });
    expect(await invalid({
      runId: "run-1",
      nodeId: "n3",
      subagentRef: REF_ACTIVE,
      limit: 0,
    })).toMatchObject({ code: "validation_error", details: { field: "limit" } });
    expect(await invalid({
      runId: "run-1",
      nodeId: "n3",
      subagentRef: REF_ACTIVE,
      visit: 1,
    })).toBeNull();
    expect(ValidationError).toBeDefined();
  });
});
