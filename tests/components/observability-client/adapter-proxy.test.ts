import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import net from "node:net";
import {
  ClientObservabilityInvalidError,
  ClientObservabilityProxyError,
  ClientObservabilityUnavailableError,
  type ClientProxyConfig,
  type ClientProxyReader,
} from "../../../src/core/kernel/index.ts";
import { createProxyFetch } from "../../../src/core/platform/index.ts";
import { errorResponse } from "../../../src/components/http-gateway/respond.ts";
import {
  createObservabilityClient,
  type ObservabilityClientOptions,
} from "../../../src/components/observability-client/index.ts";
import {
  createEchoTarget,
  createHttpProxy,
  createSocks5Proxy,
  createTestTlsCerts,
  type EchoTarget,
  type HttpProxy,
  type Socks5Proxy,
  type TestTlsCerts,
} from "../../helpers/proxy-stubs.ts";

const USER = "demo-user";
const PASSWORD = "proxy-pass-placeholder";
const TOKEN = "client-token-placeholder";
const SUBAGENT_REF = "sa_AbCdEf0123456789-_XyZ1";
const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

let certs: TestTlsCerts;

function observabilityHandler(request: Request): Response | Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.endsWith("/workspace/files")) {
    const targetPath = url.searchParams.get("path") ?? "/home/test";
    return Response.json({
      home: "/home/test",
      path: targetPath,
      entries: [
        { name: "a.md", type: "file", sizeBytes: 5, modifiedAt: "2026-12-31T00:00:00Z" },
      ],
      truncated: false,
    });
  }
  if (path.endsWith("/workspace/files/content")) {
    const targetPath = url.searchParams.get("path") ?? "/home/test/a.md";
    return Response.json({
      path: targetPath,
      name: "a.md",
      sizeBytes: 3,
      modifiedAt: "2026-12-31T00:00:00Z",
      content: "hi\n",
      encoding: "utf-8",
      binary: false,
      truncated: false,
    });
  }
  if (path.endsWith("/workspace/files/raw")) {
    return new Response(new Uint8Array(PNG_BYTES), {
      headers: { "content-type": "image/png", "content-length": String(PNG_BYTES.length) },
    });
  }
  if (path.endsWith("/workspace/directories") && request.method === "POST") {
    return request
      .json()
      .then((body) => Response.json({ path: (body as { path?: string }).path ?? "/new" }, { status: 201 }));
  }
  if (path.endsWith("/attempts")) {
    return Response.json({
      items: [{ attemptNo: 1, sessionId: "s1" }],
    });
  }
  if (path.endsWith("/sessions/s1")) {
    return Response.json({
      sessionId: "s1",
      attemptId: "a1",
      instanceId: "i1",
      nodeId: "n1",
      runId: "r1",
      cwd: "/ws",
      status: "running",
      startedAt: "2026-12-31T00:00:00Z",
      finishedAt: null,
      eventCount: 1,
      archive: { status: "pending", sizeBytes: null, sha256: null },
    });
  }
  if (path.endsWith("/sessions/s1/events")) {
    return Response.json({
      items: [
        {
          seq: 1,
          ts: "2026-12-31T00:00:01Z",
          sessionId: "s1",
          attemptId: "a1",
          kind: "message",
          event: "agent_message_chunk",
          message: "hi",
        },
      ],
      nextCursor: "1",
    });
  }
  if (path.endsWith("/sessions/s1/events/stream")) {
    const body = [
      'event: snapshot\nid: 1\ndata: {"events":[{"seq":1,"sessionId":"s1","attemptId":"a1","kind":"message","text":"hi"}],"reset":false}\n\n',
      'event: event\nid: 2\ndata: {"seq":2,"sessionId":"s1","attemptId":"a1","kind":"message","text":"yo"}\n\n',
    ].join("");
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  }
  if (path.endsWith("/sessions/s1/raw")) {
    return new Response("raw", {
      headers: {
        "content-type": "application/zstd",
        "content-length": "3",
        "x-checksum-sha256": "abc",
        etag: '"sha256-abc"',
      },
    });
  }
  if (path.endsWith("/sessions/s1/subagents")) {
    return Response.json({
      items: [
        {
          subagentRef: SUBAGENT_REF,
          name: "t1",
          label: "子代理 T1",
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
          createdAt: "2026-12-31T00:00:02Z",
          startedAt: null,
          finishedAt: null,
          lastEventAt: null,
          turnCount: 0,
        },
      ],
      truncated: false,
    });
  }
  return Response.json(
    { error: { code: "not_found", message: "no" } },
    { status: 404 },
  );
}

function unusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

type ClientFactoryOptions = {
  targets: Map<string, string>;
  proxyFor?: (clientId: string) => ClientProxyConfig | null;
  proxyFetchFactory?: ObservabilityClientOptions["proxyFetchFactory"];
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  proxyReadCount?: { value: number };
};

function makeClient(options: ClientFactoryOptions) {
  const proxies: ClientProxyReader | undefined =
    options.proxyFor === undefined
      ? undefined
      : {
          async clientProxy(clientId) {
            if (options.proxyReadCount !== undefined) options.proxyReadCount.value += 1;
            return options.proxyFor!(clientId);
          },
        };
  return createObservabilityClient({
    directory: {
      register: (id, url) => void options.targets.set(id, url),
      resolve: (id) =>
        options.targets.has(id) ? { url: options.targets.get(id) as string } : null,
    },
    credentials: { clientToken: async () => TOKEN },
    ...(proxies === undefined ? {} : { proxies }),
    ...(options.proxyFetchFactory === undefined
      ? {}
      : { proxyFetchFactory: options.proxyFetchFactory }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
  });
}

async function expectProxyFailure(
  promise: Promise<unknown>,
  expected: {
    type: "socks5" | "http";
    host: string;
    port: number;
    stage: string;
    messageIncludes: string;
  },
): Promise<ClientObservabilityProxyError> {
  const error = await promise.then(
    () => {
      throw new Error("预期代理请求失败，但请求成功");
    },
    (caught) => caught,
  );
  expect(error).toBeInstanceOf(ClientObservabilityProxyError);
  expect(error).toBeInstanceOf(ClientObservabilityUnavailableError);
  expect(error.code).toBe("client_observability_unavailable");
  expect(error.retryable).toBe(true);
  expect(error.message).toContain(expected.messageIncludes);
  expect(error.details).toEqual({
    proxy: {
      type: expected.type,
      host: expected.host,
      port: expected.port,
      stage: expected.stage,
    },
  });
  expect(JSON.stringify({ message: error.message, details: error.details })).not.toContain(PASSWORD);
  expect(JSON.stringify({ message: error.message, details: error.details })).not.toContain("wrong-pass-placeholder");
  expect(error.message).not.toContain(USER);
  return error as ClientObservabilityProxyError;
}

beforeAll(async () => {
  certs = await createTestTlsCerts();
});

afterAll(async () => {
  await certs.cleanup();
});

describe("观测面适配器按 Harness 代理（REQ-0114）", () => {
  test("TC-PRX-003 经 SOCKS5/HTTP 代理访问可观测面（JSON/图片/SSE/raw/子代理/工作区），未配置直连与 fetchImpl 兼容", async () => {
    const target = await createEchoTarget({ handler: observabilityHandler });
    const base = `${target.httpUrl}/api/v1/observability`;
    const targets = new Map<string, string>([
      ["client-direct", base],
      ["client-socks", base],
      ["client-http", base],
      ["client-fetch-impl", base],
    ]);
    const proxies = new Map<string, ClientProxyConfig>();
    const socks = await createSocks5Proxy({ auth: { username: USER, password: PASSWORD } });
    const httpProxy = await createHttpProxy({ auth: { username: USER, password: PASSWORD } });
    const socksConfig: ClientProxyConfig = {
      type: "socks5",
      host: "127.0.0.1",
      port: socks.port,
      username: USER,
      password: PASSWORD,
    };
    const httpConfig: ClientProxyConfig = {
      type: "http",
      host: "127.0.0.1",
      port: httpProxy.port,
      username: USER,
      password: PASSWORD,
    };
    proxies.set("client-socks", socksConfig);
    proxies.set("client-http", httpConfig);

    let fetchImplCalls = 0;
    let proxyReadCount = { value: 0 };
    const client = makeClient({
      targets,
      proxyFor: (clientId) => proxies.get(clientId) ?? null,
      proxyReadCount,
    });

    try {
      // 未配置代理：直连，不经过任何代理桩。
      target.reset();
      socks.reset();
      httpProxy.reset();
      const direct = await client.listDirectory({ clientId: "client-direct", path: "/direct" });
      expect(direct.path).toBe("/direct");
      expect(target.requests).toHaveLength(1);
      expect(target.requests[0]?.path).toContain("path=%2Fdirect");
      expect(socks.stats.connections).toBe(0);
      expect(httpProxy.stats.connections).toBe(0);
      expect(proxyReadCount.value).toBe(1);

      // SOCKS5：覆盖 JSON、图片二进制、SSE、raw 流、子代理与工作区写请求。
      target.reset();
      socks.reset();
      const listing = await client.listDirectory({ clientId: "client-socks", path: "/socks" });
      expect(listing.path).toBe("/socks");
      expect(listing.entries[0]?.name).toBe("a.md");
      const content = await client.readWorkspaceFile({
        clientId: "client-socks",
        path: "/socks/a.md",
      });
      expect(content.content).toBe("hi\n");
      const image = await client.readWorkspaceFileRaw({
        clientId: "client-socks",
        path: "/socks/a.png",
      });
      expect(image.mediaType).toBe("image/png");
      expect([...new Uint8Array(await new Response(image.stream).arrayBuffer())]).toEqual(PNG_BYTES);
      const created = await client.createDirectory({
        clientId: "client-socks",
        path: "/socks/new",
      });
      expect(created).toEqual({ path: "/socks/new" });
      const sessionId = await client.findSession({
        clientId: "client-socks",
        runId: "r1",
        nodeId: "n1",
        taskId: "t1",
      });
      expect(sessionId).toBe("s1");
      const events = await client.listEvents({ clientId: "client-socks", sessionId: "s1" });
      expect(events.items[0]?.seq).toBe(1);
      const stream = await client.openEvents({ clientId: "client-socks", sessionId: "s1" });
      const sseText = await new Response(stream as unknown as BodyInit).text();
      expect(sseText).toContain("event: snapshot");
      expect(sseText).toContain('"text":"hi"');
      expect(sseText).not.toContain("sessionId");
      expect(sseText).not.toContain("attemptId");
      const raw = await client.openRaw({ clientId: "client-socks", sessionId: "s1" });
      expect(raw.sizeBytes).toBe(3);
      expect(raw.sha256).toBe("abc");
      expect(await new Response(raw.stream).text()).toBe("raw");
      const subagents = await client.listSubagents({
        clientId: "client-socks",
        sessionId: "s1",
      });
      expect(subagents.items[0]?.subagentRef).toBe(SUBAGENT_REF);
      expect(subagents.items[0]?.label).toBe("子代理 T1");

      expect(socks.stats.connections).toBe(9);
      expect(socks.stats.auths).toHaveLength(9);
      expect(
        socks.stats.auths.every((item) => item.username === USER && item.password === PASSWORD),
      ).toBe(true);
      expect(socks.stats.connects.every((item) => item.port === target.port)).toBe(true);
      expect(httpProxy.stats.connections).toBe(0);
      expect(target.requests).toHaveLength(9);
      expect(
        target.requests.every((item) => item.headers.authorization === `Bearer ${TOKEN}`),
      ).toBe(true);
      expect(
        target.requests.every((item) => item.headers["proxy-authorization"] === undefined),
      ).toBe(true);

      // HTTP 代理：明文转发 JSON 与二进制/写请求，Proxy-Authorization 只发给代理。
      target.reset();
      httpProxy.reset();
      const httpListing = await client.listDirectory({ clientId: "client-http", path: "/http" });
      expect(httpListing.path).toBe("/http");
      const httpImage = await client.readWorkspaceFileRaw({
        clientId: "client-http",
        path: "/http/a.png",
      });
      expect([...new Uint8Array(await new Response(httpImage.stream).arrayBuffer())]).toEqual(PNG_BYTES);
      const httpCreated = await client.createDirectory({ clientId: "client-http", path: "/http/new" });
      expect(httpCreated).toEqual({ path: "/http/new" });
      expect(httpProxy.stats.requests).toHaveLength(3);
      expect(
        httpProxy.stats.requests.every((item) =>
          item.url.startsWith(`http://127.0.0.1:${target.port}/api/v1/observability/`),
        ),
      ).toBe(true);
      const expectedAuth = `Basic ${Buffer.from(`${USER}:${PASSWORD}`, "utf8").toString("base64")}`;
      expect(
        httpProxy.stats.requests.every(
          (item) => item.headers["proxy-authorization"] === expectedAuth,
        ),
      ).toBe(true);
      expect(target.requests).toHaveLength(3);
      expect(
        target.requests.every((item) => item.headers["proxy-authorization"] === undefined),
      ).toBe(true);
      expect(
        target.requests.every((item) => item.headers.authorization === `Bearer ${TOKEN}`),
      ).toBe(true);
      expect(socks.stats.connections).toBe(9);

      // 显式 fetchImpl 优先且不读取代理配置（既有测试注入边界）。
      proxyReadCount = { value: 0 };
      const implCalls: string[] = [];
      const withFetchImpl = makeClient({
        targets,
        proxyFor: (clientId) => proxies.get(clientId) ?? null,
        proxyReadCount,
        fetchImpl: (async (input: RequestInfo | URL) => {
          fetchImplCalls += 1;
          implCalls.push(String(input));
          return Response.json({
            home: "/impl",
            path: "/impl",
            entries: [],
            truncated: false,
          });
        }) as unknown as typeof fetch,
      });
      const viaImpl = await withFetchImpl.listDirectory({ clientId: "client-socks" });
      expect(viaImpl.home).toBe("/impl");
      expect(fetchImplCalls).toBe(1);
      expect(proxyReadCount.value).toBe(0);
      expect(implCalls[0]).toContain("/workspace/files");
    } finally {
      await socks.close();
      await httpProxy.close();
      await target.close();
    }
  });

  test("经 SOCKS5/HTTP 代理访问 HTTPS 观测面（CA 注入）与默认 CA 拒绝自签", async () => {
    const httpsTarget = await createEchoTarget({
      tls: { cert: certs.cert, key: certs.key },
      handler: observabilityHandler,
    });
    const base = `${httpsTarget.localhostUrl}/api/v1/observability`;
    const targets = new Map<string, string>([
      ["client-https-socks", base],
      ["client-https-http", base],
    ]);
    const socks = await createSocks5Proxy({ auth: { username: USER, password: PASSWORD } });
    const httpProxy = await createHttpProxy({ auth: { username: USER, password: PASSWORD } });
    const proxies = new Map<string, ClientProxyConfig>([
      [
        "client-https-socks",
        {
          type: "socks5",
          host: "127.0.0.1",
          port: socks.port,
          username: USER,
          password: PASSWORD,
        },
      ],
      [
        "client-https-http",
        {
          type: "http",
          host: "127.0.0.1",
          port: httpProxy.port,
          username: USER,
          password: PASSWORD,
        },
      ],
    ]);
    const withCa = makeClient({
      targets,
      proxyFor: (clientId) => proxies.get(clientId) ?? null,
      proxyFetchFactory: (proxy) =>
        createProxyFetch(proxy, { ca: certs.cert, rejectUnauthorized: true }),
    });
    try {
      httpsTarget.reset();
      socks.reset();
      const socksListing = await withCa.listDirectory({
        clientId: "client-https-socks",
        path: "/tls-socks",
      });
      expect(socksListing.path).toBe("/tls-socks");
      expect(socks.stats.connects).toEqual([
        { atyp: 3, host: "localhost", port: httpsTarget.port, cmd: 1 },
      ]);

      httpProxy.reset();
      const httpListing = await withCa.listDirectory({
        clientId: "client-https-http",
        path: "/tls-http",
      });
      expect(httpListing.path).toBe("/tls-http");
      expect(httpProxy.stats.connects).toHaveLength(1);
      expect(httpProxy.stats.connects[0]?.target).toBe(`localhost:${httpsTarget.port}`);
      expect(httpProxy.stats.requests).toHaveLength(0);

      expect(httpsTarget.requests).toHaveLength(2);
      expect(
        httpsTarget.requests.every((item) => item.headers.authorization === `Bearer ${TOKEN}`),
      ).toBe(true);

      // 默认 CA 拒绝自签：属于目标 TLS 失败，映射为不可达而非代理错误，且不经直连。
      httpsTarget.reset();
      socks.reset();
      const defaultCa = makeClient({
        targets,
        proxyFor: (clientId) => proxies.get(clientId) ?? null,
      });
      const tlsError = await defaultCa
        .listDirectory({ clientId: "client-https-socks", path: "/tls-bad" })
        .catch((e) => e);
      expect(tlsError).toBeInstanceOf(ClientObservabilityUnavailableError);
      expect(tlsError).not.toBeInstanceOf(ClientObservabilityProxyError);
      expect(tlsError.message).toBe("client 观测面不可达");
      expect(tlsError.details).toBeUndefined();
      expect(socks.stats.connections).toBe(1);
      expect(httpsTarget.requests).toHaveLength(0);
    } finally {
      await socks.close();
      await httpProxy.close();
      await httpsTarget.close();
    }
  });

  test("TC-PRX-004 代理失败映射 ClientObservabilityProxyError：details stage、504、不静默回退、超时与非法配置", async () => {
    const target = await createEchoTarget({ handler: observabilityHandler });
    const base = `${target.httpUrl}/api/v1/observability`;
    const targets = new Map<string, string>([["client-1", base]]);
    const socks = await createSocks5Proxy({ auth: { username: USER, password: PASSWORD } });
    const httpProxy = await createHttpProxy({ auth: { username: USER, password: PASSWORD } });
    const httpReject = await createHttpProxy({ mode: "reject", connectRejectStatus: 403 });
    const socksReject = await createSocks5Proxy({ mode: "reject" });
    const socksHang = await createSocks5Proxy({ mode: "hang" });
    const deadPort = await unusedPort();

    try {
      let current: ClientProxyConfig = {
        type: "socks5",
        host: "127.0.0.1",
        port: socks.port,
        username: USER,
        password: "wrong-pass-placeholder",
      };
      const client = makeClient({
        targets,
        proxyFor: () => current,
        timeoutMs: 2000,
      });

      target.reset();
      socks.reset();
      const authError = await expectProxyFailure(
        client.listDirectory({ clientId: "client-1", path: "/x" }),
        {
          type: "socks5",
          host: "127.0.0.1",
          port: socks.port,
          stage: "proxy_auth_failed",
          messageIncludes: "代理认证失败（socks5 127.0.0.1",
        },
      );
      expect(socks.stats.connections).toBe(1);
      expect(target.requests).toHaveLength(0);

      // HTTP 504 映射 + details.proxy.stage；服务端日志不含凭据。
      const logs: string[] = [];
      const originalError = console.error;
      console.error = (...args: unknown[]) => {
        logs.push(
          args
            .map((item) => (typeof item === "string" ? item : JSON.stringify(item)))
            .join(" "),
        );
      };
      let mapped: Response;
      try {
        mapped = errorResponse(authError);
      } finally {
        console.error = originalError;
      }
      expect(mapped.status).toBe(504);
      const body = (await mapped.json()) as {
        error: { code: string; message: string; details?: unknown };
      };
      expect(body.error.code).toBe("client_observability_unavailable");
      expect(body.error.details).toEqual({
        proxy: {
          type: "socks5",
          host: "127.0.0.1",
          port: socks.port,
          stage: "proxy_auth_failed",
        },
      });
      expect(body.error.message).toContain("代理认证失败");
      expect(JSON.stringify(body)).not.toContain(PASSWORD);
      expect(JSON.stringify(body)).not.toContain("wrong-pass-placeholder");
      expect(logs.join(" ")).not.toContain(PASSWORD);
      expect(logs.join(" ")).not.toContain("wrong-pass-placeholder");

      // SOCKS5 REP 拒绝。
      current = {
        type: "socks5",
        host: "127.0.0.1",
        port: socksReject.port,
        username: null,
        password: null,
      };
      target.reset();
      socksReject.reset();
      await expectProxyFailure(client.listDirectory({ clientId: "client-1", path: "/x" }), {
        type: "socks5",
        host: "127.0.0.1",
        port: socksReject.port,
        stage: "proxy_connect_failed",
        messageIncludes: "代理拒绝了目标连接（socks5",
      });
      expect(socksReject.stats.connects).toHaveLength(1);
      expect(target.requests).toHaveLength(0);

      // HTTP 明文转发 407 认证失败。
      current = {
        type: "http",
        host: "127.0.0.1",
        port: httpProxy.port,
        username: null,
        password: null,
      };
      target.reset();
      httpProxy.reset();
      await expectProxyFailure(client.listDirectory({ clientId: "client-1", path: "/x" }), {
        type: "http",
        host: "127.0.0.1",
        port: httpProxy.port,
        stage: "proxy_auth_failed",
        messageIncludes: "代理认证失败（http",
      });
      expect(httpProxy.stats.requests).toHaveLength(1);
      expect(target.requests).toHaveLength(0);

      // 代理不可达（两类协议）。
      for (const type of ["socks5", "http"] as const) {
        current = { type, host: "127.0.0.1", port: deadPort, username: null, password: null };
        target.reset();
        await expectProxyFailure(client.listDirectory({ clientId: "client-1", path: "/x" }), {
          type,
          host: "127.0.0.1",
          port: deadPort,
          stage: "proxy_unreachable",
          messageIncludes: "代理不可达（",
        });
        expect(target.requests).toHaveLength(0);
      }

      // HTTPS CONNECT 403 拒绝。
      const httpsTarget = await createEchoTarget({
        tls: { cert: certs.cert, key: certs.key },
        handler: observabilityHandler,
      });
      try {
        const httpsTargets = new Map<string, string>([
          ["client-1", `${httpsTarget.localhostUrl}/api/v1/observability`],
        ]);
        current = {
          type: "http",
          host: "127.0.0.1",
          port: httpReject.port,
          username: null,
          password: null,
        };
        httpsTarget.reset();
        httpReject.reset();
        const httpsClient = makeClient({
          targets: httpsTargets,
          proxyFor: () => current,
          proxyFetchFactory: (proxy) =>
            createProxyFetch(proxy, { ca: certs.cert, rejectUnauthorized: true }),
        });
        await expectProxyFailure(
          httpsClient.listDirectory({ clientId: "client-1", path: "/x" }),
          {
            type: "http",
            host: "127.0.0.1",
            port: httpReject.port,
            stage: "proxy_connect_failed",
            messageIncludes: "代理拒绝了目标连接（http",
          },
        );
        expect(httpReject.stats.connects).toHaveLength(1);
        expect(httpsTarget.requests).toHaveLength(0);

        // HTTP CONNECT 407（认证失败）走 HTTPS 目标。
        current = {
          type: "http",
          host: "127.0.0.1",
          port: httpProxy.port,
          username: USER,
          password: "wrong-pass-placeholder",
        };
        const httpsAuthClient = makeClient({
          targets: httpsTargets,
          proxyFor: () => current,
          proxyFetchFactory: (proxy) =>
            createProxyFetch(proxy, { ca: certs.cert, rejectUnauthorized: true }),
        });
        await expectProxyFailure(
          httpsAuthClient.listDirectory({ clientId: "client-1", path: "/x" }),
          {
            type: "http",
            host: "127.0.0.1",
            port: httpProxy.port,
            stage: "proxy_auth_failed",
            messageIncludes: "代理认证失败（http",
          },
        );
        expect(httpsTarget.requests).toHaveLength(0);
      } finally {
        await httpsTarget.close();
      }

      // 代理挂起 → 超时映射为既有观测面超时（非代理错误），不直连。
      current = {
        type: "socks5",
        host: "127.0.0.1",
        port: socksHang.port,
        username: null,
        password: null,
      };
      target.reset();
      socksHang.reset();
      const timeoutClient = makeClient({
        targets,
        proxyFor: () => current,
        timeoutMs: 40,
      });
      const timeoutError = await timeoutClient
        .listDirectory({ clientId: "client-1", path: "/x" })
        .catch((e) => e);
      expect(timeoutError).toBeInstanceOf(ClientObservabilityUnavailableError);
      expect(timeoutError).not.toBeInstanceOf(ClientObservabilityProxyError);
      expect(timeoutError.message).toBe("client 观测面超时");
      expect(socksHang.stats.connections).toBe(1);
      expect(target.requests).toHaveLength(0);

      // 运行期非法代理配置：ClientObservabilityInvalidError，不回退直连。
      const invalidCases: unknown[] = [
        { type: "ftp", host: "127.0.0.1", port: 1080, username: null, password: null },
        { type: "socks5", host: "bad host", port: 1080, username: null, password: null },
        { type: "socks5", host: "127.0.0.1", port: 0, username: null, password: null },
        { type: "http", host: "127.0.0.1", port: 8080, username: "u", password: null },
        { type: "http", host: "127.0.0.1", port: 8080, username: null, password: "p" },
      ];
      for (const invalid of invalidCases) {
        current = invalid as ClientProxyConfig;
        target.reset();
        const invalidError = await client
          .listDirectory({ clientId: "client-1", path: "/x" })
          .catch((e) => e);
        expect(invalidError).toBeInstanceOf(ClientObservabilityInvalidError);
        expect(invalidError.message).toBe("代理配置非法");
        expect(target.requests).toHaveLength(0);
      }
    } finally {
      await socks.close();
      await httpProxy.close();
      await httpReject.close();
      await socksReject.close();
      await socksHang.close();
      await target.close();
    }
  });

  test("TC-PRX-005 改配/清空/换协议即时生效与多 Harness 并发隔离", async () => {
    const targetA = await createEchoTarget({ handler: observabilityHandler });
    const targetB = await createEchoTarget({ handler: observabilityHandler });
    const targetC = await createEchoTarget({ handler: observabilityHandler });
    const targets = new Map<string, string>([
      ["client-a", `${targetA.httpUrl}/api/v1/observability`],
      ["client-b", `${targetB.httpUrl}/api/v1/observability`],
      ["client-c", `${targetC.httpUrl}/api/v1/observability`],
    ]);
    const socksA = await createSocks5Proxy();
    const httpB = await createHttpProxy();
    const httpA2 = await createHttpProxy();
    let configs = new Map<string, ClientProxyConfig>([
      [
        "client-a",
        {
          type: "socks5",
          host: "127.0.0.1",
          port: socksA.port,
          username: null,
          password: null,
        },
      ],
      [
        "client-b",
        {
          type: "http",
          host: "127.0.0.1",
          port: httpB.port,
          username: null,
          password: null,
        },
      ],
    ]);
    const client = makeClient({
      targets,
      proxyFor: (clientId) => configs.get(clientId) ?? null,
    });
    try {
      // 并发隔离：A 走 SOCKS5、B 走 HTTP、C 未配置直连。
      const results = await Promise.all([
        client.listDirectory({ clientId: "client-a", path: "/from-a" }),
        client.listDirectory({ clientId: "client-b", path: "/from-b" }),
        client.listDirectory({ clientId: "client-c", path: "/from-c" }),
      ]);
      expect(results.map((item) => item.path)).toEqual(["/from-a", "/from-b", "/from-c"]);
      expect(socksA.stats.connects).toEqual([
        { atyp: 1, host: "127.0.0.1", port: targetA.port, cmd: 1 },
      ]);
      expect(httpB.stats.requests).toHaveLength(1);
      expect(httpB.stats.requests[0]?.url).toContain(`127.0.0.1:${targetB.port}`);
      expect(httpB.stats.requests[0]?.url).toContain("path=%2Ffrom-b");
      expect(targetA.requests[0]?.path).toContain("path=%2Ffrom-a");
      expect(targetB.requests[0]?.path).toContain("path=%2Ffrom-b");
      expect(targetC.requests[0]?.path).toContain("path=%2Ffrom-c");
      expect(httpB.stats.requests.some((item) => item.url.includes(`${targetA.port}`))).toBe(false);

      // A 换协议到新的 HTTP 代理：下一次请求立即生效，不串用旧代理。
      configs = new Map(configs);
      configs.set("client-a", {
        type: "http",
        host: "127.0.0.1",
        port: httpA2.port,
        username: null,
        password: null,
      });
      targetA.reset();
      socksA.reset();
      httpA2.reset();
      await client.listDirectory({ clientId: "client-a", path: "/switch-http" });
      expect(socksA.stats.connections).toBe(0);
      expect(httpA2.stats.requests).toHaveLength(1);
      expect(httpA2.stats.requests[0]?.url).toBe(
        `http://127.0.0.1:${targetA.port}/api/v1/observability/workspace/files?path=%2Fswitch-http`,
      );

      // 清空代理：立即直连，不再经过代理。
      configs = new Map(configs);
      configs.delete("client-a");
      targetA.reset();
      httpA2.reset();
      socksA.reset();
      await client.listDirectory({ clientId: "client-a", path: "/cleared" });
      expect(targetA.requests).toHaveLength(1);
      expect(httpA2.stats.connections).toBe(0);
      expect(socksA.stats.connections).toBe(0);

      // 改配到不可达代理：不静默回退直连，返回代理错误。
      const deadPort = await unusedPort();
      configs = new Map(configs);
      configs.set("client-a", {
        type: "http",
        host: "127.0.0.1",
        port: deadPort,
        username: null,
        password: null,
      });
      targetA.reset();
      await expectProxyFailure(client.listDirectory({ clientId: "client-a", path: "/dead" }), {
        type: "http",
        host: "127.0.0.1",
        port: deadPort,
        stage: "proxy_unreachable",
        messageIncludes: "代理不可达（http",
      });
      expect(targetA.requests).toHaveLength(0);

      // 再恢复 SOCKS5：下一次请求立即可用，且 B 仍使用原 HTTP 代理。
      configs = new Map(configs);
      configs.set("client-a", {
        type: "socks5",
        host: "127.0.0.1",
        port: socksA.port,
        username: null,
        password: null,
      });
      targetA.reset();
      targetB.reset();
      socksA.reset();
      httpB.reset();
      await Promise.all([
        client.listDirectory({ clientId: "client-a", path: "/restored-a" }),
        client.listDirectory({ clientId: "client-b", path: "/restored-b" }),
      ]);
      expect(targetA.requests[0]?.path).toContain("path=%2Frestored-a");
      expect(targetB.requests[0]?.path).toContain("path=%2Frestored-b");
      expect(socksA.stats.connects[0]?.port).toBe(targetA.port);
      expect(httpB.stats.requests[0]?.url).toContain(`127.0.0.1:${targetB.port}`);
    } finally {
      await socksA.close();
      await httpB.close();
      await httpA2.close();
      await targetA.close();
      await targetB.close();
      await targetC.close();
    }
  });
});
