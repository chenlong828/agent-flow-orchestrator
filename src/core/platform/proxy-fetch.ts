import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import type {
  ClientProxyConfig,
  ClientProxyErrorStage,
} from "../kernel/ports.ts";

/**
 * 统一出站代理传输（SOCKS5 / HTTP 代理，HTTP/HTTPS 目标）。
 * 与 af-client 同构实现；仅支持 HTTP/1.1，不跟随重定向，不读取全局代理环境变量。
 * 每条请求独立建立代理连接；失败抛出脱敏的 ProxyTransportError（不含用户名/口令/认证头）。
 */
export type ProxyConfig = ClientProxyConfig;
export type ProxyErrorStage = ClientProxyErrorStage;
export type ProxyFetchTls = { ca?: string; rejectUnauthorized?: boolean };
export type ProxyFetchInit = {
  method?: string;
  headers?: HeadersInit;
  body?: string | Uint8Array | ArrayBuffer | ArrayBufferView | null;
  signal?: AbortSignal;
};
export type ProxyFetch = (input: string | URL, init?: ProxyFetchInit) => Promise<Response>;

export class ProxyTransportError extends Error {
  readonly stage: ProxyErrorStage;
  readonly proxyType: "socks5" | "http";
  readonly proxyHost: string;
  readonly proxyPort: number;
  readonly detail?: string;

  constructor(stage: ProxyErrorStage, proxy: ProxyConfig, detail?: string) {
    const label = `${proxy.type} ${proxy.host}:${proxy.port}`;
    const tail = detail === undefined || detail === "" ? "" : `，${detail}`;
    const message =
      stage === "proxy_unreachable"
        ? `代理不可达（${label}${tail}）`
        : stage === "proxy_auth_failed"
          ? `代理认证失败（${label}${tail}）`
          : stage === "proxy_connect_failed"
            ? `代理拒绝了目标连接（${label}${tail}）`
            : `代理返回了非法响应（${label}${tail}）`;
    super(message);
    this.name = "ProxyTransportError";
    this.stage = stage;
    this.proxyType = proxy.type;
    this.proxyHost = proxy.host;
    this.proxyPort = proxy.port;
    this.detail = detail;
  }
}

const MAX_PROXY_HEAD_BYTES = 16 * 1024;

function hasAuth(proxy: ProxyConfig): boolean {
  return (
    typeof proxy.username === "string" &&
    proxy.username !== "" &&
    typeof proxy.password === "string" &&
    proxy.password !== ""
  );
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason;
  if (reason instanceof Error) return reason;
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function isIpHost(host: string): boolean {
  return net.isIP(host) !== 0;
}

function connectHostOf(url: URL): { host: string; port: number } {
  const host =
    url.hostname.startsWith("[") && url.hostname.endsWith("]")
      ? url.hostname.slice(1, -1)
      : url.hostname;
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  return { host, port };
}

function headersToRecord(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (headers === undefined) return out;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[String(key).toLowerCase()] = String(value);
    return out;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined) out[key.toLowerCase()] = String(value);
  }
  return out;
}

function bodyBytes(body: ProxyFetchInit["body"]): Buffer | undefined {
  if (body === undefined || body === null) return undefined;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(new Uint8Array(body));
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }
  throw new TypeError("代理传输不支持该请求体类型");
}

async function connectProxy(proxy: ProxyConfig, signal: AbortSignal): Promise<net.Socket> {
  if (signal.aborted) throw abortError(signal);
  return await new Promise<net.Socket>((resolve, reject) => {
    let settled = false;
    const sock = net.connect(proxy.port, proxy.host);
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      signal.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      const error = abortError(signal);
      sock.destroy();
      finish(() => reject(error));
    };
    const onError = (error: Error) => {
      sock.destroy();
      const code = (error as NodeJS.ErrnoException).code;
      finish(() => reject(new ProxyTransportError("proxy_unreachable", proxy, code)));
    };
    const onConnect = () => finish(() => resolve(sock));
    const cleanup = () => {
      sock.off("error", onError);
      sock.off("connect", onConnect);
    };
    sock.once("connect", onConnect);
    sock.once("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function readerFor(sock: net.Socket) {
  const state = { buf: Buffer.alloc(0), ended: false, error: null as Error | null };
  const wake = () => {
    for (const fn of waiters) fn();
    waiters = [];
  };
  let waiters: (() => void)[] = [];
  const onData = (chunk: Buffer) => {
    state.buf = Buffer.concat([state.buf, chunk]);
    wake();
  };
  const onError = (error: Error) => {
    state.error = error;
    wake();
  };
  const onClose = () => {
    state.ended = true;
    wake();
  };
  sock.on("data", onData);
  sock.on("error", onError);
  sock.on("close", onClose);

  const wait = (signal: AbortSignal): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError(signal));
        return;
      }
      const onAbort = () => {
        cleanup();
        reject(abortError(signal));
      };
      const done = () => {
        cleanup();
        resolve();
      };
      const cleanup = () => {
        signal.removeEventListener("abort", onAbort);
        const index = waiters.indexOf(done);
        if (index >= 0) waiters.splice(index, 1);
      };
      waiters.push(done);
      signal.addEventListener("abort", onAbort, { once: true });
    });

  const readExactly = async (
    length: number,
    signal: AbortSignal,
    proxy: ProxyConfig,
  ): Promise<Buffer> => {
    while (state.buf.length < length) {
      if (signal.aborted) throw abortError(signal);
      if (state.error !== null) {
        throw new ProxyTransportError(
          "proxy_unreachable",
          proxy,
          (state.error as NodeJS.ErrnoException).code,
        );
      }
      if (state.ended) {
        throw new ProxyTransportError("proxy_unreachable", proxy, "连接被代理关闭");
      }
      await wait(signal);
    }
    const out = state.buf.subarray(0, length);
    state.buf = state.buf.subarray(length);
    return out;
  };

  const readUntil = async (
    delimiter: Buffer,
    signal: AbortSignal,
    proxy: ProxyConfig,
  ): Promise<Buffer> => {
    while (true) {
      const index = state.buf.indexOf(delimiter);
      if (index >= 0) {
        const end = index + delimiter.length;
        if (end > MAX_PROXY_HEAD_BYTES) {
          throw new ProxyTransportError("proxy_protocol_error", proxy, "响应头超过上限");
        }
        const out = state.buf.subarray(0, end);
        state.buf = state.buf.subarray(end);
        return out;
      }
      if (state.buf.length > MAX_PROXY_HEAD_BYTES) {
        throw new ProxyTransportError("proxy_protocol_error", proxy, "响应头超过上限");
      }
      if (signal.aborted) throw abortError(signal);
      if (state.error !== null) {
        throw new ProxyTransportError(
          "proxy_unreachable",
          proxy,
          (state.error as NodeJS.ErrnoException).code,
        );
      }
      if (state.ended) {
        if (state.buf.length > 0) {
          throw new ProxyTransportError("proxy_protocol_error", proxy, "响应不完整");
        }
        throw new ProxyTransportError("proxy_unreachable", proxy, "连接被代理关闭");
      }
      await wait(signal);
    }
  };

  const detach = () => {
    sock.off("data", onData);
    sock.off("error", onError);
    sock.off("close", onClose);
  };
  return { state, readExactly, readUntil, detach };
}

function expandIpv6(host: string): Buffer {
  const parts = host.split("::");
  const head = parts[0] === "" || parts[0] === undefined ? [] : parts[0].split(":");
  let tail = parts.length > 1 && parts[1] !== "" && parts[1] !== undefined ? parts[1].split(":") : [];
  const dotted = tail.length > 0 ? tail[tail.length - 1] : undefined;
  if (dotted !== undefined && dotted.includes(".")) {
    const octets = dotted.split(".").map(Number);
    const high = ((octets[0] ?? 0) << 8) | (octets[1] ?? 0);
    const low = ((octets[2] ?? 0) << 8) | (octets[3] ?? 0);
    tail = [...tail.slice(0, -1), high.toString(16), low.toString(16)];
  }
  const fill = 8 - head.length - tail.length;
  const groups = [...head, ...Array(Math.max(0, fill)).fill("0"), ...tail];
  const out = Buffer.alloc(16);
  for (let index = 0; index < 8; index += 1) {
    out.writeUInt16BE(parseInt(groups[index] ?? "0", 16), index * 2);
  }
  return out;
}

async function socksHandshake(
  sock: net.Socket,
  proxy: ProxyConfig,
  targetHost: string,
  targetPort: number,
  signal: AbortSignal,
): Promise<void> {
  const reader = readerFor(sock);
  const auth = hasAuth(proxy);
  sock.write(Buffer.from(auth ? [5, 1, 2] : [5, 1, 0]));
  const greet = await reader.readExactly(2, signal, proxy);
  if (greet[0] !== 5) {
    throw new ProxyTransportError("proxy_protocol_error", proxy, "SOCKS5 版本非法");
  }
  const method = greet[1] as number;
  if (method === 0xff) {
    throw new ProxyTransportError("proxy_auth_failed", proxy, "SOCKS5 未接受认证方式");
  }
  if (method === 2) {
    if (!auth) {
      throw new ProxyTransportError("proxy_auth_failed", proxy, "代理要求用户名/密码认证");
    }
    const user = Buffer.from(proxy.username as string, "utf8");
    const pass = Buffer.from(proxy.password as string, "utf8");
    if (user.length > 255 || pass.length > 255) {
      throw new ProxyTransportError("proxy_auth_failed", proxy, "SOCKS5 用户名/密码过长");
    }
    sock.write(
      Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]),
    );
    const authReply = await reader.readExactly(2, signal, proxy);
    if (authReply[0] !== 1) {
      throw new ProxyTransportError("proxy_protocol_error", proxy, "SOCKS5 认证响应非法");
    }
    if (authReply[1] !== 0) {
      throw new ProxyTransportError("proxy_auth_failed", proxy, "SOCKS5 用户名/密码错误");
    }
  } else if (method !== 0) {
    throw new ProxyTransportError("proxy_protocol_error", proxy, "SOCKS5 返回不支持的认证方式");
  } else if (auth) {
    // 配置了认证但只提供用户名/密码方法，服务端选择未提供的方法按协议错误处理。
    throw new ProxyTransportError("proxy_protocol_error", proxy, "SOCKS5 返回不支持的认证方式");
  }

  const ipVersion = net.isIP(targetHost);
  const portBuf = Buffer.from([(targetPort >> 8) & 0xff, targetPort & 0xff]);
  let request: Buffer;
  if (ipVersion === 4) {
    request = Buffer.concat([
      Buffer.from([5, 1, 0, 1]),
      Buffer.from(targetHost.split(".").map(Number)),
      portBuf,
    ]);
  } else if (ipVersion === 6) {
    request = Buffer.concat([Buffer.from([5, 1, 0, 4]), expandIpv6(targetHost), portBuf]);
  } else {
    const hostBuf = Buffer.from(targetHost, "utf8");
    if (hostBuf.length > 255) {
      throw new ProxyTransportError("proxy_protocol_error", proxy, "目标主机名过长");
    }
    request = Buffer.concat([
      Buffer.from([5, 1, 0, 3, hostBuf.length]),
      hostBuf,
      portBuf,
    ]);
  }
  sock.write(request);
  const head = await reader.readExactly(4, signal, proxy);
  if (head[0] !== 5) {
    throw new ProxyTransportError("proxy_protocol_error", proxy, "SOCKS5 响应版本非法");
  }
  const rep = head[1] as number;
  const atyp = head[3] as number;
  let skip: number;
  if (atyp === 1) {
    skip = 4 + 2;
  } else if (atyp === 3) {
    const length = (await reader.readExactly(1, signal, proxy))[0] as number;
    skip = length + 2;
  } else if (atyp === 4) {
    skip = 16 + 2;
  } else {
    throw new ProxyTransportError("proxy_protocol_error", proxy, "SOCKS5 地址类型非法");
  }
  await reader.readExactly(skip, signal, proxy);
  if (rep !== 0) {
    throw new ProxyTransportError("proxy_connect_failed", proxy, `REP=${rep}`);
  }
  const leftover = reader.state.buf;
  reader.detach();
  if (leftover.length > 0) sock.unshift(leftover);
}

async function httpConnectHandshake(
  sock: net.Socket,
  proxy: ProxyConfig,
  targetHost: string,
  targetPort: number,
  signal: AbortSignal,
): Promise<void> {
  const reader = readerFor(sock);
  const hostPart = net.isIP(targetHost) === 6 ? `[${targetHost}]` : targetHost;
  const authority = `${hostPart}:${targetPort}`;
  const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`, "Proxy-Connection: Keep-Alive"];
  if (hasAuth(proxy)) {
    const token = Buffer.from(
      `${proxy.username as string}:${proxy.password as string}`,
      "utf8",
    ).toString("base64");
    lines.push(`Proxy-Authorization: Basic ${token}`);
  }
  sock.write(`${lines.join("\r\n")}\r\n\r\n`);
  const raw = await reader.readUntil(Buffer.from("\r\n\r\n"), signal, proxy);
  const head = raw.toString("latin1");
  const statusLine = head.split("\r\n")[0] ?? "";
  const match = /^HTTP\/1\.[01] (\d{3}) /.exec(statusLine);
  if (match === null) {
    throw new ProxyTransportError("proxy_protocol_error", proxy, "HTTP 代理响应行非法");
  }
  const status = Number(match[1]);
  if (status === 407) {
    throw new ProxyTransportError("proxy_auth_failed", proxy, "HTTP 407");
  }
  if (status < 200 || status >= 300) {
    throw new ProxyTransportError("proxy_connect_failed", proxy, `HTTP ${status}`);
  }
  const leftover = reader.state.buf;
  reader.detach();
  if (leftover.length > 0) sock.unshift(leftover);
}

async function wrapTls(
  raw: net.Socket,
  targetHost: string,
  tlsOptions: ProxyFetchTls | undefined,
  signal: AbortSignal,
): Promise<tls.TLSSocket> {
  if (signal.aborted) {
    raw.destroy();
    throw abortError(signal);
  }
  return await new Promise<tls.TLSSocket>((resolve, reject) => {
    const options: tls.ConnectionOptions = {
      socket: raw,
      host: targetHost,
      ...(isIpHost(targetHost) ? {} : { servername: targetHost }),
      ...(tlsOptions?.ca === undefined ? {} : { ca: tlsOptions.ca }),
      rejectUnauthorized: tlsOptions?.rejectUnauthorized ?? true,
    };
    const tlsSock = tls.connect(options);
    const cleanup = () => {
      tlsSock.off("secureConnect", onSecure);
      tlsSock.off("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const onSecure = () => {
      cleanup();
      resolve(tlsSock);
    };
    const onError = (error: Error) => {
      cleanup();
      raw.destroy();
      reject(error);
    };
    const onAbort = () => {
      cleanup();
      const error = abortError(signal);
      raw.destroy();
      reject(error);
    };
    tlsSock.once("secureConnect", onSecure);
    tlsSock.once("error", onError);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function toFetchHeaders(raw: http.IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

function bodylessStatus(status: number, method: string): boolean {
  return method === "HEAD" || status === 204 || status === 205 || status === 304 || status === 101;
}

function nodeResponseToFetch(
  res: http.IncomingMessage,
  req: http.ClientRequest,
  method: string,
  signal: AbortSignal,
  cleanupSignal: () => void,
): Response {
  const status = res.statusCode ?? 0;
  const headers = toFetchHeaders(res.headers);
  if (bodylessStatus(status, method)) {
    res.resume();
    cleanupSignal();
    return new Response(null, { status, headers });
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let done = false;
      const finish = (fn: () => void) => {
        if (done) return;
        done = true;
        res.off("data", onData);
        res.off("end", onEnd);
        res.off("error", onError);
        res.off("aborted", onAborted);
        res.off("close", onClose);
        signal.removeEventListener("abort", onAbort);
        cleanupSignal();
        fn();
      };
      const onData = (chunk: Buffer) => {
        try {
          controller.enqueue(new Uint8Array(chunk));
        } catch {
          res.destroy();
        }
      };
      const onEnd = () => finish(() => controller.close());
      const onError = (error: Error) => finish(() => controller.error(error));
      const onAborted = () => {
        const error = new Error("response aborted");
        error.name = "AbortError";
        finish(() => controller.error(error));
      };
      const onClose = () => {
        if (!res.complete) {
          const error = new Error("response closed before complete");
          finish(() => controller.error(error));
        }
      };
      const onAbort = () => {
        const error = abortError(signal);
        res.destroy(error);
        req.destroy(error);
        finish(() => controller.error(error));
      };
      res.on("data", onData);
      res.on("end", onEnd);
      res.on("error", onError);
      res.on("aborted", onAborted);
      res.on("close", onClose);
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    },
    cancel() {
      res.destroy();
      req.destroy();
      cleanupSignal();
    },
  });
  return new Response(stream, { status, headers });
}

function issueNodeRequest(options: {
  proxy: ProxyConfig;
  targetUrl: URL;
  init: ProxyFetchInit;
  signal: AbortSignal;
  createConnection?: () => net.Socket;
  viaProxyPlain?: boolean;
}): Promise<Response> {
  const { proxy, targetUrl, init, signal, createConnection, viaProxyPlain } = options;
  const method = (init.method ?? "GET").toUpperCase();
  const target = connectHostOf(targetUrl);
  const headers = headersToRecord(init.headers);
  delete headers["proxy-authorization"];
  headers.host = targetUrl.host;
  headers.connection = "close";
  const body = bodyBytes(init.body);
  if (body !== undefined) headers["content-length"] = String(body.byteLength);

  let requestOptions: http.RequestOptions;
  if (viaProxyPlain === true) {
    const auth = hasAuth(proxy)
      ? {
          "proxy-authorization": `Basic ${Buffer.from(
            `${proxy.username as string}:${proxy.password as string}`,
            "utf8",
          ).toString("base64")}`,
        }
      : {};
    requestOptions = {
      host: proxy.host,
      port: proxy.port,
      method,
      path: targetUrl.toString(),
      headers: { ...headers, ...auth },
      agent: false,
    };
  } else {
    requestOptions = {
      method,
      path: `${targetUrl.pathname}${targetUrl.search}`,
      headers,
      createConnection: createConnection as () => net.Socket,
    };
  }

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };
    let req: http.ClientRequest;
    const onAbort = () => {
      const error = abortError(signal);
      req?.destroy(error);
      if (!settled) {
        settled = true;
        cleanup();
        reject(error);
      }
    };
    try {
      req = http.request(requestOptions, (res) => {
        if (settled) {
          res.destroy();
          return;
        }
        const status = res.statusCode ?? 0;
        if (viaProxyPlain === true && status === 407) {
          res.resume();
          req.destroy();
          settled = true;
          cleanup();
          reject(new ProxyTransportError("proxy_auth_failed", proxy, "HTTP 407"));
          return;
        }
        settled = true;
        resolve(nodeResponseToFetch(res, req, method, signal, cleanup));
      });
    } catch (error) {
      cleanup();
      reject(error);
      return;
    }
    req.on("error", (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (signal.aborted) {
        reject(abortError(signal));
        return;
      }
      const code = (error as NodeJS.ErrnoException).code;
      if (viaProxyPlain === true) {
        if (
          code === "ECONNREFUSED" ||
          code === "ENOTFOUND" ||
          code === "EHOSTUNREACH" ||
          code === "ENETUNREACH" ||
          code === "ETIMEDOUT"
        ) {
          reject(new ProxyTransportError("proxy_unreachable", proxy, code));
        } else if (code?.startsWith("HPE_")) {
          reject(new ProxyTransportError("proxy_protocol_error", proxy, code));
        } else {
          reject(new ProxyTransportError("proxy_unreachable", proxy, code ?? error.message));
        }
        return;
      }
      reject(error);
    });
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    if (body === undefined) req.end();
    else req.end(body);
  });
}

function isProxyNetworkCode(code: string | undefined): boolean {
  return (
    code === "ECONNREFUSED" ||
    code === "ECONNRESET" ||
    code === "ENOTFOUND" ||
    code === "EHOSTUNREACH" ||
    code === "ENETUNREACH" ||
    code === "ETIMEDOUT"
  );
}

export function createProxyFetch(
  proxy: ProxyConfig,
  tlsOptions?: ProxyFetchTls,
): ProxyFetch {
  return async (input, init = {}) => {
    const targetUrl = typeof input === "string" ? new URL(input) : input;
    if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
      throw new TypeError(`不支持的 URL 协议：${targetUrl.protocol}`);
    }
    if (targetUrl.username !== "" || targetUrl.password !== "" || targetUrl.hash !== "") {
      throw new TypeError("目标 URL 不允许包含 userinfo 或 fragment");
    }
    const signal = init.signal ?? new AbortController().signal;
    const { host: targetHost, port: targetPort } = connectHostOf(targetUrl);

    if (proxy.type === "http" && targetUrl.protocol === "http:") {
      return await issueNodeRequest({ proxy, targetUrl, init, signal, viaProxyPlain: true });
    }

    const raw = await connectProxy(proxy, signal);
    const onAbortRaw = () => raw.destroy(abortError(signal));
    signal.addEventListener("abort", onAbortRaw, { once: true });
    try {
      if (proxy.type === "socks5") {
        await socksHandshake(raw, proxy, targetHost, targetPort, signal);
      } else {
        await httpConnectHandshake(raw, proxy, targetHost, targetPort, signal);
      }
      let socket: net.Socket = raw;
      if (targetUrl.protocol === "https:") {
        socket = await wrapTls(raw, targetHost, tlsOptions, signal);
      }
      signal.removeEventListener("abort", onAbortRaw);
      const onAbortSocket = () => socket.destroy(abortError(signal));
      signal.addEventListener("abort", onAbortSocket, { once: true });
      try {
        return await issueNodeRequest({
          proxy,
          targetUrl,
          init,
          signal,
          createConnection: () => socket,
        });
      } finally {
        signal.removeEventListener("abort", onAbortSocket);
      }
    } catch (error) {
      signal.removeEventListener("abort", onAbortRaw);
      raw.destroy();
      if (error instanceof ProxyTransportError) throw error;
      if (signal.aborted) throw abortError(signal);
      const code = (error as NodeJS.ErrnoException).code;
      if (isProxyNetworkCode(code)) {
        throw new ProxyTransportError("proxy_unreachable", proxy, code);
      }
      throw error;
    }
  };
}
