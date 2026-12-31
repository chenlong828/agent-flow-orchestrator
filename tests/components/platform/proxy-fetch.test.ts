import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import net from "node:net";
import {
  createProxyFetch,
  ProxyTransportError,
  type ProxyConfig,
} from "../../../src/core/platform/index.ts";
import {
  createEchoTarget,
  createHttpProxy,
  createSocks5Proxy,
  createTestTlsCerts,
  type EchoTarget,
  type TestTlsCerts,
} from "../../helpers/proxy-stubs.ts";

const USER = "demo-user";
const PASSWORD = "proxy-pass-placeholder";
const TARGET_TOKEN = "Bearer target-secret-placeholder";

let certs: TestTlsCerts;
let httpTarget: EchoTarget;
let httpsTarget: EchoTarget;
let httpsLocalhostOnlyTarget: EchoTarget;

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

async function expectProxyError(
  promise: Promise<unknown>,
  expected: {
    stage: string;
    proxyType: "socks5" | "http";
    host: string;
    port: number;
    detailIncludes?: string;
    messageIncludes?: string;
  },
): Promise<ProxyTransportError> {
  const error = await promise.then(
    () => {
      throw new Error("预期代理请求失败，但请求成功");
    },
    (caught) => caught,
  );
  expect(error).toBeInstanceOf(ProxyTransportError);
  expect(error.stage).toBe(expected.stage);
  expect(error.proxyType).toBe(expected.proxyType);
  expect(error.proxyHost).toBe(expected.host);
  expect(error.proxyPort).toBe(expected.port);
  if (expected.detailIncludes !== undefined) {
    expect(String(error.detail)).toContain(expected.detailIncludes);
  }
  if (expected.messageIncludes !== undefined) {
    expect(error.message).toContain(expected.messageIncludes);
  }
  expect(error.message).not.toContain(PASSWORD);
  expect(error.message).not.toContain("demo-user");
  expect(error.message).not.toContain("Basic ");
  expect(JSON.stringify({ message: error.message, detail: error.detail })).not.toContain(PASSWORD);
  return error;
}

beforeAll(async () => {
  certs = await createTestTlsCerts();
  httpTarget = await createEchoTarget();
  httpsTarget = await createEchoTarget({ tls: { cert: certs.cert, key: certs.key } });
  httpsLocalhostOnlyTarget = await createEchoTarget({
    tls: { cert: certs.certLocalhostOnly, key: certs.keyLocalhostOnly },
  });
});

afterAll(async () => {
  await httpTarget.close();
  await httpsTarget.close();
  await httpsLocalhostOnlyTarget.close();
  await certs.cleanup();
});

describe("统一代理传输 proxy-fetch（REQ-0114）", () => {
  test("TC-PRX-007 SOCKS5/HTTP 双协议：HTTP/HTTPS 目标、认证、方法与二进制/流式响应", async () => {
    const body = '{"ok":true,"n":42}';
    const bodyDigest = createHash("sha256").update(body).digest("hex");

    // 无认证 + 有认证 × SOCKS5/HTTP 的 HTTP 目标组合。
    for (const type of ["socks5", "http"] as const) {
      for (const auth of [false, true]) {
        const authOptions = auth ? { auth: { username: USER, password: PASSWORD } } : {};
        const socks = type === "socks5" ? await createSocks5Proxy(authOptions) : null;
        const httpProxy = type === "http" ? await createHttpProxy(authOptions) : null;
        const proxy: ProxyConfig = {
          type,
          host: "127.0.0.1",
          port: (socks ?? httpProxy)!.port,
          username: auth ? USER : null,
          password: auth ? PASSWORD : null,
        };
        httpTarget.reset();
        try {
          const fetcher = createProxyFetch(proxy);
          const response = await fetcher(`${httpTarget.httpUrl}/echo?a=1`, {
            method: "POST",
            headers: {
              authorization: TARGET_TOKEN,
              "proxy-authorization": "Basic leaked-placeholder",
              "content-type": "application/json",
            },
            body,
          });
          expect(response.status).toBe(200);
          const echoed = (await response.json()) as {
            method: string;
            path: string;
            headers: Record<string, string>;
          };
          expect(echoed.method).toBe("POST");
          expect(echoed.path).toBe("/echo?a=1");
          expect(echoed.headers.authorization).toBe(TARGET_TOKEN);
          expect(echoed.headers["proxy-authorization"]).toBeUndefined();

          expect(httpTarget.requests).toHaveLength(1);
          const seen = httpTarget.requests[0]!;
          expect(seen.method).toBe("POST");
          expect(seen.path).toBe("/echo?a=1");
          expect(seen.bodyLen).toBe(Buffer.byteLength(body, "utf8"));
          expect(seen.sha256).toBe(bodyDigest);
          expect(seen.headers.authorization).toBe(TARGET_TOKEN);
          expect(seen.headers["proxy-authorization"]).toBeUndefined();

          if (socks !== null) {
            expect(socks.stats.connections).toBe(1);
            expect(socks.stats.greetings).toEqual([{ methods: auth ? [2] : [0] }]);
            expect(socks.stats.auths).toEqual(
              auth ? [{ username: USER, password: PASSWORD }] : [],
            );
            expect(socks.stats.connects).toEqual([
              { atyp: 1, host: "127.0.0.1", port: httpTarget.port, cmd: 1 },
            ]);
          }
          if (httpProxy !== null) {
            expect(httpProxy.stats.requests).toHaveLength(1);
            const request = httpProxy.stats.requests[0]!;
            expect(request.method).toBe("POST");
            expect(request.url).toBe(
              `http://127.0.0.1:${httpTarget.port}/echo?a=1`,
            );
            expect(request.headers["proxy-authorization"]).toBe(
              auth
                ? `Basic ${Buffer.from(`${USER}:${PASSWORD}`, "utf8").toString("base64")}`
                : undefined,
            );
            // 明文 HTTP 代理边界（OQ2）：目标 Authorization 头对代理可见。
            expect(request.headers.authorization).toBe(TARGET_TOKEN);
          }
        } finally {
          await socks?.close();
          await httpProxy?.close();
        }
      }
    }

    // HTTPS 目标经两类代理 CONNECT/SOCKS5 隧道，测试 CA 注入校验成功。
    for (const type of ["socks5", "http"] as const) {
      const socks = type === "socks5"
        ? await createSocks5Proxy({ auth: { username: USER, password: PASSWORD } })
        : null;
      const httpProxy = type === "http"
        ? await createHttpProxy({ auth: { username: USER, password: PASSWORD } })
        : null;
      const proxy: ProxyConfig = {
        type,
        host: "127.0.0.1",
        port: (socks ?? httpProxy)!.port,
        username: USER,
        password: PASSWORD,
      };
      httpsTarget.reset();
      try {
        const fetcher = createProxyFetch(proxy, { ca: certs.cert, rejectUnauthorized: true });
        const response = await fetcher(`${httpsTarget.localhostUrl}/echo?tls=1`, {
          method: "POST",
          headers: { authorization: TARGET_TOKEN, "content-type": "application/json" },
          body: '{"tls":true}',
        });
        expect(response.status).toBe(200);
        const echoed = (await response.json()) as {
          path: string;
          headers: Record<string, string>;
        };
        expect(echoed.path).toBe("/echo?tls=1");
        expect(echoed.headers.authorization).toBe(TARGET_TOKEN);
        expect(echoed.headers["proxy-authorization"]).toBeUndefined();
        expect(httpsTarget.requests).toHaveLength(1);
        if (socks !== null) {
          expect(socks.stats.auths).toEqual([{ username: USER, password: PASSWORD }]);
          expect(socks.stats.connects).toEqual([
            { atyp: 3, host: "localhost", port: httpsTarget.port, cmd: 1 },
          ]);
        }
        if (httpProxy !== null) {
          expect(httpProxy.stats.connects).toHaveLength(1);
          const connect = httpProxy.stats.connects[0]!;
          expect(connect.target).toBe(`localhost:${httpsTarget.port}`);
          expect(connect.headers["proxy-authorization"]).toBe(
            `Basic ${Buffer.from(`${USER}:${PASSWORD}`, "utf8").toString("base64")}`,
          );
        }
      } finally {
        await socks?.close();
        await httpProxy?.close();
      }
    }

    // 2 MiB 二进制与分块流式响应经代理保持字节完整。
    const socksStream = await createSocks5Proxy();
    try {
      const fetcher = createProxyFetch({
        type: "socks5",
        host: "127.0.0.1",
        port: socksStream.port,
        username: null,
        password: null,
      });
      const binary = await fetcher(`${httpTarget.httpUrl}/binary?size=2097152`);
      expect(binary.status).toBe(200);
      const bytes = new Uint8Array(await binary.arrayBuffer());
      expect(bytes.byteLength).toBe(2 * 1024 * 1024);
      expect(bytes[0]).toBe(0);
      expect(bytes[250]).toBe(250);
      expect(bytes[251]).toBe(0);
      expect(bytes[bytes.length - 1]).toBe((2 * 1024 * 1024 - 1) % 251);
      const streamed = await fetcher(`${httpTarget.httpUrl}/stream?n=3`);
      expect(await streamed.text()).toBe("chunk-0;chunk-1;chunk-2;");
      expect(socksStream.stats.connections).toBe(2);
    } finally {
      await socksStream.close();
    }

    // 并发请求经同一 fetcher 与不同代理互不串用。
    const socksConcurrent = await createSocks5Proxy();
    const httpConcurrent = await createHttpProxy();
    httpTarget.reset();
    try {
      const socksFetch = createProxyFetch({
        type: "socks5",
        host: "127.0.0.1",
        port: socksConcurrent.port,
        username: null,
        password: null,
      });
      const httpFetch = createProxyFetch({
        type: "http",
        host: "127.0.0.1",
        port: httpConcurrent.port,
        username: null,
        password: null,
      });
      const responses = await Promise.all([
        socksFetch(`${httpTarget.httpUrl}/echo?tag=A`),
        httpFetch(`${httpTarget.httpUrl}/echo?tag=B`),
        socksFetch(`${httpTarget.httpUrl}/echo?tag=A2`),
        httpFetch(`${httpTarget.httpUrl}/echo?tag=B2`),
      ]);
      expect(responses.map((item) => item.status)).toEqual([200, 200, 200, 200]);
      expect(httpTarget.requests.map((item) => item.path).sort()).toEqual([
        "/echo?tag=A",
        "/echo?tag=A2",
        "/echo?tag=B",
        "/echo?tag=B2",
      ]);
      expect(socksConcurrent.stats.connections).toBe(2);
      expect(httpConcurrent.stats.requests).toHaveLength(2);
    } finally {
      await socksConcurrent.close();
      await httpConcurrent.close();
    }
  });

  test("TLS 校验证书与主机名：自签默认拒绝、主机名不匹配原样抛出非代理错误", async () => {
    const socks = await createSocks5Proxy();
    try {
      const base = {
        type: "socks5" as const,
        host: "127.0.0.1",
        port: socks.port,
        username: null,
        password: null,
      };
      const defaultCa = createProxyFetch(base);
      const selfSigned = await defaultCa(`${httpsTarget.localhostUrl}/echo`).catch((e) => e);
      expect(selfSigned).not.toBeInstanceOf(ProxyTransportError);
      expect(String(selfSigned?.code ?? selfSigned?.message)).toContain("DEPTH_ZERO_SELF_SIGNED_CERT");

      const withCa = createProxyFetch(base, { ca: certs.certLocalhostOnly, rejectUnauthorized: true });
      const mismatch = await withCa(
        `https://127.0.0.1:${httpsLocalhostOnlyTarget.port}/echo`,
      ).catch((e) => e);
      expect(mismatch).not.toBeInstanceOf(ProxyTransportError);
      expect(String(mismatch?.code ?? mismatch?.message)).toContain("ERR_TLS_CERT_ALTNAME_INVALID");

      // 同一仅 localhost 证书经域名访问成功。
      const ok = await withCa(`${httpsLocalhostOnlyTarget.localhostUrl}/echo`);
      expect(ok.status).toBe(200);
    } finally {
      await socks.close();
    }
  });

  test("代理失败分类、脱敏与超时/Abort（不静默回退直连）", async () => {
    const deadPort = await unusedPort();
    for (const type of ["socks5", "http"] as const) {
      const proxy: ProxyConfig = {
        type,
        host: "127.0.0.1",
        port: deadPort,
        username: null,
        password: null,
      };
      httpTarget.reset();
      await expectProxyError(
        createProxyFetch(proxy)(`${httpTarget.httpUrl}/echo`),
        {
          stage: "proxy_unreachable",
          proxyType: type,
          host: "127.0.0.1",
          port: deadPort,
          detailIncludes: "ECONNREFUSED",
          messageIncludes: `代理不可达（${type} 127.0.0.1:${deadPort}`,
        },
      );
      expect(httpTarget.requests).toHaveLength(0);
    }

    // SOCKS5 认证失败（错误口令）与无凭据但代理要求认证。
    const socksAuth = await createSocks5Proxy({ auth: { username: USER, password: PASSWORD } });
    try {
      const wrong = createProxyFetch({
        type: "socks5",
        host: "127.0.0.1",
        port: socksAuth.port,
        username: USER,
        password: "wrong-pass-placeholder",
      });
      await expectProxyError(wrong(`${httpTarget.httpUrl}/echo`), {
        stage: "proxy_auth_failed",
        proxyType: "socks5",
        host: "127.0.0.1",
        port: socksAuth.port,
        detailIncludes: "SOCKS5 用户名/密码错误",
        messageIncludes: "代理认证失败（socks5",
      });
      const noAuth = createProxyFetch({
        type: "socks5",
        host: "127.0.0.1",
        port: socksAuth.port,
        username: null,
        password: null,
      });
      await expectProxyError(noAuth(`${httpTarget.httpUrl}/echo`), {
        stage: "proxy_auth_failed",
        proxyType: "socks5",
        host: "127.0.0.1",
        port: socksAuth.port,
        detailIncludes: "SOCKS5 未接受认证方式",
      });
    } finally {
      await socksAuth.close();
    }

    const socksRequireAuth = await createSocks5Proxy({ selectMethod: 2 });
    try {
      await expectProxyError(
        createProxyFetch({
          type: "socks5",
          host: "127.0.0.1",
          port: socksRequireAuth.port,
          username: null,
          password: null,
        })(`${httpTarget.httpUrl}/echo`),
        {
          stage: "proxy_auth_failed",
          proxyType: "socks5",
          host: "127.0.0.1",
          port: socksRequireAuth.port,
          detailIncludes: "代理要求用户名/密码认证",
        },
      );
    } finally {
      await socksRequireAuth.close();
    }

    // SOCKS5 CONNECT 拒绝（REP=2）。
    const socksReject = await createSocks5Proxy({ mode: "reject" });
    try {
      await expectProxyError(
        createProxyFetch({
          type: "socks5",
          host: "127.0.0.1",
          port: socksReject.port,
          username: null,
          password: null,
        })(`${httpTarget.httpUrl}/echo`),
        {
          stage: "proxy_connect_failed",
          proxyType: "socks5",
          host: "127.0.0.1",
          port: socksReject.port,
          detailIncludes: "REP=2",
          messageIncludes: "代理拒绝了目标连接（socks5",
        },
      );
    } finally {
      await socksReject.close();
    }

    // HTTP 代理：CONNECT 407 / 403 / 502，明文 407 与 403 透传边界。
    const http407 = await createHttpProxy({ auth: { username: USER, password: PASSWORD } });
    try {
      const noAuth = createProxyFetch({
        type: "http",
        host: "127.0.0.1",
        port: http407.port,
        username: null,
        password: null,
      });
      await expectProxyError(
        noAuth(`${httpsTarget.localhostUrl}/echo`, {
          signal: undefined,
        }),
        {
          stage: "proxy_auth_failed",
          proxyType: "http",
          host: "127.0.0.1",
          port: http407.port,
          detailIncludes: "HTTP 407",
        },
      );
      await expectProxyError(noAuth(`${httpTarget.httpUrl}/echo`), {
        stage: "proxy_auth_failed",
        proxyType: "http",
        host: "127.0.0.1",
        port: http407.port,
        detailIncludes: "HTTP 407",
        messageIncludes: "代理认证失败（http",
      });
    } finally {
      await http407.close();
    }

    for (const status of [403, 502]) {
      const httpReject = await createHttpProxy({ mode: "reject", connectRejectStatus: status });
      try {
        await expectProxyError(
          createProxyFetch({
            type: "http",
            host: "127.0.0.1",
            port: httpReject.port,
            username: null,
            password: null,
          })(`${httpsTarget.localhostUrl}/echo`),
          {
            stage: "proxy_connect_failed",
            proxyType: "http",
            host: "127.0.0.1",
            port: httpReject.port,
            detailIncludes: `HTTP ${status}`,
          },
        );
      } finally {
        await httpReject.close();
      }
    }

    // 明文 HTTP 代理响应 403：协议边界下作为目标响应透传，不误判为代理错误。
    const httpPlain403 = await createHttpProxy({ mode: "reject", rejectStatus: 403 });
    httpTarget.reset();
    try {
      const response = await createProxyFetch({
        type: "http",
        host: "127.0.0.1",
        port: httpPlain403.port,
        username: null,
        password: null,
      })(`${httpTarget.httpUrl}/echo`);
      expect(response.status).toBe(403);
      expect(httpTarget.requests).toHaveLength(0);
    } finally {
      await httpPlain403.close();
    }

    // 非法响应与代理提前关闭。
    const socksInvalid = await createSocks5Proxy({ mode: "invalid-response" });
    try {
      await expectProxyError(
        createProxyFetch({
          type: "socks5",
          host: "127.0.0.1",
          port: socksInvalid.port,
          username: null,
          password: null,
        })(`${httpTarget.httpUrl}/echo`),
        {
          stage: "proxy_protocol_error",
          proxyType: "socks5",
          host: "127.0.0.1",
          port: socksInvalid.port,
          detailIncludes: "SOCKS5 版本非法",
          messageIncludes: "代理返回了非法响应（socks5",
        },
      );
    } finally {
      await socksInvalid.close();
    }
    const socksClose = await createSocks5Proxy({ mode: "close-immediately" });
    try {
      await expectProxyError(
        createProxyFetch({
          type: "socks5",
          host: "127.0.0.1",
          port: socksClose.port,
          username: null,
          password: null,
        })(`${httpTarget.httpUrl}/echo`),
        {
          stage: "proxy_unreachable",
          proxyType: "socks5",
          host: "127.0.0.1",
          port: socksClose.port,
          detailIncludes: "连接被代理关闭",
        },
      );
    } finally {
      await socksClose.close();
    }
    const httpInvalidPlain = await createHttpProxy({ mode: "invalid-response" });
    try {
      await expectProxyError(
        createProxyFetch({
          type: "http",
          host: "127.0.0.1",
          port: httpInvalidPlain.port,
          username: null,
          password: null,
        })(`${httpTarget.httpUrl}/echo`),
        {
          stage: "proxy_protocol_error",
          proxyType: "http",
          host: "127.0.0.1",
          port: httpInvalidPlain.port,
        },
      );
    } finally {
      await httpInvalidPlain.close();
    }
    const httpInvalidConnect = await createHttpProxy({ mode: "invalid-response" });
    try {
      await expectProxyError(
        createProxyFetch({
          type: "http",
          host: "127.0.0.1",
          port: httpInvalidConnect.port,
          username: null,
          password: null,
        })(`${httpsTarget.localhostUrl}/echo`),
        {
          stage: "proxy_protocol_error",
          proxyType: "http",
          host: "127.0.0.1",
          port: httpInvalidConnect.port,
          detailIncludes: "HTTP 代理响应行非法",
        },
      );
    } finally {
      await httpInvalidConnect.close();
    }
    const httpCloseConnect = await createHttpProxy({ mode: "close-immediately" });
    try {
      await expectProxyError(
        createProxyFetch({
          type: "http",
          host: "127.0.0.1",
          port: httpCloseConnect.port,
          username: null,
          password: null,
        })(`${httpsTarget.localhostUrl}/echo`),
        {
          stage: "proxy_unreachable",
          proxyType: "http",
          host: "127.0.0.1",
          port: httpCloseConnect.port,
          detailIncludes: "连接被代理关闭",
        },
      );
    } finally {
      await httpCloseConnect.close();
    }

    // 代理挂起 + Abort：reject 调用方 abort reason，不归类为 ProxyTransportError。
    const socksHang = await createSocks5Proxy({ mode: "hang" });
    try {
      const controller = new AbortController();
      const pending = createProxyFetch({
        type: "socks5",
        host: "127.0.0.1",
        port: socksHang.port,
        username: null,
        password: null,
      })(`${httpTarget.httpUrl}/echo`, { signal: controller.signal });
      setTimeout(() => controller.abort(new Error("handshake-timeout")), 30);
      const aborted = await pending.catch((e) => e);
      expect(aborted).not.toBeInstanceOf(ProxyTransportError);
      expect(aborted.message).toContain("handshake-timeout");
    } finally {
      await socksHang.close();
    }
    const httpHang = await createHttpProxy({ mode: "hang" });
    try {
      const controller = new AbortController();
      const pending = createProxyFetch({
        type: "http",
        host: "127.0.0.1",
        port: httpHang.port,
        username: null,
        password: null,
      })(`${httpTarget.httpUrl}/echo`, { signal: controller.signal });
      setTimeout(() => controller.abort(new Error("timeout")), 30);
      const aborted = await pending.catch((e) => e);
      expect(aborted).not.toBeInstanceOf(ProxyTransportError);
      expect(aborted.message).toContain("timeout");
    } finally {
      await httpHang.close();
    }

    // 目标 URL 不允许 userinfo 或 fragment。
    for (const url of ["http://user:pass@127.0.0.1:1/x", "http://127.0.0.1:1/x#frag"]) {
      const error = await createProxyFetch({
        type: "http",
        host: "127.0.0.1",
        port: deadPort,
        username: null,
        password: null,
      })(url).catch((e) => e);
      expect(error).toBeInstanceOf(TypeError);
    }
  });
});
