import { createHash } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 测试用回环桩：HTTP/HTTPS echo 目标、SOCKS5 代理桩与 HTTP 代理桩。
 * 仅监听 127.0.0.1 的系统分配端口，测试结束全部关闭；
 * 仅使用占位凭据（如 u1/p1），不依赖外网或真实代理。
 */

export type RecordedRequest = {
  method: string;
  path: string;
  headers: Record<string, string>;
  bodyLen: number;
  sha256: string;
};

export type EchoTarget = {
  port: number;
  httpUrl: string;
  localhostUrl: string;
  url: string;
  requests: RecordedRequest[];
  reset(): void;
  close(): Promise<void>;
};

export type EchoTargetOptions = {
  tls?: { cert: string; key: string };
  handler?: (request: Request) => Response | Promise<Response>;
};

async function recordRequest(request: Request): Promise<RecordedRequest> {
  const bytes = new Uint8Array(await request.clone().arrayBuffer());
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const url = new URL(request.url);
  return {
    method: request.method,
    path: url.pathname + url.search,
    headers,
    bodyLen: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

function defaultEchoHandler(request: Request, url: URL): Response | Promise<Response> | null {
  if (url.pathname.endsWith("/binary")) {
    const size = Number(url.searchParams.get("size") ?? "1024");
    const bytes = new Uint8Array(size);
    for (let index = 0; index < size; index += 1) bytes[index] = index % 251;
    return new Response(bytes, {
      headers: {
        "content-type": "application/octet-stream",
        "content-length": String(size),
      },
    });
  }
  if (url.pathname.endsWith("/stream")) {
    const count = Number(url.searchParams.get("n") ?? "3");
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let index = 0; index < count; index += 1) {
          controller.enqueue(encoder.encode(`chunk-${index};`));
        }
        controller.close();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/plain" } });
  }
  if (url.pathname.endsWith("/slow")) {
    const ms = Number(url.searchParams.get("ms") ?? "100");
    return Bun.sleep(ms).then(() => Response.json({ slow: ms }));
  }
  if (url.pathname.endsWith("/status")) {
    const code = Number(url.searchParams.get("code") ?? "200");
    return new Response("status", { status: code });
  }
  return null;
}

export async function createEchoTarget(options: EchoTargetOptions = {}): Promise<EchoTarget> {
  const requests: RecordedRequest[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    ...(options.tls === undefined
      ? {}
      : { tls: { cert: options.tls.cert, key: options.tls.key } }),
    async fetch(request) {
      requests.push(await recordRequest(request));
      if (options.handler !== undefined) return await options.handler(request);
      const url = new URL(request.url);
      const echoed = defaultEchoHandler(request, url);
      if (echoed !== null) return await echoed;
      return Response.json({
        method: request.method,
        path: url.pathname + url.search,
        headers: Object.fromEntries(request.headers.entries()),
      });
    },
  });
  const port = server.port as number;
  const scheme = options.tls === undefined ? "http" : "https";
  return {
    port,
    httpUrl: `http://127.0.0.1:${port}`,
    localhostUrl: `${scheme}://localhost:${port}`,
    url: `${scheme}://127.0.0.1:${port}`,
    requests,
    reset() {
      requests.length = 0;
    },
    async close() {
      server.stop(true);
    },
  };
}

export type ProxyStubMode =
  | "ok"
  | "hang"
  | "close-immediately"
  | "invalid-response"
  | "reject";

export type Socks5ProxyOptions = {
  auth?: { username: string; password: string };
  /** 强制选择认证方法（如 2 表示要求用户名/口令、0xFF 表示无可用方法）。 */
  selectMethod?: number;
  /** 认证回复状态码（默认 0；非 0 表示认证失败）。 */
  authStatus?: number;
  /** 认证回复版本（默认 1）。 */
  authVersion?: number;
  /** CONNECT 回复 REP（默认 0 成功；2 表示规则拒绝）。 */
  connectRep?: number;
  mode?: ProxyStubMode;
};

export type Socks5ProxyStats = {
  connections: number;
  greetings: { methods: number[] }[];
  auths: { username: string; password: string }[];
  connects: { atyp: number; host: string; port: number; cmd: number }[];
};

export type Socks5Proxy = {
  host: string;
  port: number;
  stats: Socks5ProxyStats;
  reset(): void;
  close(): Promise<void>;
};

function ipv6ToString(bytes: Buffer): string {
  const groups: string[] = [];
  for (let index = 0; index < 16; index += 2) {
    groups.push(bytes.readUInt16BE(index).toString(16));
  }
  return groups.join(":");
}

export async function createSocks5Proxy(options: Socks5ProxyOptions = {}): Promise<Socks5Proxy> {
  const stats: Socks5ProxyStats = { connections: 0, greetings: [], auths: [], connects: [] };
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    stats.connections += 1;
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    const mode = options.mode ?? "ok";
    if (mode === "close-immediately") {
      socket.destroy();
      return;
    }
    if (mode === "hang") return;
    if (mode === "invalid-response") {
      socket.write(Buffer.from([4, 0]));
      return;
    }
    let buffer = Buffer.alloc(0);
    let stage: "greeting" | "auth" | "request" | "tunnel" = "greeting";
    let selectedMethod = 0;
    let targetSocket: net.Socket | null = null;

    const failAndClose = () => socket.destroy();

    const process = () => {
      try {
        if (stage === "greeting") {
          if (buffer.length < 2) return;
          const version = buffer[0];
          const count = buffer[1] as number;
          if (buffer.length < 2 + count) return;
          const methods = [...buffer.subarray(2, 2 + count)];
          buffer = buffer.subarray(2 + count);
          stats.greetings.push({ methods });
          if (version !== 5) {
            socket.write(Buffer.from([5, 0xff]));
            failAndClose();
            return;
          }
          if (options.selectMethod !== undefined) {
            selectedMethod = options.selectMethod;
          } else if (options.auth !== undefined) {
            selectedMethod = methods.includes(2) ? 2 : 0xff;
          } else {
            selectedMethod = methods.includes(0) ? 0 : methods.includes(2) ? 2 : 0xff;
          }
          socket.write(Buffer.from([5, selectedMethod]));
          if (selectedMethod === 0xff) {
            failAndClose();
            return;
          }
          stage = selectedMethod === 2 ? "auth" : "request";
          process();
          return;
        }
        if (stage === "auth") {
          if (buffer.length < 2) return;
          const version = buffer[0];
          const userLen = buffer[1] as number;
          if (buffer.length < 2 + userLen + 1) return;
          const passLen = buffer[2 + userLen] as number;
          if (buffer.length < 2 + userLen + 1 + passLen) return;
          const username = buffer.subarray(2, 2 + userLen).toString("utf8");
          const password = buffer
            .subarray(2 + userLen + 1, 2 + userLen + 1 + passLen)
            .toString("utf8");
          buffer = buffer.subarray(2 + userLen + 1 + passLen);
          stats.auths.push({ username, password });
          const authVersion = version === 1 ? (options.authVersion ?? 1) : 2;
          const expected = options.auth;
          const ok =
            expected !== undefined &&
            username === expected.username &&
            password === expected.password;
          const status = ok ? 0 : (options.authStatus ?? 1);
          socket.write(Buffer.from([authVersion, status]));
          if (authVersion !== 1 || status !== 0) {
            failAndClose();
            return;
          }
          stage = "request";
          process();
          return;
        }
        if (stage === "request") {
          if (buffer.length < 4) return;
          const cmd = buffer[1] as number;
          const atyp = buffer[3] as number;
          let host = "";
          let offset = 4;
          if (atyp === 1) {
            if (buffer.length < offset + 4 + 2) return;
            host = Array.from(buffer.subarray(offset, offset + 4)).join(".");
            offset += 4;
          } else if (atyp === 3) {
            if (buffer.length < offset + 1) return;
            const len = buffer[offset] as number;
            if (buffer.length < offset + 1 + len + 2) return;
            host = buffer.subarray(offset + 1, offset + 1 + len).toString("utf8");
            offset += 1 + len;
          } else if (atyp === 4) {
            if (buffer.length < offset + 16 + 2) return;
            host = ipv6ToString(buffer.subarray(offset, offset + 16));
            offset += 16;
          } else {
            socket.write(Buffer.from([5, 8, 0, 1, 0, 0, 0, 0, 0, 0]));
            failAndClose();
            return;
          }
          const port = buffer.readUInt16BE(offset);
          offset += 2;
          const leftover = buffer.subarray(offset);
          buffer = Buffer.alloc(0);
          stats.connects.push({ atyp, host, port, cmd });
          const rep = mode === "reject" ? (options.connectRep ?? 2) : (options.connectRep ?? 0);
          if (rep !== 0) {
            socket.write(Buffer.from([5, rep, 0, 1, 0, 0, 0, 0, 0, 0]));
            failAndClose();
            return;
          }
          stage = "tunnel";
          const target = net.connect(port, host);
          targetSocket = target;
          sockets.add(target);
          target.on("close", () => sockets.delete(target));
          target.on("error", () => {
            socket.destroy();
          });
          target.on("connect", () => {
            socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
            if (leftover.length > 0) target.write(leftover);
            target.pipe(socket);
            socket.pipe(target);
          });
          return;
        }
      } catch {
        failAndClose();
      }
    };

    socket.on("data", (chunk: Buffer) => {
      if (stage === "tunnel") return;
      buffer = Buffer.concat([buffer, chunk]);
      process();
    });
    socket.on("close", () => {
      targetSocket?.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    host: "127.0.0.1",
    port,
    stats,
    reset() {
      stats.connections = 0;
      stats.greetings.length = 0;
      stats.auths.length = 0;
      stats.connects.length = 0;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export type HttpProxyOptions = {
  auth?: { username: string; password: string };
  mode?: ProxyStubMode;
  /** `reject` 模式返回的状态码；默认 403（明文/隧道共用）。 */
  rejectStatus?: number;
  /** 仅 CONNECT 拒绝状态码；优先于 rejectStatus。 */
  connectRejectStatus?: number;
};

export type HttpProxyStats = {
  connections: number;
  requests: { method: string; url: string; headers: Record<string, string> }[];
  connects: { target: string; headers: Record<string, string> }[];
};

export type HttpProxy = {
  host: string;
  port: number;
  stats: HttpProxyStats;
  reset(): void;
  close(): Promise<void>;
};

function expectedProxyAuth(options: HttpProxyOptions): string | null {
  if (options.auth === undefined) return null;
  return `Basic ${Buffer.from(
    `${options.auth.username}:${options.auth.password}`,
    "utf8",
  ).toString("base64")}`;
}

export async function createHttpProxy(options: HttpProxyOptions = {}): Promise<HttpProxy> {
  const stats: HttpProxyStats = { connections: 0, requests: [], connects: [] };
  const sockets = new Set<{ destroy(error?: Error): unknown }>();
  const server = http.createServer((request, response) => {
    stats.connections += 1;
    const mode = options.mode ?? "ok";
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(", ") : value;
    }
    stats.requests.push({ method: request.method ?? "GET", url: request.url ?? "", headers });
    const expected = expectedProxyAuth(options);
    if (expected !== null && request.headers["proxy-authorization"] !== expected) {
      response.writeHead(407, { "proxy-authenticate": 'Basic realm="test"', "content-length": "0" });
      response.end();
      request.resume();
      return;
    }
    if (mode === "hang") return;
    if (mode === "close-immediately") {
      request.socket.destroy();
      return;
    }
    if (mode === "invalid-response") {
      request.socket.write("NOT HTTP\r\n\r\n");
      request.socket.destroy();
      return;
    }
    if (mode === "reject") {
      const status = options.rejectStatus ?? 403;
      response.writeHead(status, { "content-length": "0" });
      response.end();
      request.resume();
      return;
    }
    let target: URL;
    try {
      target = new URL(request.url ?? "");
    } catch {
      response.writeHead(400, { "content-length": "0" });
      response.end();
      request.resume();
      return;
    }
    const forwarded: Record<string, string | string[] | undefined> = { ...request.headers };
    delete forwarded["proxy-authorization"];
    delete forwarded["proxy-connection"];
    const upstream = http.request(
      {
        hostname: target.hostname,
        port: Number(target.port || 80),
        method: request.method,
        path: `${target.pathname}${target.search}`,
        headers: forwarded,
      },
      (upstreamResponse) => {
        response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
        upstreamResponse.pipe(response);
      },
    );
    upstream.on("error", () => {
      if (!response.headersSent) response.writeHead(502, { "content-length": "0" });
      response.end();
    });
    request.pipe(upstream);
  });

  server.on("connect", (request, clientSocket, head) => {
    stats.connections += 1;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(request.headers)) {
      if (value !== undefined) headers[key] = Array.isArray(value) ? value.join(", ") : value;
    }
    const target = request.url ?? "";
    stats.connects.push({ target, headers });
    sockets.add(clientSocket);
    clientSocket.on("close", () => sockets.delete(clientSocket));
    clientSocket.on("error", () => clientSocket.destroy());
    const mode = options.mode ?? "ok";
    const expected = expectedProxyAuth(options);
    if (expected !== null && request.headers["proxy-authorization"] !== expected) {
      clientSocket.write(
        "HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"test\"\r\nContent-Length: 0\r\n\r\n",
      );
      clientSocket.destroy();
      return;
    }
    if (mode === "hang") return;
    if (mode === "close-immediately") {
      clientSocket.destroy();
      return;
    }
    if (mode === "invalid-response") {
      clientSocket.write("BAD RESPONSE\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    if (mode === "reject") {
      const status = options.connectRejectStatus ?? options.rejectStatus ?? 403;
      clientSocket.write(
        `HTTP/1.1 ${status} Forbidden\r\nContent-Length: 0\r\n\r\n`,
      );
      clientSocket.destroy();
      return;
    }
    const match = /^\[([^\]]+)\]:(\d+)$/.exec(target) ?? /^([^:]+):(\d+)$/.exec(target);
    if (match === null) {
      clientSocket.write("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    const host = match[1] as string;
    const port = Number(match[2]);
    const targetSocket = net.connect(port, host);
    sockets.add(targetSocket);
    targetSocket.on("close", () => sockets.delete(targetSocket));
    targetSocket.on("error", () => clientSocket.destroy());
    clientSocket.on("close", () => targetSocket.destroy());
    targetSocket.on("connect", () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) targetSocket.write(head);
      targetSocket.pipe(clientSocket);
      clientSocket.pipe(targetSocket);
    });
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    host: "127.0.0.1",
    port,
    stats,
    reset() {
      stats.connections = 0;
      stats.requests.length = 0;
      stats.connects.length = 0;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export type TestTlsCerts = {
  /** SAN 含 DNS:localhost 与 IP:127.0.0.1 的自签证书（仅测试用）。 */
  cert: string;
  key: string;
  /** 仅 SAN DNS:localhost 的自签证书（用于主机名校验失败用例）。 */
  certLocalhostOnly: string;
  keyLocalhostOnly: string;
  cleanup(): Promise<void>;
};

export async function createTestTlsCerts(): Promise<TestTlsCerts> {
  const directory = await mkdtemp(join(tmpdir(), "agentflow-proxy-certs-"));
  const generate = (san: string, prefix: string) => {
    const keyPath = join(directory, `${prefix}-key.pem`);
    const certPath = join(directory, `${prefix}-cert.pem`);
    const result = Bun.spawnSync(
      [
        "openssl",
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        `subjectAltName=${san}`,
      ],
      { stdout: "ignore", stderr: "pipe" },
    );
    if (result.exitCode !== 0) {
      throw new Error(
        `openssl 生成测试证书失败：${new TextDecoder().decode(result.stderr)}`,
      );
    }
    return { keyPath, certPath };
  };
  const both = generate("DNS:localhost,IP:127.0.0.1", "both");
  const localhost = generate("DNS:localhost", "localhost");
  const [cert, key, certLocalhostOnly, keyLocalhostOnly] = await Promise.all([
    readFile(both.certPath, "utf8"),
    readFile(both.keyPath, "utf8"),
    readFile(localhost.certPath, "utf8"),
    readFile(localhost.keyPath, "utf8"),
  ]);
  return {
    cert,
    key,
    certLocalhostOnly,
    keyLocalhostOnly,
    async cleanup() {
      await rm(directory, { recursive: true, force: true });
    },
  };
}
