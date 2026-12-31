import {
  AppError,
  ClientObservabilityHttpError,
  ClientObservabilityInvalidError,
  ClientObservabilityProxyError,
  ClientObservabilityUnauthorizedError,
  ClientObservabilityUnavailableError,
  MAX_PREVIEW_IMAGE_BYTES,
  PREVIEW_IMAGE_MEDIA_TYPES,
  PreviewImageTooLargeError,
  UnsupportedFileError,
  isValidProxyCredential,
  isValidProxyHost,
  previewImageMediaTypeOf,
  type ClientCredentialReader,
  type ClientImageFile,
  type ClientProxyConfig,
  type ClientProxyReader,
  type ClientRunFileContent,
  type ClientRunFileListing,
  type ClientRunFiles,
  type ClientSessionEventPage,
  type ClientSessionObservability,
  type ClientSessionView,
  type ClientStream,
  type ClientSubagentDetail,
  type ClientSubagentList,
  type ClientWorkspaceDirectoryListing,
  type ClientWorkspaceFileContent,
  type ClientWorkspaceFiles,
  type ObservabilityDirectory,
} from "../../core/kernel/index.ts";
import {
  createProxyFetch,
  ProxyTransportError,
  type ProxyFetch,
} from "../../core/platform/index.ts";
import {
  stripSseIds,
  toContent,
  toEntry,
  toEvent,
  toSession,
  toSubagentDetail,
  toSubagentList,
  toWorkspaceContent,
} from "./mappers.ts";

const DEFAULT_TIMEOUT_MS = 5_000;
/** 预留 client 2000 条 / 1 MiB 原始上限在 JSON 转义后的体积（最大约 6.29 MiB）。 */
const DEFAULT_MAX_JSON_BYTES = 8 * 1024 * 1024;

export type ObservabilityClientOptions = {
  directory: ObservabilityDirectory;
  credentials: ClientCredentialReader;
  /** 按 Harness 读取代理配置；缺省或返回 null 时直连。每次请求读取，不缓存。 */
  proxies?: ClientProxyReader;
  /** 测试/内部工厂注入（如测试 CA）；缺省使用平台 `createProxyFetch`。 */
  proxyFetchFactory?: (proxy: ClientProxyConfig) => ProxyFetch;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxJsonBytes?: number;
};

export type ObservabilityClient = ClientRunFiles
  & ClientSessionObservability
  & ClientWorkspaceFiles;

type Target = { base: string; token: string | null };

type OutboundInit = {
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
};

type OutboundFetch = {
  proxy: ClientProxyConfig | null;
  fetch: (url: URL, init: OutboundInit) => Promise<Response>;
};

/** client 观测面的 HTTP 适配器；只做传输/鉴权/URL 校验/DTO 映射，不含编排规则。 */
export function createObservabilityClient(options: ObservabilityClientOptions): ObservabilityClient {
  return {
    findSession: (input) => findSession(options, input),
    listFiles: (input) => listFiles(options, input),
    readFile: (input) => readFile(options, input),
    readFileRaw: (input) => readFileRaw(options, input),
    listDirectory: (input) => listDirectory(options, input),
    readWorkspaceFile: (input) => readWorkspaceFile(options, input),
    readWorkspaceFileRaw: (input) => readWorkspaceFileRaw(options, input),
    createDirectory: (input) => createDirectory(options, input),
    getSession: (input) => getSession(options, input),
    listEvents: (input) => listEvents(options, input),
    openEvents: (input) => openEvents(options, input),
    openRaw: (input) => openRaw(options, input),
    listSubagents: (input) => listSubagents(options, input),
    getSubagent: (input) => getSubagent(options, input),
  };
}

async function resolveTarget(options: ObservabilityClientOptions, clientId: string): Promise<Target> {
  const resolved = options.directory.resolve(clientId);
  if (resolved === null) {
    throw new ClientObservabilityUnavailableError(`client ${clientId} 未登记观测面地址`);
  }
  const base = validateBase(resolved.url);
  const token = await options.credentials.clientToken(clientId);
  return { base, token };
}

function jsonHeaders(body: string | undefined, token: string | null): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return headers;
}

function validateRuntimeProxy(proxy: ClientProxyConfig): void {
  if (proxy === null || typeof proxy !== "object") {
    throw new ClientObservabilityInvalidError("代理配置非法");
  }
  if (proxy.type !== "socks5" && proxy.type !== "http") {
    throw new ClientObservabilityInvalidError("代理配置非法");
  }
  if (!isValidProxyHost(proxy.host)) {
    throw new ClientObservabilityInvalidError("代理配置非法");
  }
  if (
    typeof proxy.port !== "number" ||
    !Number.isInteger(proxy.port) ||
    proxy.port < 1 ||
    proxy.port > 65535
  ) {
    throw new ClientObservabilityInvalidError("代理配置非法");
  }
  const { username, password } = proxy;
  if (
    username !== null &&
    (typeof username !== "string" || !isValidProxyCredential(username))
  ) {
    throw new ClientObservabilityInvalidError("代理配置非法");
  }
  if (
    password !== null &&
    (typeof password !== "string" || !isValidProxyCredential(password))
  ) {
    throw new ClientObservabilityInvalidError("代理配置非法");
  }
  if ((username === null) !== (password === null)) {
    throw new ClientObservabilityInvalidError("代理配置非法");
  }
}

/**
 * 网络选择（每次请求）：显式 `fetchImpl` 整层替换且不读代理；
 * 否则按 Harness 读取代理，配置后使用对应协议代理，未配置保持原生 `fetch` 直连。
 */
async function resolveOutbound(
  options: ObservabilityClientOptions,
  clientId: string,
): Promise<OutboundFetch> {
  if (options.fetchImpl !== undefined) {
    const impl = options.fetchImpl;
    return {
      proxy: null,
      fetch: (url, init) =>
        impl(url, {
          method: init.method,
          headers: init.headers,
          ...(init.body === undefined ? {} : { body: init.body }),
          redirect: "manual",
          ...(init.signal === undefined ? {} : { signal: init.signal }),
        }),
    };
  }
  if (options.proxies !== undefined) {
    const proxy = await options.proxies.clientProxy(clientId);
    if (proxy !== null) {
      validateRuntimeProxy(proxy);
      const proxyFetch = options.proxyFetchFactory
        ? options.proxyFetchFactory(proxy)
        : createProxyFetch(proxy);
      return {
        proxy,
        fetch: (url, init) =>
          proxyFetch(url, {
            method: init.method,
            headers: init.headers,
            ...(init.body === undefined ? {} : { body: init.body }),
            ...(init.signal === undefined ? {} : { signal: init.signal }),
          }),
      };
    }
  }
  return {
    proxy: null,
    fetch: (url, init) =>
      fetch(url, {
        method: init.method,
        headers: init.headers,
        ...(init.body === undefined ? {} : { body: init.body }),
        redirect: "manual",
        ...(init.signal === undefined ? {} : { signal: init.signal }),
      }),
  };
}

function proxyTransportError(
  error: ProxyTransportError,
  proxy: ClientProxyConfig,
): ClientObservabilityProxyError {
  return new ClientObservabilityProxyError(
    error.message,
    { type: proxy.type, host: proxy.host, port: proxy.port, stage: error.stage },
    error,
  );
}

function buildRequestUrl(
  base: string,
  path: string,
  query?: Record<string, string | number | undefined>,
): URL {
  const url = new URL(`${base}${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  return url;
}

async function requestJson<T>(
  options: ObservabilityClientOptions,
  clientId: string,
  path: string,
  query?: Record<string, string | number | undefined>,
  init?: { method?: "GET" | "POST"; body?: unknown },
): Promise<T> {
  const target = await resolveTarget(options, clientId);
  const url = buildRequestUrl(target.base, path, query);
  const network = await resolveOutbound(options, clientId);
  const method = init?.method ?? "GET";
  const body = init?.body === undefined ? undefined : JSON.stringify(init.body);
  const controller = new AbortController();
  const timer = setTimeout(() => {
    const reason = new Error("timeout");
    reason.name = "AbortError";
    controller.abort(reason);
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await network.fetch(url, {
      method,
      headers: jsonHeaders(body, target.token),
      ...(body === undefined ? {} : { body }),
      signal: controller.signal,
    });
    await assertOk(response);
    return await readJson<T>(response, options.maxJsonBytes ?? DEFAULT_MAX_JSON_BYTES);
  } catch (error) {
    if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
      throw new ClientObservabilityUnavailableError("client 观测面超时", error);
    }
    if (error instanceof ProxyTransportError && network.proxy !== null) {
      throw proxyTransportError(error, network.proxy);
    }
    if (error instanceof AppError) throw error;
    throw new ClientObservabilityUnavailableError("client 观测面不可达", error);
  } finally {
    clearTimeout(timer);
  }
}

async function assertOk(response: Response): Promise<void> {
  if (response.status === 401) throw new ClientObservabilityUnauthorizedError();
  if (response.status >= 500) throw new ClientObservabilityUnavailableError(`client 观测面返回 ${response.status}`);
  if (!response.ok) throw await httpError(response);
}

async function readJson<T>(response: Response, maxBytes: number): Promise<T> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ClientObservabilityInvalidError("client 观测面响应超过上限");
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new ClientObservabilityInvalidError("client 观测面响应超过上限");
  }
  try {
    return JSON.parse(text) as T;
  } catch (error) {
    throw new ClientObservabilityInvalidError("client 观测面响应不是合法 JSON", error);
  }
}

async function requestStream(
  options: ObservabilityClientOptions,
  clientId: string,
  path: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  const target = await resolveTarget(options, clientId);
  const network = await resolveOutbound(options, clientId);
  let response: Response;
  try {
    response = await network.fetch(new URL(`${target.base}${path}`), {
      method: "GET",
      headers: {
        accept: "text/event-stream, application/octet-stream",
        ...headers,
        ...(target.token === null ? {} : { authorization: `Bearer ${target.token}` }),
      },
    });
  } catch (error) {
    if (error instanceof ProxyTransportError && network.proxy !== null) {
      throw proxyTransportError(error, network.proxy);
    }
    if (error instanceof AppError) throw error;
    throw new ClientObservabilityUnavailableError("client 观测面不可达", error);
  }
  await assertOk(response);
  if (response.body === null) throw new ClientObservabilityInvalidError("client 观测面响应无 body");
  return response;
}

const SUBAGENT_ERROR_CODES = new Set([
  "subagent_not_found",
  "subagent_gone",
  "subagent_unreadable",
  "observation_gone",
]);

/** client 错误 details 只保留跨项目契约允许的安全键；子代理错误仅 reason/scope。 */
function safeClientErrorDetails(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of keys) {
    if (typeof source[key] === "string") out[key] = source[key];
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

async function httpError(response: Response): Promise<ClientObservabilityHttpError> {
  let code = `http_${response.status}`;
  let message = `client 观测面返回 ${response.status}`;
  let clientDetails: Record<string, unknown> | null | undefined;
  try {
    const parsed = (await response.json()) as {
      error?: { code?: unknown; message?: unknown; details?: unknown };
    };
    if (typeof parsed.error?.code === "string") code = parsed.error.code;
    if (typeof parsed.error?.message === "string") message = parsed.error.message;
    const safeDetails = safeClientErrorDetails(
      parsed.error?.details,
      SUBAGENT_ERROR_CODES.has(code) ? ["reason", "scope"] : ["reason", "scope", "field"],
    );
    clientDetails = SUBAGENT_ERROR_CODES.has(code) ? safeDetails ?? null : safeDetails;
  } catch {
    // 4xx 错误体不是 JSON 时保留默认码。
  }
  return new ClientObservabilityHttpError(response.status, code, message, clientDetails);
}

async function findSession(
  options: ObservabilityClientOptions,
  input: { clientId: string; runId: string; nodeId: string; taskId: string },
): Promise<string | null> {
  const data = await requestJson<Record<string, unknown>>(options, input.clientId, "/attempts", {
    runId: input.runId,
    nodeId: input.nodeId,
    taskId: input.taskId,
    limit: 50,
  });
  const items = Array.isArray(data.items) ? data.items : [];
  let found: { attemptNo: number; sessionId: string } | null = null;
  for (const value of items) {
    if (typeof value !== "object" || value === null) continue;
    const item = value as Record<string, unknown>;
    if (typeof item.sessionId !== "string" || item.sessionId === "") continue;
    const attemptNo = typeof item.attemptNo === "number" ? item.attemptNo : 0;
    if (found === null || attemptNo >= found.attemptNo) found = { attemptNo, sessionId: item.sessionId };
  }
  return found?.sessionId ?? null;
}

async function listFiles(
  options: ObservabilityClientOptions,
  input: { clientId: string; runId: string; root: "task-space" | "workspace"; path: string },
): Promise<ClientRunFileListing> {
  const data = await requestJson<Record<string, unknown>>(
    options,
    input.clientId,
    `/runs/${encodeURIComponent(input.runId)}/files`,
    { root: input.root, path: input.path },
  );
  const entries = Array.isArray(data.entries) ? data.entries.map(toEntry) : null;
  if (entries === null) throw new ClientObservabilityInvalidError("files.entries 非法");
  return { entries, truncated: data.truncated === true };
}

async function readFile(
  options: ObservabilityClientOptions,
  input: { clientId: string; runId: string; root: "task-space" | "workspace"; path: string },
): Promise<ClientRunFileContent> {
  const data = await requestJson<Record<string, unknown>>(
    options,
    input.clientId,
    `/runs/${encodeURIComponent(input.runId)}/files/content`,
    { root: input.root, path: input.path },
  );
  return toContent(data);
}

async function readFileRaw(
  options: ObservabilityClientOptions,
  input: { clientId: string; runId: string; root: "task-space" | "workspace"; path: string },
): Promise<ClientImageFile> {
  return await requestImage(
    options,
    input.clientId,
    `/runs/${encodeURIComponent(input.runId)}/files/raw`,
    { root: input.root, path: input.path },
  );
}

async function listDirectory(
  options: ObservabilityClientOptions,
  input: { clientId: string; path?: string },
): Promise<ClientWorkspaceDirectoryListing> {
  const data = await requestJson<Record<string, unknown>>(
    options,
    input.clientId,
    "/workspace/files",
    { path: input.path },
  );
  const entries = Array.isArray(data.entries) ? data.entries.map(toEntry) : null;
  if (entries === null) throw new ClientObservabilityInvalidError("workspace files.entries 非法");
  if (typeof data.home !== "string" || typeof data.path !== "string") {
    throw new ClientObservabilityInvalidError("workspace files.home/path 非法");
  }
  return {
    home: data.home,
    path: data.path,
    entries,
    truncated: data.truncated === true,
  };
}

async function readWorkspaceFile(
  options: ObservabilityClientOptions,
  input: { clientId: string; path: string },
): Promise<ClientWorkspaceFileContent> {
  const data = await requestJson<Record<string, unknown>>(
    options,
    input.clientId,
    "/workspace/files/content",
    { path: input.path },
  );
  return toWorkspaceContent(data);
}

async function readWorkspaceFileRaw(
  options: ObservabilityClientOptions,
  input: { clientId: string; path: string },
): Promise<ClientImageFile> {
  return await requestImage(options, input.clientId, "/workspace/files/raw", { path: input.path });
}

async function requestImage(
  options: ObservabilityClientOptions,
  clientId: string,
  path: string,
  query?: Record<string, string | number | undefined>,
): Promise<ClientImageFile> {
  let response: Response;
  try {
    response = await requestBinary(options, clientId, path, query);
  } catch (error) {
    if (error instanceof ClientObservabilityHttpError) {
      if (error.status === 415 && error.clientCode === "unsupported_file") {
        throw new UnsupportedFileError();
      }
      if (error.status === 413 && error.clientCode === "payload_too_large") {
        throw new PreviewImageTooLargeError();
      }
    }
    throw error;
  }
  const mediaType = previewImageMediaTypeOf(response.headers.get("content-type"));
  if (mediaType === null) throw new UnsupportedFileError();
  const declared = response.headers.get("content-length");
  const sizeBytes = declared === null || declared.trim() === "" ? Number.NaN : Number(declared);
  if (!Number.isInteger(sizeBytes) || sizeBytes < 0) {
    throw new ClientObservabilityInvalidError("图片响应缺少合法 content-length");
  }
  if (sizeBytes > MAX_PREVIEW_IMAGE_BYTES) throw new PreviewImageTooLargeError();
  if (response.body === null) throw new ClientObservabilityInvalidError("client 观测面响应无 body");
  return { stream: response.body, sizeBytes, mediaType };
}

async function requestBinary(
  options: ObservabilityClientOptions,
  clientId: string,
  path: string,
  query?: Record<string, string | number | undefined>,
): Promise<Response> {
  const target = await resolveTarget(options, clientId);
  const url = buildRequestUrl(target.base, path, query);
  const network = await resolveOutbound(options, clientId);
  const controller = new AbortController();
  const timer = setTimeout(() => {
    const reason = new Error("timeout");
    reason.name = "AbortError";
    controller.abort(reason);
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    const response = await network.fetch(url, {
      method: "GET",
      headers: {
        accept: PREVIEW_IMAGE_MEDIA_TYPES.join(", "),
        ...(target.token === null ? {} : { authorization: `Bearer ${target.token}` }),
      },
      signal: controller.signal,
    });
    await assertOk(response);
    return response;
  } catch (error) {
    if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
      throw new ClientObservabilityUnavailableError("client 观测面超时", error);
    }
    if (error instanceof ProxyTransportError && network.proxy !== null) {
      throw proxyTransportError(error, network.proxy);
    }
    if (error instanceof AppError) throw error;
    throw new ClientObservabilityUnavailableError("client 观测面不可达", error);
  } finally {
    clearTimeout(timer);
  }
}

async function createDirectory(
  options: ObservabilityClientOptions,
  input: { clientId: string; path: string },
): Promise<{ path: string }> {
  const data = await requestJson<Record<string, unknown>>(
    options,
    input.clientId,
    "/workspace/directories",
    undefined,
    { method: "POST", body: { path: input.path } },
  );
  if (typeof data.path !== "string") {
    throw new ClientObservabilityInvalidError("workspace directory.path 非法");
  }
  return { path: data.path };
}

async function getSession(
  options: ObservabilityClientOptions,
  input: { clientId: string; sessionId: string },
): Promise<ClientSessionView> {
  const data = await requestJson<Record<string, unknown>>(
    options,
    input.clientId,
    `/sessions/${encodeURIComponent(input.sessionId)}`,
  );
  return toSession(data);
}

async function listEvents(
  options: ObservabilityClientOptions,
  input: { clientId: string; sessionId: string; cursor?: string; limit?: number },
): Promise<ClientSessionEventPage> {
  const data = await requestJson<Record<string, unknown>>(
    options,
    input.clientId,
    `/sessions/${encodeURIComponent(input.sessionId)}/events`,
    { cursor: input.cursor, limit: input.limit },
  );
  const items = Array.isArray(data.items) ? data.items.map(toEvent) : null;
  if (items === null) throw new ClientObservabilityInvalidError("events.items 非法");
  return {
    items,
    ...(typeof data.nextCursor === "string" ? { nextCursor: data.nextCursor } : {}),
    ...(typeof data.truncatedBefore === "number" ? { truncatedBefore: data.truncatedBefore } : {}),
  };
}

async function openEvents(
  options: ObservabilityClientOptions,
  input: { clientId: string; sessionId: string; lastEventId?: string },
): Promise<ReadableStream<Uint8Array>> {
  const response = await requestStream(
    options,
    input.clientId,
    `/sessions/${encodeURIComponent(input.sessionId)}/events/stream`,
    input.lastEventId === undefined ? {} : { "last-event-id": input.lastEventId },
  );
  return stripSseIds(response.body as ReadableStream<Uint8Array>);
}

async function openRaw(
  options: ObservabilityClientOptions,
  input: { clientId: string; sessionId: string },
): Promise<ClientStream> {
  const response = await requestStream(options, input.clientId, `/sessions/${encodeURIComponent(input.sessionId)}/raw`);
  const sizeBytes = Number(response.headers.get("content-length") ?? "0");
  const sha256 = response.headers.get("x-checksum-sha256") ?? "";
  if (!Number.isFinite(sizeBytes) || sha256 === "") {
    throw new ClientObservabilityInvalidError("raw 响应缺少 content-length/x-checksum-sha256");
  }
  return {
    stream: response.body as ReadableStream<Uint8Array>,
    sizeBytes,
    sha256,
    ...(response.headers.get("etag") === null ? {} : { etag: response.headers.get("etag") as string }),
  };
}

async function listSubagents(
  options: ObservabilityClientOptions,
  input: {
    clientId: string;
    sessionId: string;
    createdAfter?: string;
    createdBefore?: string;
    cursor?: string;
    limit?: number;
  },
): Promise<ClientSubagentList> {
  const data = await requestJson<unknown>(
    options,
    input.clientId,
    `/sessions/${encodeURIComponent(input.sessionId)}/subagents`,
    {
      createdAfter: input.createdAfter,
      createdBefore: input.createdBefore,
      cursor: input.cursor,
      limit: input.limit,
    },
  );
  return toSubagentList(data);
}

async function getSubagent(
  options: ObservabilityClientOptions,
  input: {
    clientId: string;
    sessionId: string;
    subagentRef: string;
    createdAfter?: string;
    createdBefore?: string;
    cursor?: string;
    limit?: number;
  },
): Promise<ClientSubagentDetail> {
  const data = await requestJson<unknown>(
    options,
    input.clientId,
    `/sessions/${encodeURIComponent(input.sessionId)}/subagents/${encodeURIComponent(input.subagentRef)}`,
    {
      createdAfter: input.createdAfter,
      createdBefore: input.createdBefore,
      cursor: input.cursor,
      limit: input.limit,
    },
  );
  return toSubagentDetail(data);
}

function validateBase(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ClientObservabilityInvalidError("观测面地址不是合法 URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ClientObservabilityInvalidError("观测面地址必须是 http(s)");
  }
  if (url.username !== "" || url.password !== "" || url.hash !== "") {
    throw new ClientObservabilityInvalidError("观测面地址含 userinfo/fragment");
  }
  return url.toString().replace(/\/+$/, "");
}
