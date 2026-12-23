---
layer: design
module: client-workspace
status: active
component: CMP-client-workspace
updated: 2026-12-23
---

# `CMP-client-workspace` 组件规格

> 范围：编排侧登记「client 工作区」（名称 + 绝对路径），以及该 client 可访问目录的浏览、文本读取、图片原始字节读取与一级空目录创建用例。
> 不包含：client 文件接口实现（client 仓库）、UI 入口与启动选择器、运行编排、实例绑定、任务派发、鉴权。

## 1 主目标

给研发人员一个可浏览、可新建、可登记、可解除的客户端工作区来源，供发起运行时选择 `workspacePath`。它是工作区元数据的唯一写入口，也是 client 工作区文件端口的业务调用方。

**不负责**：

- 访问 client 文件系统；目录/文本/建目录只经 `ClientWorkspaceFiles` 端口由 `CMP-observability-client` 代理到 client HTTP 面；
- 运行启动、实例登记、任务派发、run 文件浏览与归档（`CMP-run-orchestrator`/`CMP-instance`/`CMP-scheduler`）；
- 工作区目录内容、git 仓库或容器布局校验；运行前仍由 client 的 `CMP-workspace` 校验；
- UI 的选择器、目录树渲染与工作区管理页面；
- 鉴权、多租户隔离、删除 client 目录。

## 2 拥有的数据与不变量

新增表 `workspace`（迁移 `0003_workspace.sql`，只向前）：

| 列 | 类型 | 规则 |
|---|---|---|
| `id` | uuid | 主键，UUIDv7 |
| `client_id` | text | 非空；不建外键（client 无独立表，与 `instance.client_id` 同口径） |
| `name` | text | 非空 |
| `path` | text | 非空 |
| `created_at` | timestamptz | 非空，默认 `now()` |
| `created_by` | text | 可空 |

- 唯一约束 `(client_id, name)`、`(client_id, path)`；`client_id` 索引。
- 一个工作区只属于一个 client；登记只存元数据，不检查目录存在性，不存目录内容。
- 同一 client 下名称与路径各唯一；路径必须是绝对、规范化的 POSIX 路径。
- 解除登记只删记录，不删除 client 目录；不改变 run/实例（它们只持有路径字符串）。
- 不自动回收 Harness 解绑/删除留下的记录；未绑定 Harness 时 API 以 404 处理该 clientId。

## 3 公共契约

### 3.1 类型

```ts
type Workspace = {
  id: string;
  clientId: string;
  name: string;
  path: string;
  createdAt: string;
  createdBy: string | null;
};

type RegisterWorkspace = {
  clientId: string;
  name: string;
  path: string;
  actor?: string;
};

type UnregisterWorkspace = {
  clientId: string;
  workspaceId: string;
};

type ClientWorkspaceService = {
  list(clientId: string): Promise<Workspace[]>;
  register(input: RegisterWorkspace): Promise<Workspace>;
  unregister(input: UnregisterWorkspace): Promise<void>;
  listDirectory(input: { clientId: string; path?: string }): Promise<ClientWorkspaceDirectoryListing>;
  readFile(input: { clientId: string; path: string }): Promise<ClientWorkspaceFileContent>;
  readFileRaw(input: { clientId: string; path: string }): Promise<WorkspaceFileRaw>;
  createDirectory(input: { clientId: string; path: string }): Promise<{ path: string }>;
};
```

输入输出类型定义在 [`kernel`](../kernel/spec.md) 的端口层；`ClientWorkspaceFiles` 端口的读取方法名是 `readWorkspaceFile` / `readWorkspaceFileRaw`，避免与 `ClientRunFiles.readFile` / `readFileRaw` 冲突。本组件负责业务规则，适配器只做传输与形状映射。`WorkspaceFileRaw` 为 `{path, name, sizeBytes, mediaType, stream}`。

### 3.2 方法契约

| 方法 | 目的 | 输入 | 输出 | 错误 | 并发/事务 |
|---|---|---|---|---|---|
| `list` | 列该 client 的工作区 | `clientId` | `Workspace[]`（按 `created_at`、`id` 升序） | `ValidationError`、`NotFoundError`（未绑定 Harness）、`DatabaseUnavailableError` | 只读 |
| `register` | 登记工作区 | `{clientId, name, path, actor?}` | `Workspace` | `ValidationError`、`NotFoundError`、`WorkspaceConflictError`（`details.field` 为 `name`/`path`）、`DatabaseUnavailableError` | 先查重再插入；唯一约束兜底并发 |
| `unregister` | 解除登记 | `{clientId, workspaceId}` | `void` | `ValidationError`、`NotFoundError` | 只删记录；不删目录 |
| `listDirectory` | 列 client 目录 | `{clientId, path?}` | `ClientWorkspaceDirectoryListing` | `ValidationError`、`NotFoundError`、`ClientUnsupportedError`、client HTTP 错误、`DatabaseUnavailableError` | 只读；不缓存 |
| `readFile` | 读 client 文本文件 | `{clientId, path}` | `ClientWorkspaceFileContent` | 同上 | 只读；不落盘内容 |
| `readFileRaw` | 读 client 图片原始字节 | `{clientId, path}` | `WorkspaceFileRaw` | `ValidationError`、`NotFoundError`、`ClientUnsupportedError`、`UnsupportedFileError`、`PreviewImageTooLargeError`、client HTTP 错误 | 只读；不落盘、不转文本 |
| `createDirectory` | 建一级空目录 | `{clientId, path}` | `{path}` | 同上 + `path_exists`（client 409） | 只建一级、不覆盖 |

规则：

- `name` 去掉首尾空白后 1–80 字，禁止控制字符；`path` 1–1024、绝对、规范化（拒绝 `.`/`..`/空段/尾斜杠，根 `/` 除外）、禁止 NUL/控制字符。
- `register` 与 client 能力解耦：只校验名称/路径形状与唯一性，不调用 client、不检查目录存在；client 离线也可登记/列出/解除。
- `listDirectory`/`readFile`/`createDirectory` 先校验 client 已绑定 Harness，再读 scheduler presence：未 poll → `ClientUnsupportedError("workspace-files","client_not_seen")`；未声明能力 → `capability_missing`；通过后调用 client 文件端口。
- `readFileRaw` 同样先校验 client 已绑定 Harness，再以 `file-preview-images` 检查 presence：未 poll → `ClientUnsupportedError("file-preview-images","client_not_seen")`；未声明 → `capability_missing`；通过后调用 `readWorkspaceFileRaw`，返回 `{path, name, sizeBytes, mediaType, stream}`。`W-04` 所在工作区文件面关闭时由 client 返回 `403 workspace_files_disabled`。
- 工作区目录操作不校验 git/容器布局；运行前由 client 的 `CMP-workspace` 校验并由发起运行失败返回。
- 工作区文件面的目录/文本/建目录语义以 client 最终契约 [`client-workspace-files-v1`](../../../../../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md) 为准：home 起点、`path` 回显请求路径、条目用 lstat、目录优先排序、1 MiB 文本窗口、建目录不幂等；本组件只做编排侧路径校验与错误透传。
- 所有 client HTTP 4xx 保留原状态与 `error.code`（如 `file_not_found`、`file_permission_denied`、`path_exists`、`unsupported_file`、`413 payload_too_large`、`403 workspace_files_disabled`、`405 method_not_allowed`）；超时/不可达沿用 `client_observability_*`。适配器 JSON 响应上限为 8 MiB，容纳 2000 条 / 1 MiB 原始上限在 JSON 转义后的体积。

### 3.3 错误模式

| 错误 | 触发 | 可重试 | 调用方应对 |
|---|---|---|---|
| `ValidationError` | 名称/路径形状非法、字段缺失 | 否 | 400，展示字段错误 |
| `NotFoundError` | clientId 未绑定 Harness、工作区不存在或不属于该 client | 否 | 404 |
| `WorkspaceConflictError` | 同 client 名称或路径重复 | 否 | 409，按 `details.field` 提示 |
| `ClientUnsupportedError` | client 未 poll 或未声明 `workspace-files` / `file-preview-images` | 否（等 client 上线/升级） | 409 |
| `UnsupportedFileError` | 图片类型不在白名单或字节魔数不符 | 否 | 415，`details.reason=unsupported_image_format` |
| `PreviewImageTooLargeError` | 图片超过 8 MiB | 否 | 413，`details.limit=preview_image_bytes`、`maxBytes` |
| `ClientObservabilityHttpError` | client 返回 4xx | 视情况 | 保留 client 状态与错误码 |
| `ClientObservabilityUnavailableError` | client 不可达/超时/5xx | 是 | 504 |
| `DatabaseUnavailableError` | 数据库不可用 | 是 | 503 |

## 4 依赖与边界

- 允许依赖：`platform`（`Db`/事务、`Clock`、`IdGenerator`、唯一约束判断）、`kernel`（错误、`ClientWorkspaceFiles` 端口、目录/内容类型）、`harness`（按 clientId 读注册）、`scheduler`（presence 与能力声明读）、`observability-client`（仅作为端口实现注入，不在源码中导入）。
- 禁止依赖：`run`、`instance`、`http-gateway`、`catalog`；Bun 文件 API；直接 `fetch`；直接写 `workspace` 以外的表。
- 组合根注入：`createClientWorkspaceService({ db, clock, ids, actor, harnessRead, presence, clientFiles })`；`main.ts` 装配。`presence` 与 `harnessRead` 只读窄接口。
- 数据所有权：`workspace` 表归本组件唯一写入口；client 是目录内容的权威。
- 没有热路径：管理/交互路径，同步 client HTTP 调用（5s 超时由适配器约束）；不参与派发、不阻塞调度器。
- 删除测试：删掉本组件，工作区登记与选择来源消失，复杂度不会转移到其他组件。

## 5 验证

- 组件契约测试：`tests/components/http-gateway/client-workspace.test.ts` 覆盖 3 正 1 反场景（`SCN-0310`）——列目录/读文本、建目录/登记/解除、client 离线登记与能力门禁、未知 client/非法输入/重复/client 错误映射；`TC-CWS-005` 覆盖 `API-70` 图片原始字节、`file-preview-images` 能力与 413/415 映射。
- 适配器测试：`tests/components/observability-client/adapter.test.ts` 覆盖 `/workspace/*` 的 GET/POST、路径参数、Bearer、4xx/非法响应。
- 数据库测试：`tests/db/schema.test.ts` 覆盖 `workspace` 表、唯一约束与迁移版本。
- 依赖规则：`tests/architecture.test.ts` 覆盖本组件的允许依赖、无环、无直接文件 API；本组件加入领域组件白名单并仅额外允许 `harness`/`scheduler` 读依赖。
- 真实 client 联调：client 已按 `client-workspace-files-v1` 实现 `workspace-files` 与 `/workspace/*`（2026-12-19）；已完成真实 client HTTP 面与运行中 dev client serve 的端到端验证；更早用替身端口验证编排侧。
- 单独验证命令：`bun test tests/components/http-gateway/client-workspace.test.ts tests/components/observability-client/adapter.test.ts tests/architecture.test.ts tests/db/schema.test.ts`。

## 6 预算与运行

- 状态：`active`（2026-12-19 实现）。
- 预算上限：源码 + 规格 + 测试 ≤120k token；当前规模远低于上限（源码约 12 KB、规格约 9 KB、场景/适配器测试合计约 26 KB）。
- 运行形态：同一 Bun 进程、PostgreSQL；无新增进程、无新增依赖。
- 迁移：`0003_workspace.sql`；只向前，应用回退保留表。

## 7 待定

- 是否把 `workspaceId` 引入 `POST /workflows/{id}/runs`：本期保持 `workspacePath`，另立兼容变更。
- 工作区改名/标签/默认工作区：本期没有更新端点与表列。
- Harness 解绑/删除后孤儿记录的清理：本期不自动回收。
- 文件面是否扩展到文件写入、删除、重命名、下载：本期明确不做。
- `client_observability_*` 错误族与适配器名对工作区文件面略偏：作为命名债务，涉及既有 API-48–API-53 契约，另立设计。
