---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-31
flow: FLOW-IMG-001
scenario: SCN-0313
domain: 工作流编排
valueStream: 文件预览
title: 运行与工作区图片原始字节预览
entries:
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-run-orchestrator
    path: src/components/run/service.ts
    symbol: createRunService
  - component: CMP-client-workspace
    path: src/components/client-workspace/service.ts
    symbol: createClientWorkspaceService
  - component: CMP-observability-client
    path: src/components/observability-client/adapter.ts
    symbol: createObservabilityClient
docs:
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.1 运行编排端点
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.2 客户端工作区端点
  - path: docs/design/components/run-orchestrator/spec.md
    heading: 3.3 client 观测读（文件 + session）
  - path: docs/design/components/client-workspace/spec.md
    heading: 3.2 方法契约
  - path: docs/design/components/observability-client/spec.md
    heading: 3 公共契约
  - path: docs/design/components/kernel/spec.md
    heading: 3.11 图片预览常量与类型
tests:
  - role: R1
    id: TC-IMG-001
  - role: R2
    id: TC-IMG-002
  - role: R3
    id: TC-CWS-005
  - role: N1
    id: TC-IMG-004
externalRefs:
  - path: src/components/http-gateway/openapi.yaml
    anchor: getRunFileRaw
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: getClientWorkspaceFileRaw
    kind: openapi-operation
---

# 运行与工作区图片原始字节预览

## 1 场景与价值

研发人员在运行文件视图或 client 工作区文件视图中选中一张 PNG / JPEG / GIF / WebP / BMP / AVIF 图片：前端按同源地址加载并展示，不走 JSON/base64，也不把 8 MiB 图片读入 JS 内存。文本/代码文件继续走 `API-49` / `API-67` 的现有内容接口。

结果：运行 task-space/workspace 与 client 可访问路径上的图片可以直接预览；不支持的类型、超限、路径越界与旧 client 能力缺失分别返回明确错误，不伪装成文件不存在。

前置：client 已通过 Harness 绑定 `clientId` 并 poll；声明 `file-preview-images` 能力（实现 `O-12`/`W-04`）；工作区文件面读取还要求在 client 侧开启 `[observability.http].workspace_files_enabled`，关闭时由 `W-04` 返回 `403`。

## 2 入口

- HTTP：`API-69`（`GET /api/v1/runs/{id}/files/raw`）与 `API-70`（`GET /api/v1/clients/{clientId}/files/raw`）。
- 领域：`CMP-run-orchestrator` 的 `readFileRaw`；`CMP-client-workspace` 的 `readFileRaw`。
- 传输：`CMP-observability-client` 的 `readFileRaw`（`O-12`）与 `readWorkspaceFileRaw`（`W-04`）。
- 能力：poll 头 `X-Executor-Capabilities: file-preview-images`；`workspace-files` 仍按既有开关声明，`API-70` 不额外要求它。
- 上游契约：`agent-flow-ui` 的 `REQ-0044` 与提案；client 施工提案见 [`2026-12-23-image-preview`](../../../../../works/2026-12-23-image-preview/client-proposal.md)。

## 3 运行序

流程定义：`FLOW-IMG-001`。

1. 调用方拿到文件列表/内容元数据（`API-48`/`API-49`/`API-66`/`API-67`），按扩展名与 `contentType` 判断目标在白名单内后请求 raw URL；服务端不依赖文件名判断类型。
2. `API-69`：网关校验 `id`、`root`、非空 `path`；`CMP-run-orchestrator` 加载 run、校验相对路径与 run 根，然后在调用 client 前检查 `file-preview-images`。
3. `API-70`：网关校验 clientId 与绝对 `path`；`CMP-client-workspace` 校验 client 已绑定 Harness，再检查 `file-preview-images`。
4. `CMP-observability-client` 请求 client `O-12`/`W-04`：只读取响应头与流，不转字符串；`content-type` 必须在白名单，`content-length` 必须存在且不超过 8 MiB。client 的 413/415 分别归一为 `PreviewImageTooLargeError` / `UnsupportedFileError`。
5. 网关以 `200` 返回原始字节：`Content-Type`、`Content-Length`、`Content-Disposition: inline; filename*=UTF-8''<安全编码文件名>`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`；不返回 `ETag`/`Range`/`X-Checksum-Sha256`，不落库、不写日志。

失败路径：

- 路径形状非法/越界 → `400 validation_error` / `path_escape`；run 不存在 → `404 run_not_found`；文件不存在 → `404 file_not_found`；client 无权限 → `403 file_permission_denied`；run 已清理 → `410 run_gone`。
- client 未 poll → `409 client_unsupported`（`reason=client_not_seen`）；未声明 `file-preview-images` → `capability_missing`（`details.capability=file-preview-images`）。
- 超过 8 MiB → `413 payload_too_large`（`details.limit=preview_image_bytes`、`maxBytes=8388608`）；类型/魔数不符 → `415 unsupported_file`（`details.reason=unsupported_image_format`）。
- `W-04` 所在工作区文件面关闭 → `403 workspace_files_disabled`；client 不可达/超时 → `504`；client 鉴权/非法响应/其它 4xx → `502`。
- 按 Harness 代理（`REQ-0114`，2026-12-31）：该 Harness 配置代理时 `API-69`/`API-70` 经对应 SOCKS5/HTTP 代理访问图片 raw（流式、HTTPS 证书/主机名校验不变）；未配置直连；代理失败映射 504 `client_observability_unavailable` + `details.proxy.stage`，不静默回退直连。
- 图片失败不阻塞文件列表与其他文件预览；旧 client 缺少能力时保留「二进制文件，暂不支持预览」并提示升级，不自动重试。

## 4 不可变引用

- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.1、§4.1.2 的 `API-69`/`API-70` 与 §3.3 错误表。
- [`CMP-run-orchestrator`](../../../../components/run-orchestrator/spec.md) §3.3 client 观测读。
- [`CMP-client-workspace`](../../../../components/client-workspace/spec.md) §3.2 方法契约。
- [`CMP-observability-client`](../../../../components/observability-client/spec.md) §3 公共契约与 §3.3 按 Harness 代理（`REQ-0114`）。
- [`CMP-kernel`](../../../../components/kernel/spec.md) §3.11 图片预览常量与类型。
- client 侧 `O-12`/`W-04` 与 `file-preview-images` 的施工提案 [`client-proposal.md`](../../../../../works/2026-12-23-image-preview/client-proposal.md)；最终 client 契约以 client 仓库回填为准。
- 既有 `API-48`/`API-49`/`API-66`/`API-67` 的 JSON 字段、文本与二进制元数据语义不变；代码/文本读取继续走既有接口。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-IMG-001` | 适配器经 `O-12`/`W-04` 读取图片流与长度；`content-type` 白名单、`content-length` 缺失/非法/超 8 MiB、client 413/415 的映射 |
| R2 | `TC-IMG-002` | `CMP-run-orchestrator.readFileRaw` 返回 runId/root/path/name/size/mediaType/stream，字节与样例一致 |
| R3 | `TC-CWS-005` | `API-70` 返回原始字节与响应头；`file-preview-images` 能力缺失/未连接返回 409；client 413/415 透传 |
| N1 | `TC-IMG-004` | `readFileRaw` 空 path/越界 path 拒绝；能力缺失与 client 未 poll 分别返回 `client_unsupported` |

补充：`TC-IMG-003` 覆盖 `API-69` 路由的字节与响应头；`TC-PREVIEW-001` 覆盖网关有界缓冲后大图仍保留 `Content-Length`；`TC-IMG-002` 覆盖 `API-48` 中 AVIF 的二进制元数据；`TC-PRX-003`/`TC-PRX-004`/`TC-PRX-008` 覆盖按 Harness SOCKS5/HTTP 代理访问图片 raw/二进制流与代理失败 `ClientObservabilityProxyError`（504 + `details.proxy.stage`、脱敏、不静默回退）。

测试落点：`tests/components/observability-client/adapter.test.ts`、`tests/components/run/client-observability.test.ts`、`tests/components/http-gateway/run-observability.test.ts`、`tests/components/http-gateway/client-workspace.test.ts`；OpenAPI 在 `tests/components/http-gateway/openapi.test.ts`。

## 6 覆盖边界

- 不覆盖 client 侧 `O-12`/`W-04` 实现、`file-preview-images` 声明与真实图片 HTTP 联调；由 `agent-flow-client` 按提案实现，完成后补真实 client 联调。
- 不覆盖 UI 的 BFF 转发、同源 `<img>` 渲染与错误文案；在后端完成后另行交接。
- 不覆盖 SVG、Range/ETag、全屏阅读、图片写入/删除/上传；不改变代码/文本接口。
- 不覆盖鉴权/多租户与敏感文件策略；沿用当前仅本机、无鉴权基线。
