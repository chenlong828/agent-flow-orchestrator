import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  ClientObservabilityProxyError,
  type ClientProxyConfig,
} from "../../../src/core/kernel/index.ts";
import { createObservabilityDirectory } from "../../../src/core/platform/index.ts";
import { createObservabilityClient } from "../../../src/components/observability-client/index.ts";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { createTestContext, type TestContext } from "../../helpers/app.ts";
import {
  createEchoTarget,
  createHttpProxy,
  createSocks5Proxy,
  type EchoTarget,
  type HttpProxy,
  type Socks5Proxy,
} from "../../helpers/proxy-stubs.ts";

const USER = "demo-user";
const PASSWORD = "proxy-pass-placeholder";

let ctx: TestContext;

function harnessBody(name: string) {
  return {
    name,
    kind: "container" as const,
    address: "10.0.4.11:7801",
    accessMode: "agent" as const,
    concurrencyMax: 4,
    queuePolicy: "fifo" as const,
    description: "Harness 代理集成测试节点",
  };
}

function workspaceHandler(request: Request): Response {
  const url = new URL(request.url);
  if (url.pathname.endsWith("/workspace/files")) {
    const path = url.searchParams.get("path") ?? "/home/test";
    return Response.json({ home: "/home/test", path, entries: [], truncated: false });
  }
  return Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
}

async function setupHarness(
  name: string,
  clientId: string,
  token: string,
  proxy: Record<string, unknown> | null,
) {
  const created = await ctx.harnessService.create(
    { ...harnessBody(name), proxy: proxy as never },
    "tester",
  );
  const bound = await ctx.harnessService.bindClient(
    created.id,
    created.revision,
    { clientId, token },
    "tester",
  );
  return { id: created.id, revision: bound.revision };
}

beforeAll(async () => {
  ctx = await createTestContext();
});

beforeEach(async () => {
  await resetBusinessData();
});

afterAll(async () => {
  await closeTestDb();
});

describe("Harness 存储代理 ↔ 观测适配器取值链集成（REQ-0114）", () => {
  test("TC-PRX-008 Harness 实际代理配置驱动适配器：改配/换协议/清空/不可达不静默回退", async () => {
    const target = await createEchoTarget({ handler: workspaceHandler });
    const socks: Socks5Proxy = await createSocks5Proxy({
      auth: { username: USER, password: PASSWORD },
    });
    const httpProxy: HttpProxy = await createHttpProxy({
      auth: { username: USER, password: PASSWORD },
    });
    const directory = createObservabilityDirectory();
    const client = createObservabilityClient({
      directory,
      credentials: ctx.harnessRead,
      proxies: ctx.harnessRead,
    });
    try {
      const clientId = "client-chain";
      const created = await setupHarness("chain-node", clientId, "token-chain", {
        type: "socks5",
        host: "127.0.0.1",
        port: socks.port,
        username: USER,
        password: PASSWORD,
      });
      directory.register(clientId, `${target.httpUrl}/api/v1/observability`);

      // 走 Harness 配置的 SOCKS5 代理（含认证），目标不直连。
      target.reset();
      socks.reset();
      const first = await client.listDirectory({ clientId, path: "/chain-1" });
      expect(first.path).toBe("/chain-1");
      expect(target.requests).toHaveLength(1);
      expect(socks.stats.auths).toEqual([{ username: USER, password: PASSWORD }]);
      expect(socks.stats.connects[0]?.port).toBe(target.port);
      expect(httpProxy.stats.connections).toBe(0);

      // 更新为 HTTP 代理：下一次请求立即换代理协议，旧 SOCKS5 不再使用。
      const updatedHttp = await ctx.harnessService.update(
        created.id,
        created.revision,
        {
          ...harnessBody("chain-node"),
          proxy: {
            type: "http",
            host: "127.0.0.1",
            port: httpProxy.port,
            username: USER,
            password: PASSWORD,
          },
        },
        "tester",
      );
      expect(updatedHttp.revision).toBe(created.revision + 1);
      target.reset();
      socks.reset();
      httpProxy.reset();
      const second = await client.listDirectory({ clientId, path: "/chain-2" });
      expect(second.path).toBe("/chain-2");
      expect(target.requests).toHaveLength(1);
      expect(socks.stats.connections).toBe(0);
      expect(httpProxy.stats.requests).toHaveLength(1);
      expect(httpProxy.stats.requests[0]?.headers["proxy-authorization"]).toBe(
        `Basic ${Buffer.from(`${USER}:${PASSWORD}`, "utf8").toString("base64")}`,
      );

      // 清空代理（proxy: null）：下一次请求直连，两个代理都不再收到连接。
      const cleared = await ctx.harnessService.update(
        created.id,
        updatedHttp.revision,
        { ...harnessBody("chain-node"), proxy: null },
        "tester",
      );
      target.reset();
      socks.reset();
      httpProxy.reset();
      const third = await client.listDirectory({ clientId, path: "/chain-3" });
      expect(third.path).toBe("/chain-3");
      expect(target.requests).toHaveLength(1);
      expect(socks.stats.connections).toBe(0);
      expect(httpProxy.stats.connections).toBe(0);

      // 改配到不可达代理：返回代理错误且目标未被直连命中。
      await ctx.harnessService.update(
        created.id,
        cleared.revision,
        {
          ...harnessBody("chain-node"),
          proxy: {
            type: "http",
            host: "127.0.0.1",
            port: 1,
            username: null,
            password: null,
          },
        },
        "tester",
      );
      target.reset();
      const failure = await client
        .listDirectory({ clientId, path: "/chain-dead" })
        .catch((error) => error);
      expect(failure).toBeInstanceOf(ClientObservabilityProxyError);
      expect(failure.details).toEqual({
        proxy: {
          type: "http",
          host: "127.0.0.1",
          port: 1,
          stage: "proxy_unreachable",
        },
      });
      expect(JSON.stringify(failure.details ?? {})).not.toContain(PASSWORD);
      expect(target.requests).toHaveLength(0);
    } finally {
      await socks.close();
      await httpProxy.close();
      await target.close();
    }
  });

  test("多 Harness 各自使用自身代理：未配置 Harness 直连，不跨节点串用", async () => {
    const targetA = await createEchoTarget({ handler: workspaceHandler });
    const targetB = await createEchoTarget({ handler: workspaceHandler });
    const targetC = await createEchoTarget({ handler: workspaceHandler });
    const socks = await createSocks5Proxy();
    const httpProxy = await createHttpProxy();
    const directory = createObservabilityDirectory();
    const client = createObservabilityClient({
      directory,
      credentials: ctx.harnessRead,
      proxies: ctx.harnessRead,
    });
    try {
      await setupHarness("node-a", "client-a", "token-a", {
        type: "socks5",
        host: "127.0.0.1",
        port: socks.port,
        username: null,
        password: null,
      });
      await setupHarness("node-b", "client-b", "token-b", {
        type: "http",
        host: "127.0.0.1",
        port: httpProxy.port,
        username: null,
        password: null,
      });
      await setupHarness("node-c", "client-c", "token-c", null);
      directory.register("client-a", `${targetA.httpUrl}/api/v1/observability`);
      directory.register("client-b", `${targetB.httpUrl}/api/v1/observability`);
      directory.register("client-c", `${targetC.httpUrl}/api/v1/observability`);

      const listing = await Promise.all([
        client.listDirectory({ clientId: "client-a", path: "/a" }),
        client.listDirectory({ clientId: "client-b", path: "/b" }),
        client.listDirectory({ clientId: "client-c", path: "/c" }),
      ]);
      expect(listing.map((item) => item.path)).toEqual(["/a", "/b", "/c"]);

      expect(socks.stats.connects).toHaveLength(1);
      expect(socks.stats.connects[0]?.port).toBe(targetA.port);
      expect(httpProxy.stats.requests).toHaveLength(1);
      expect(httpProxy.stats.requests[0]?.url).toContain(`127.0.0.1:${targetB.port}`);
      expect(targetA.requests).toHaveLength(1);
      expect(targetB.requests).toHaveLength(1);
      expect(targetC.requests).toHaveLength(1);
      expect(socks.stats.connects.some((item) => item.port === targetB.port)).toBe(false);
      expect(httpProxy.stats.requests.some((item) => item.url.includes(`${targetA.port}`))).toBe(false);

      // 校验运行期代理配置来源：返回的原始对象结构符合 ClientProxyConfig。
      const raw: ClientProxyConfig | null = await ctx.harnessRead.clientProxy("client-a");
      expect(raw).toEqual({
        type: "socks5",
        host: "127.0.0.1",
        port: socks.port,
        username: null,
        password: null,
      });
      expect(await ctx.harnessRead.clientProxy("client-c")).toBeNull();
    } finally {
      await socks.close();
      await httpProxy.close();
      await targetA.close();
      await targetB.close();
      await targetC.close();
    }
  });
});
