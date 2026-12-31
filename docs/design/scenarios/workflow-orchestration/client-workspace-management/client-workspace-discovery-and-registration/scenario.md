---
layer: design
module: workflow-orchestration
status: verified
updated: 2026-12-31
flow: FLOW-CWS-001
scenario: SCN-0310
domain: 工作流编排
valueStream: 客户端工作区管理
title: 客户端工作区发现与登记
entries:
  - component: CMP-client-workspace
    path: src/components/client-workspace/service.ts
    symbol: createClientWorkspaceService
  - component: CMP-observability-client
    path: src/components/observability-client/adapter.ts
    symbol: createObservabilityClient
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
docs:
  - path: docs/design/components/client-workspace/spec.md
    heading: 3 公共契约
  - path: docs/design/components/client-workspace/spec.md
    heading: 3.2 方法契约
  - path: docs/design/components/client-workspace/spec.md
    heading: 3.3 错误模式
  - path: docs/design/components/client-workspace/spec.md
    heading: 4 依赖与边界
  - path: docs/design/components/http-gateway/spec.md
    heading: 4.1.2 客户端工作区端点
  - path: docs/design/components/http-gateway/spec.md
    heading: 5.10 客户端工作区 DTO
  - path: docs/design/components/kernel/spec.md
    heading: 3.10 client 工作区文件端口
  - path: docs/design/components/observability-client/spec.md
    heading: 3 公共契约
tests:
  - role: R1
    id: TC-CWS-001
  - role: R2
    id: TC-CWS-002
  - role: R3
    id: TC-CWS-003
  - role: N1
    id: TC-CWS-004
externalRefs:
  - path: src/components/http-gateway/openapi.yaml
    anchor: listClientWorkspaces
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: registerClientWorkspace
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: unregisterClientWorkspace
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: listClientWorkspaceFiles
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: getClientWorkspaceFileContent
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: createClientWorkspaceDirectory
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: getClientWorkspaceFileRaw
    kind: openapi-operation
---

# 客户端工作区发现与登记

## 1 场景与价值

研发人员在 client（执行节点）已绑定 Harness 的前提下，从该 client 运行用户的 home 目录开始浏览其可访问目录、读取文本文件、新建一级空目录，并把已有或新建的目录登记为「工作区」（名称 + 绝对路径）；登记后可按 client 列出或解除登记，供后续发起运行时选择 `workspacePath`。

结果：client 上的可用目录成为可浏览、可创建、可登记、可解除的编排侧资源；工作区目录内容不落库，解除登记不删除目录。在此之前，发起运行只能手填路径，服务端也不知道 client 上有哪些目录。

前置：client 已通过 Harness 绑定 `clientId`；目录操作还要求 client 已 poll 并在 `X-Executor-Capabilities` 中声明 `workspace-files`。client 文件接口由 client 仓库实现，本场景在编排侧边界用替身端口验证。

## 2 入口

- HTTP：`API-63`–`API-70`，统一以 `/api/v1/clients/{clientId}` 为父级。
- 领域：`CMP-client-workspace` 的 `list`/`register`/`unregister`/`listDirectory`/`readFile`/`readFileRaw`/`createDirectory`。
- 传输：`CMP-observability-client` 实现 `ClientWorkspaceFiles`（`/workspace/files`、`/workspace/files/content`、`/workspace/files/raw`、`/workspace/directories`）。
- 能力声明：poll 头 `X-Executor-Capabilities: workspace-files,file-preview-images`；工作区登记与 client 能力解耦。`file-preview-images` 用于图片原始字节读取；`workspace-files` 仍用于目录/文本/建目录。

## 3 运行序

流程定义：`FLOW-CWS-001`。

1. 绑定 client：Harness 的 `clientId` 与 token 已登记（`API-41` 或开发期自注册）；client poll 时声明 `workspace-files`。
2. 浏览目录：`GET /clients/{clientId}/files` 省略 `path` 时从 home 起；服务端先校验 Harness 绑定，再读 scheduler presence 与能力，通过后调用 client `/workspace/files`；返回 `{home, path, entries, truncated}`，条目最多 2000。
3. 读取文本：`GET /clients/{clientId}/files/content?path=<绝对路径>` 经 client `/workspace/files/content` 返回文本或二进制元数据；最多 1 MiB，不落盘、不缓存。
4. 读取图片：`GET /clients/{clientId}/files/raw?path=<绝对路径>` 经 client `W-04` 返回原始图片字节；服务端先校验 Harness 与 `file-preview-images` 能力，单张上限 8 MiB，响应带图片 `Content-Type`、`Content-Length`、`Content-Disposition: inline`、`no-store` 与 `nosniff`；不落库、不写日志。
5. 新建目录：`POST /clients/{clientId}/directories` 传 `{path}`，经 client `/workspace/directories` 创建一级空目录；不递归、不覆盖，父目录必须存在。
6. 登记工作区：`POST /clients/{clientId}/workspaces` 传 `{name, path}`；服务端只校验名称/路径形状与唯一性，不调用 client、不检查目录存在；返回 201 `Workspace`。
7. 列出与解除：`GET /clients/{clientId}/workspaces` 返回按登记时间排序的元数据；`DELETE /clients/{clientId}/workspaces/{workspaceId}` 只删除记录，不删除 client 目录。
8. 启动时选择（由 UI 独立项目完成）：UI 从列表取 `path`，作为现有 `POST /workflows/{id}/runs` 的 `workspacePath` 提交；启动契约不变。

失败路径：

- clientId 未绑定 Harness、工作区不存在或不属于该 client → `404 not_found`。
- 名称/路径非法 → `400 validation_error`；同 client 名称或路径重复 → `409 workspace_conflict`（`details.field` 指出字段）。
- client 未 poll → `409 client_unsupported`（`reason=client_not_seen`）；未声明能力 → `capability_missing`；登记、列表、解除登记不受此限制。
- 图片读取：未声明 `file-preview-images` → `409 client_unsupported`（`details.capability=file-preview-images`）；超过 8 MiB → `413 payload_too_large`（`details.limit=preview_image_bytes`、`maxBytes=8388608`）；类型不符 → `415 unsupported_file`（`details.reason=unsupported_image_format`）；工作区文件面关闭 → `403 workspace_files_disabled`。
- client 返回 4xx 时保留原状态与错误码（`file_not_found`/`file_permission_denied`/`path_exists`/`unsupported_file` 等）；client 不可达/超时 → `504`；client 鉴权/非法响应/其它 4xx → `502`。
- 按 Harness 代理（`REQ-0114`，2026-12-31）：该 Harness 配置代理时，`API-66`–`API-70` 对 client 工作区文件面的出站请求经对应 SOCKS5/HTTP 代理；未配置直连；代理失败映射 504 `client_observability_unavailable` + `details.proxy={type,host,port,stage}`（脱敏、不静默回退直连）；改配/清空/换协议立即生效且多 Harness 隔离。
- 解除登记后既有 run/实例不受影响：它们只持有路径字符串。

## 4 不可变引用

- [`CMP-client-workspace`](../../../../components/client-workspace/spec.md) §3 公共契约、§3.2 方法契约、§3.3 错误模式、§4 依赖与边界。
- [`CMP-http-gateway`](../../../../components/http-gateway/spec.md) §4.1.2 客户端工作区端点、§5.10 客户端工作区 DTO。
- [`CMP-kernel`](../../../../components/kernel/spec.md) §3.10 client 工作区文件端口。
- [`CMP-observability-client`](../../../../components/observability-client/spec.md) §3 公共契约（工作区文件面）与 §3.3 按 Harness 代理（`REQ-0114`）。
- OpenAPI `listClientWorkspaces`、`registerClientWorkspace`、`unregisterClientWorkspace`、`listClientWorkspaceFiles`、`getClientWorkspaceFileContent`、`createClientWorkspaceDirectory`、`getClientWorkspaceFileRaw`。
- 既有运行启动契约 [`API-42`](../../../../components/http-gateway/spec.md) 保持 `workspacePath` 输入；本场景不改。

## 5 测试方案

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-CWS-001` | `GET /files` 省略 path 从 home 起、指定绝对路径时传递该路径；`GET /files/content` 返回文本与 `binary/truncated` 等字段；client 端口收到正确 `clientId`/`path` |
| R2 | `TC-CWS-002` | `POST /directories` 经 client 建一级目录；`POST /workspaces` 登记成功且 `createdBy` 正确；`GET /workspaces` 列出；`DELETE` 解除后列表为空且不触发 client 调用 |
| R3 | `TC-CWS-003` | client 未 poll/无能力时目录操作返回 `409 client_unsupported`；登记与列表不受影响（client 离线可登记）；能力出现后目录操作恢复 |
| N1 | `TC-CWS-004` | 未知 client 404、非法名称/路径 400、重复名称/路径 409（字段正确）、未知工作区 404、client 403/404/409 透传、client 不可达 504 |
| 补充 | `TC-CWS-005` | `API-70` 返回图片原始字节与响应头；`file-preview-images` 能力缺失/未连接分别返回 409；client 413/415 映射；只声明 `file-preview-images` 时也可读取 |
| 补充（按 Harness 代理） | `TC-PRX-003` / `TC-PRX-004` / `TC-PRX-005` / `TC-PRX-008` | 经 SOCKS5/HTTP 代理访问工作区列目录/读文本/图片 raw/建目录，未配置直连、`fetchImpl` 优先；代理失败 `ClientObservabilityProxyError`（504 + `details.proxy.stage`、脱敏、不静默回退）；改配/换协议/清空即时生效与多 Harness 隔离；`tests/components/observability-client/adapter-proxy.test.ts`、`harness-proxy-integration.test.ts` 与 `tests/components/http-gateway/client-workspace.test.ts` |

测试落点：`tests/components/http-gateway/client-workspace.test.ts`（场景 3 正 1 反）；适配器在 `tests/components/observability-client/adapter.test.ts`；表结构与迁移在 `tests/db/schema.test.ts`、`tests/components/platform/db.test.ts`；依赖规则在 `tests/architecture.test.ts`；OpenAPI 在 `tests/components/http-gateway/openapi.test.ts` 与 `openapi-fields.test.ts`。

## 6 覆盖边界

- 不覆盖 client 侧 `/workspace/*`（含 `W-04`）实现、配置开关与真实 HTTP 联调；由 client 仓库按交付交接件实现与验收，`W-04` 的真实图片联调在 client 完成后补。
- 不覆盖 UI 的工作区入口、目录树、登记弹窗与发起运行选择器；由 UI 仓库接入。
- 不覆盖完整文件管理（写/改名/删除/上传/下载）、递归索引、搜索、git 或容器布局校验。
- 不覆盖 Key 管理、看板、鉴权、多租户隔离、Harness 解绑后的脏数据清理。
- 不覆盖发起运行接口的变化：`workspacePath` 仍是启动输入，`workspaceId` 未进入启动契约。
