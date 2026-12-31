---
layer: design
module: execution-plane
component: CMP-observability-client
status: active
updated: 2026-12-31
---

# `CMP-observability-client` 组件规格

> 范围：orchestrator 侧对 client 入站 HTTP 面的适配器：观测面（`client-observability-v1`，含 `O-12`；子代理只读观测 `subagent-observability-v1`，含 `O-13`/`O-14`）与工作区文件面（`client-workspace-files-v1`，含 `W-04`）。
> 不包含：client 服务端实现、run 编排、工作区登记规则、产品 DTO、调度、UI。

## 1 主目标

把 client 的入站 HTTP 面封装成稳定的领域端口，让 `CMP-run-orchestrator` 能取运行文件与 session 数据、`CMP-client-workspace` 能浏览/读取/新建 client 目录，而不直接依赖 HTTP、URL、token 或 client 的错误格式。

**不负责**：

- run 状态机、节点推进、产品 DTO 与 HTTP 路由（`CMP-run-orchestrator`/`CMP-http-gateway`）；
- client 观测面实现与保留策略（client 仓库）；
- 数据库、文件存储、调度与鉴权策略；
- 缓存与重试（只读、调用方重试）。

## 2 拥有的数据

无。URL 目录由 `CMP-platform` 的内存 `ObservabilityDirectory` 持有；token 与按 Harness 的代理配置（含口令原始值）由 `CMP-harness` 按请求读取；本组件不持久化、不缓存代理配置。

## 3 公共契约

### 3.1 端口实现

```ts
type ClientRunFiles = {
  listFiles(input: { clientId; runId; root: "task-space" | "workspace"; path }): Promise<ClientRunFileListing>;
  readFile(input: { clientId; runId; root; path }): Promise<ClientRunFileContent>;
  readFileRaw(input: { clientId; runId; root; path }): Promise<ClientImageFile>;
};

type ClientSessionObservability = {
  findSession(input: { clientId; runId; nodeId; taskId }): Promise<string | null>;
  getSession(input: { clientId; sessionId }): Promise<ClientSessionView>;
  listEvents(input: { clientId; sessionId; cursor?; limit? }): Promise<ClientSessionEventPage>;
  openEvents(input: { clientId; sessionId; lastEventId? }): Promise<ReadableStream<Uint8Array>>;
  openRaw(input: { clientId; sessionId }): Promise<ClientStream>;
  listSubagents(input: {
    clientId: string; sessionId: string; createdAfter?: string; createdBefore?: string;
    cursor?: string; limit?: number;
  }): Promise<ClientSubagentList>;
  getSubagent(input: {
    clientId: string; sessionId: string; subagentRef: string;
    createdAfter?: string; createdBefore?: string; cursor?: string; limit?: number;
  }): Promise<ClientSubagentDetail>;
};

type ClientWorkspaceFiles = {
  listDirectory(input: { clientId; path? }): Promise<ClientWorkspaceDirectoryListing>;
  readWorkspaceFile(input: { clientId; path }): Promise<ClientWorkspaceFileContent>;
  readWorkspaceFileRaw(input: { clientId; path }): Promise<ClientImageFile>;
  createDirectory(input: { clientId; path }): Promise<{ path: string }>;
};
```

输入输出类型定义在 [`kernel`](../../architecture.md) 的端口层；适配器只做传输与形状映射。

### 3.2 行为

- URL：`ObservabilityDirectory.resolve(clientId)`；URL 必须是 `http(s)`、无 userinfo/fragment；末尾 `/` 归一。
- 鉴权：`ClientCredentialReader.clientToken(clientId)`；有值才带 `Authorization: Bearer`。
- 一元请求：5s 超时；JSON 响应上限 8 MiB（覆盖 client 2000 条 / 1 MiB 原始上限在 JSON 转义后的体积；`options.maxJsonBytes` 可覆盖）；不跟随重定向；4xx/5xx 按错误类映射。
- 工作区文件面以 client 最终契约 [`client-workspace-files-v1`](../../../../../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md) 为准：`W-01` 省略 `path` 从 home 起、`path` 回显请求路径；`W-02` 只读 1 MiB 窗口；`W-03` 不幂等，超时重试可能得到 `path_exists`；client 的 4xx 原样保留状态与 `code`（含 `413 payload_too_large`、`403 workspace_files_disabled`、`405 method_not_allowed`）。
- O-11 SSE：透传 `Last-Event-ID`；解析 SSE 帧并剥离 `sessionId`/`attemptId` 后重发；不缓存。
- raw：读取 `content-length`/`x-checksum-sha256`/`etag`，返回流。
- 工作区文件面：`GET /workspace/files?path=`（省略 path 返回 home 列表）、`GET /workspace/files/content?path=`、`POST /workspace/directories`（JSON `{path}`）；响应按端口类型校验 `home`/`path`/`entries` 与内容字段；`readWorkspaceFile` 用于避免与 run `readFile` 冲突。
- 图片原始字节：`readFileRaw` 调 `GET /runs/{runId}/files/raw?root=&path=`，`readWorkspaceFileRaw` 调 `GET /workspace/files/raw?path=`；以流返回，不把 body 转文本/JSON。请求沿用 base/Bearer/禁重定向与 5 秒“响应头到达”超时，响应头到达后清除超时、body 不整体缓冲。
- 图片响应校验：`content-type` 必须在 `PREVIEW_IMAGE_MEDIA_TYPES` 白名单内，否则 `UnsupportedFileError`；`content-length` 必须存在且为合法整数，缺失/非法为 `ClientObservabilityInvalidError`，大于 8 MiB 为 `PreviewImageTooLargeError`；client 的 `413 payload_too_large` 映射为 `PreviewImageTooLargeError`，`415 unsupported_file` 映射为 `UnsupportedFileError`；其它 4xx 保留为 `ClientObservabilityHttpError`。
- 子代理观测（`subagent-observability-v1`，`O-13`/`O-14`）：`listSubagents` 调 `GET /sessions/{sessionId}/subagents`（query `createdAfter`/`createdBefore`/`cursor`/`limit`），`getSubagent` 调 `GET /sessions/{sessionId}/subagents/{subagentRef}`（同 query）；路径组件 `encodeURIComponent`，省略未提供 query；沿用 5s 超时/8 MiB/鉴权/base URL 校验/停止重定向。响应由 `mappers.ts` 的 `toSubagentSummary`/`toSubagentEvent`/`toSubagentList`/`toSubagentDetail` 严格形状校验并显式白名单映射，未知字段丢弃、缺/错字段抛 `ClientObservabilityInvalidError`；`data` 仅 `turn`/`step`，`tool` 仅 `name`/`status`/`input`/`output`，`usage` 仅四个 token 字段，`error` 仅白名单字段；`tool.input` 等结构递归剥离 `sessionId`/`attemptId`/`childId`/`rootSessionId` 键。`O-13`/`O-14` 的 4xx 保留状态/错误码，`details` 仅白名单透传 `reason`/`scope`/`field`（`subagent_not_found`/`subagent_gone`/`subagent_unreadable`/`observation_gone` 无安全 details 时为空对象，不透传 client 原始 details）；401/5xx/超时/不可达/非法 JSON 仍按既有错误类映射。
- 错误：`ClientObservabilityUnavailableError`（网络/超时/5xx）、`ClientObservabilityUnauthorizedError`（401）、`ClientObservabilityInvalidError`（URL/JSON/缺头/子代理响应形状非法）、`ClientObservabilityHttpError`（其它 4xx，保留 client 状态码/错误码；工作区文件面的 404/403/409/415 与子代理错误由此映射）；图片错误按上一条归一为 `UnsupportedFileError` / `PreviewImageTooLargeError`。`ClientObservabilityHttpError` 可携带白名单筛选后的 `clientDetails`（`reason`/`scope`/`field`），实现 4xx 透传时响应 `error.details` 只含这些安全字段。
- **按 Harness 代理（`REQ-0114`，2026-12-31）**：`ObservabilityClientOptions` 新增可选 `proxies?: ClientProxyReader`（`clientProxy(clientId)` 按请求读取该 Harness 当前原始代理配置，`CMP-harness` 的 `HarnessRead` 实现）与 `proxyFetchFactory?: (proxy: ClientProxyConfig) => ProxyFetch`（测试/内部 CA 注入 seam，缺省用平台 `createProxyFetch(proxy)`）；既有 `fetchImpl?: typeof fetch` 保留。详见 §3.3。

### 3.3 按 Harness 代理与失败映射（`REQ-0114`，2026-12-31）

约定见根 [`REQ-0114`](../../../../../docs/requirements/REQ-0114-client-harness-proxy-support.md) 与 [`WS-TC-0128`](../../../../../docs/test_matrix/WS-TC-0128-client-harness-proxy-support.md)；传输实现与错误模板见 [`CMP-platform`](../platform/spec.md) 的 `proxy-fetch` 模块。每次请求按当前 Harness 配置解析，**无缓存、不跨 Harness 混用**：

1. **解析链（每次 `requestJson`/`requestBinary`/`requestStream` 入口执行一次）**：
   - `resolveTarget` 仍解析 `directory.resolve(clientId)`、`validateBase` 与 `credentials.clientToken(clientId)`。
   - `options.fetchImpl !== undefined` → 使用 `fetchImpl`（整层网络替换、不调用 `proxies`、不建代理连接；既有测试注入边界保持）。
   - 否则 `options.proxies` 存在 → `await options.proxies.clientProxy(clientId)`：
     - 返回 `null`（未绑定/未配置/直连）→ 原生 `fetch` 直连（既有行为）。
     - 非 `null` → 运行期校验 `type ∈ socks5|http`、`host` 合法、`port` 整数 1–65535、`username`/`password` 同时非空或同时为 `null` 且合法；非法抛 `ClientObservabilityInvalidError("代理配置非法")`，**不回退直连** → 选择 `options.proxyFetchFactory ? options.proxyFetchFactory(proxy) : createProxyFetch(proxy)` 发起本次请求。
   - 否则（`options.proxies` 缺省）→ 原生 `fetch` 直连。
2. **覆盖请求面**：适配器全部方法都经上述入口/解析链——观测 JSON、图片二进制/raw 流、session 事件/SSE/raw、子代理列表与详情（`O-13`/`O-14`）、工作区列目录/读文本/图片 raw/建目录；`run`/`client-workspace`/`client-observability`/`subagent-observability` 等调用方无需改动，只依赖适配器端口。
3. **失败映射**（`requestJson`/`requestBinary`/`requestStream` 共用）：
   - 超时/`AbortError` → 既有 `ClientObservabilityUnavailableError("client 观测面超时", cause)`（`requestJson` 5s 到读取完成、`requestBinary` 5s 到响应头、`requestStream` 无超时）。
   - `ProxyTransportError`（四类 `stage`：`proxy_unreachable`/`proxy_auth_failed`/`proxy_connect_failed`/`proxy_protocol_error`）且本次请求使用了代理 → `ClientObservabilityProxyError(message, {type,host,port,stage}, cause)`：`message` 为脱敏模板（只含 `type host:port` + detail，不含用户名/口令/`Proxy-Authorization`）；`instanceof ClientObservabilityUnavailableError === true`、`code="client_observability_unavailable"`、`retryable=true`、HTTP 504；`details = {proxy:{type,host,port,stage}}` 经 `errorResponse` 输出到 `error.details`，`logAppError` 只记 code/status/message（不含 details/凭据）。**代理失败绝不重试直连**。
   - 其它 `AppError`（含 `ClientObservabilityHttpError` 4xx、`Unauthorized`、`Invalid`）原样抛；目标 TLS 证书/主机名错误与直连/隧道网络错误非 `ProxyTransportError` → 既有 `ClientObservabilityUnavailableError("client 观测面不可达", cause)`；响应头返回后的流中断由流错误传播，不在适配器层二次映射。
4. **改配/清空/隔离**：不缓存代理，改配/清空/换协议后下一次请求立即生效；多 Harness 并发各自闭包持有本次 `proxy`/fetcher，不共享可变配置、不串用；未配置 Harness 直连且不经过其他 Harness 的代理；代理认证/错误详情不泄露口令。
5. **限制**：HTTP/1.1 only、不跟随重定向、每请求新连接/无连接池、明文 HTTP 目标 + HTTP 代理转发时代理可见目标 `Authorization` 且 403/502 协议边界、目标 TLS 错误不归类为代理错误；客户端 token 与代理口令仅内存/请求内使用，不写日志或产品响应。

## 4 依赖与边界

- 允许依赖：`kernel`（端口/类型/错误，含 `ClientProxyReader`/`ClientProxyConfig`/`ClientProxyErrorStage` 与 `ClientObservabilityProxyError`）、`platform`（内存地址目录与 `proxy-fetch` 的 `createProxyFetch`/`ProxyTransportError`）、`harness`（client token 与按 Harness 代理读取）、Bun `fetch`；不新增外部依赖，依赖 Bun 1.4.4 Node 兼容层。
- 禁止依赖：`run`、`http-gateway`、`catalog`、数据库、`FileStore`、UI。
- 组合根注入：`createObservabilityClient({ directory, credentials, proxies?, proxyFetchFactory?, fetchImpl? })`；`main.ts` 装配为 `createObservabilityClient({ directory: observabilityDirectory, credentials: harnessRead, proxies: harnessRead })`。
- 数据所有权：无；client 是观测数据权威。

## 5 验证

- 适配器单测（stub HTTP）：文件/会话/SSE/raw、401/404/500/超时/缺地址/非法 URL、SSE ID 剥离；工作区文件面的 GET/POST、路径参数、Bearer、4xx 与非法响应；JSON 转义后可超过 2 MiB 的响应在默认 8 MiB 上限内通过；图片 raw 的成功字节流、content-type/length 校验、413/415 映射与超限（`TC-IMG-001`）；子代理 O-13/O-14 的 URL/query/组件编码、DTO 白名单映射与 `tool.input` 内部键剥离、缺/错字段 invalid、4xx 状态/码与安全 details 透传、5xx/超时/401 映射（`TC-RUN-064`，`tests/components/observability-client/adapter.test.ts`）。
- 按 Harness 代理专项：`TC-PRX-003`（`adapter-proxy.test.ts`：SOCKS5/HTTP 经回环桩访问 JSON/图片二进制/raw/SSE/子代理/工作区建目录，未配置直连、`fetchImpl` 优先、HTTPS CA 注入成功/默认 CA 拒绝自签→不可达而非代理错误）、`TC-PRX-004`（`adapter-proxy.test.ts`：认证失败/拒绝/不可达/超时/非法配置、`ClientObservabilityProxyError` 实例/details stage/504/脱敏/不静默回退）、`TC-PRX-005`（`adapter-proxy.test.ts`：改配/换协议/清空即时生效与多 Harness 并发隔离）、`TC-PRX-007`（平台 `proxy-fetch.test.ts`）、`TC-PRX-008`（`harness-proxy-integration.test.ts`：Harness service/store → `clientProxy` → 适配器全链路）、`tests/components/http-gateway/run-observability.test.ts`/`client-workspace.test.ts`（`ClientObservabilityProxyError` → 504 + `details.proxy.stage` 映射断言）。
- 真实 client observer HTTP 对接：工序 `2026-11-17-client-observability-integration` 的探针；不纳入 CI。
- 单独运行：`bun test tests/components/observability-client`。

## 6 预算与运行

- 预算：目标 ≤15k token，上限 120k；当前源码约 20 KB（适配器 + DTO 映射）。
- 状态：`active`（观测面 2026-11-17 接入；工作区文件面 2026-12-19 接入；子代理 O-13/O-14 代理 2026-12-27 接入；按 Harness SOCKS5/HTTP 代理 2026-12-31 接入）。
- 待定：静态 URL 配置/allowlist、流式空闲超时、跨机 TLS（见集成工序）。
