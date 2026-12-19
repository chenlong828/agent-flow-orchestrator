---
layer: works
module: global
status: active
updated: 2026-12-19
procedure: 2026-12-17-client-workspace-management
level: P1
---

# 提案：客户端工作区管理（浏览、新建、登记与启动选择）

> 状态：**P1 已冻结并实现**（2026-12-19）。本文件保留设计决策、候选方案与否决理由；实现与验证结果见 [`result.md`](result.md)。
> 需求：[`REQ-0009`](../../requirements/REQ-0009-client-workspace-management.md)。工序：[`brief.md`](brief.md)。
> 结论先说：**编排侧新增 `CMP-client-workspace` 组件与 `workspace` 表，API 按 `/clients/{clientId}` 组织；复用并扩展 `CMP-observability-client` 作为 client HTTP 适配器；client 新增显式开启的「工作区文件面」（列目录、读文本、建一级空目录）；发起运行仍用现有 `workspacePath`，UI 从工作区列表选择。**
> 术语：本文的「客户端工作区」是编排侧登记的用户目录；它和 client 仓库 `CMP-workspace`（运行容器路径约束）不是同一个东西。运行仍把登记路径当作 `workspacePath` 容器根，原有容器布局校验不变。

## 0. 决策速览

| 问题 | 建议 | 理由摘要 |
|---|---|---|
| 落点 | 编排侧新增 `CMP-client-workspace` | 工作区登记有独立生命周期与数据；不塞进实例/运行/资产组件 |
| 工作区数据 | 新表 `workspace`，按 client 归属，名称与路径各唯一 | 用户选了「按 client 登记工作区」；需要可列、可选、可解除 |
| API 坐标 | `/clients/{clientId}/...` | 工作区属于 client；`workspacePath` 是 client 本机路径；harnessId 可换绑 |
| client 文件面 | 新能力 `workspace-files`；同一 client HTTP 服务的 `/workspace/*` 路径 | 复用现有 URL、Bearer 与超时；观测面保持只读 |
| 启动契约 | 不改 `POST /workflows/{id}/runs`；工作区列表供 UI 选路径 | 不改现有 `workspacePath` 语义，避免 run 新增对工作区注册的依赖 |
| 访问边界 | 任意可读路径；home 默认起点；只读 + 一级 `mkdir` | 用户 2026-12-17 选择；不加白名单，风险见 §8 |
| 安全默认 | client 侧显式开启；能力声明后才可用 | 「任意路径」比 run 级文件面暴露面大，默认关闭是一道闸门 |
| 登记校验 | 只校验路径形状与唯一性；可访问性由浏览与运行验证 | 与实例契约一致，避免把 client 在线当作登记前提 |
| 场景归属 | 现有「工作流编排」下新增价值流「客户端工作区管理」 | 不新增领域；工作区服务于运行准备，不归执行面调度或运行本身 |

### 0.1 2026-12-17 用户澄清

| 问题 | 用户选择 |
|---|---|
| 本次改动范围 | 编排侧先做；client 与 UI 出交接 |
| 工作区形态 | 按 client 登记工作区（名称 + 绝对路径），启动时从列表选择 |
| 文件访问边界 | client 运行用户可读的任意路径；home 只是起点；只读 + 仅创建空目录 |

## 1. 现状与约束

### 1.1 编排侧

- 工作区目前只是 run 启动参数里的 `workspacePath` 绝对路径字符串；启动时按 `(clientId, workspacePath)` 查找并复用实例，不存在才登记；不检查目录是否存在、可写或是否在 git 仓库外。见 [`CMP-run`](../../design/components/run/spec.md) §3、[`CMP-instance`](../../design/components/instance/spec.md) §1。
- 同一实例（同一工作区）同一时刻只允许一个活跃 run；工作区失败不改变实例状态。工作区登记不是启动前置条件。
- 没有 `/clients` REST 资源；client 身份是 Harness 的 `client_id`（可空、唯一；`EXECUTOR_AUTH=off` 时由 `X-Client-Id` 自注册）以及实例/run 上的 `clientId`。见 [`CMP-harness`](../../design/components/harness/spec.md) §3.3、[`http-gateway`](../../design/components/http-gateway/spec.md) §5.5。
- 当前 15 个组件、21 张表、68 个产品业务端点。`CMP-observability-client` 是 client 观测面的 HTTP 适配器，负责 URL/token/超时/错误映射，无业务规则，无自有数据。见 [`architecture.md`](../../design/architecture.md) §3。

### 1.2 client 侧

- 入站 HTTP 面是观测面：`X-Observability-Url` 在 poll 时上报，地址存在编排侧内存目录；Bearer token 来自 Harness 的 `client_token`。见 [`CMP-observability-client`](../../design/components/observability-client/spec.md)、[`executor-http-v3`](../../design/contracts/executor-http-v3.md)。
- 已有文件接口 `O-09`/`O-10` 是 **run 级只读**：`root=task-space|workspace`、相对路径、限制在 run 的两个根内；不存在任意路径浏览，也不存在建目录。见 [`client-observability-v1`](../../../../agent-flow-client/docs/design/contracts/client-observability-v1.md) §11。
- client 的 poll 已可携带能力头 `X-Executor-Capabilities`；当前唯一 token 是 `run-inputs`。这是新增能力的既有扩展点。见 [`executor-http-v3`](../../design/contracts/executor-http-v3.md) §3 与 [`http-gateway`](../../design/components/http-gateway/spec.md) §5.5。

### 1.3 边界与不变式

- 编排侧不直接访问 client 文件系统；目录/文本由 client HTTP 面提供，服务端只透传、不落盘内容。
- 不使用轮询反向请求承载文件面：那是 NAT/离线备选，会增加反向通道；本轮沿用已有的 client 入站 HTTP 与地址发现。
- 不改变 run 文件浏览、实例绑定、调度和现有启动接口；本轮是加法。
- 只读浏览与一级建目录是用户确认的边界；不做任何文件写入、改名、删除、上传或下载。

## 2. 业务能力、规则与变化轴

| 能力 | 触发 | 结果 | 规则/不变量 | 数据 |
|---|---|---|---|---|
| 列 client 目录 | 用户在浏览器选路径 | 该路径的条目（文件/目录/符号链接/其他）与截断标记 | 默认 home；任意可读路径；2000 条上限 | 无 |
| 读 client 文本 | 用户点开文件 | 文本前 1 MiB 或二进制元数据 | 只读；不落盘内容 | 无 |
| 新建 client 目录 | 用户建工作区目录 | 一个一级空目录 | 不递归、不覆盖、不建文件 | 无 |
| 登记工作区 | 用户保存工作区 | 该 client 名下一条工作区记录 | 名称、路径各唯一；路径为绝对 POSIX 路径 | `workspace` |
| 列出/解除登记 | 用户查看或移除工作区 | 记录列表或删除记录 | 只删元数据，不删目录 | `workspace` |

最可能变化的轴：

1. client 文件面协议（路径口径、限额、是否扩展到更多操作）。
2. 工作区身份与归属（client 还是 Harness；名称/路径唯一性；是否以后加标签、默认工作区）。
3. 启动时选择方式（`workspacePath` 还是 `workspaceId`；是否要求已登记）。

最不能破的不变量：

1. 编排侧不直接碰 client 文件系统，不保存文件内容。
2. 一个工作区只属于一个 client；解除登记不删除目录。
3. 浏览范围受客户端进程用户权限约束，服务端不做目录边界推断。
4. 既有运行/调度/实例/文件浏览契约不回归。

## 3. 组件候选与切分

### 候选 A（推荐）：新增 `CMP-client-workspace` + 扩展 `CMP-observability-client`

- 新组件拥有工作区记录与工作区管理用例；`CMP-observability-client` 仅作为 client HTTP 适配器实现新端口。
- 满足「一句话职责」与「数据单家」：工作区数据有唯一写入口；文件传输仍是技术边界，不含业务规则。
- 删除测试：删掉工作区组件，工作区登记与选择能力消失，而不是复杂度转移。

### 候选 B：把工作区登记塞进 `CMP-instance`

- 实例已经持有 `(clientId, workspacePath)` 绑定，表面上离工作区最近。
- 否决理由：实例的职责是派发绑定（`active`/`retired`、可派发判定），而工作区登记有自己的生命周期与管理面；实例目前明确「不发起对 client 的网络请求、不碰文件系统」，加入浏览/建目录会让调度热路径上的组件依赖 client HTTP 与能力读；实例被 scheduler 读取，依赖面会变宽。

### 候选 C：并入 `CMP-run`

- run 已经代理 run 级文件浏览，似乎顺路。
- 否决理由：工作区管理在 run 之前、且不依赖任何 run；把登记表与 client 任意路径浏览放进 run 会扩大 run 的数据所有权与运行编排职责，并使「没有 run 就不能管理工作区」。

### 候选 D：并入 `CMP-harness`

- client 注册由 Harness 承载，工作区属于 client。
- 否决理由：Harness 是资产/节点注册组件；加入工作区登记、client 文件协议调用和目录浏览会混合两类生命周期；Harness 还可能被换绑，工作区不应随 Harness 归属迁移。

**推荐 A。** 若确认 A，新增组件按 P1 加入组件地图、依赖矩阵与架构测试。

## 4. 推荐架构与依赖

### 4.1 组件职责

**`CMP-client-workspace`（新增，组件状态 `planned`）**

- 业务价值：为研发人员提供 client 工作区的发现、登记与选择来源；没有它，发起运行只能手输路径。
- 负责：工作区记录的生命周期（登记、列出、解除登记）；校验名称/路径形状与唯一性；对 client 是否已登记、是否支持工作区文件能力做前置判断；把目录浏览、读文本、建目录的用例编排到 client 文件端口。
- 不负责：client HTTP 传输、URL/token 解析、超时（适配器）；运行启动与调度；实例绑定；UI 选择器；文件内容落盘；git/容器布局校验。
- 拥有的数据：`workspace` 表（唯一写入口）。
- 变化轴：工作区身份与归属规则。
- 公开契约：`ClientWorkspaceService`（§5.1）；只读端口供未来启动路径引用（本期不接 run）。
- 依赖：`CMP-platform`（数据库、时钟、ID）、`CMP-kernel`（错误、client 工作区文件端口）、`CMP-harness`（按 clientId 读注册）、`CMP-scheduler`（读 presence 与能力声明）。不依赖 `run`、`instance`、`http-gateway`。
- 冷热：管理/交互路径，不是派发热路径；同步 HTTP 调用，5 秒超时由适配器控制。

**`CMP-observability-client`（扩展现有）**

- 职责按原样扩展为 client 入站 HTTP 面适配器：在原有观测面方法之外实现 client 工作区文件端口（列目录/读文本/建目录）。
- 仍只做传输、鉴权、URL 校验、错误映射；不含工作区登记或选择规则。
- 新增方法复用现有目标解析（地址目录 + harness token），错误沿用现有 client HTTP 错误族；`client_observability_*` 命名对「建目录」略偏，作为命名债务记入 Hold，不在本期改已有端点契约。

**`CMP-http-gateway`（扩展）**

- 新增 `/clients/{clientId}/...` 路由与 DTO，调用 `CMP-client-workspace`；不承载业务规则。
- 新增 OpenAPI 端点与字段白名单。

**`CMP-kernel`（扩展）**

- 新增 client 工作区文件端口类型与 `workspace_conflict` 错误；其余错误复用。
- 端口只描述「client 目录/文本/建目录」能力，不出现 HTTP、SQL 或 client 实现类型。

### 4.2 依赖矩阵（新增部分）

| 调用方 | 被调方 | 契约 | 方式 | 冷热 | 失败处理 |
|---|---|---|---|---|---|
| `http-gateway` | `client-workspace` | `ClientWorkspaceService` | 同步 | 冷/交互 | 映射领域错误与 client HTTP 错误 |
| `client-workspace` | `harness` | `getByClientId` | 同步读 | 冷 | 未绑定 → `404 not_found` |
| `client-workspace` | `scheduler` | `presence` 读 | 同步读 | 冷 | client 未连接/无能力 → `409 client_unsupported` |
| `client-workspace` | `kernel` | `ClientWorkspaceFiles` 端口 | 同步调用（实现由组合根注入） | 冷 | 传输错误原样上抛 |
| `client-workspace` | `platform` | `Db`、`Clock`、`IdGenerator` | 同步 | 冷 | 数据库错误 → `503` |
| `observability-client` | client HTTP 面（外部） | `client-workspace-v1` | 同步 HTTP | 冷 | 超时/不可达 → `client_observability_unavailable`；4xx 保留状态与码 |

**禁止边**：`run`/`instance`/`scheduler` → `client-workspace`（本期不反向依赖）；`client-workspace` 直接使用 Bun 文件 API；`http-gateway` 直接访问 `workspace` 表；`client-workspace` 直接调用 `fetch` 或 `observability-client` 具体类型。`scheduler` 保持热路径依赖不变。

### 4.3 组合根

`main.ts` 创建 `clientWorkspaceService`，注入 `harnessRead`（或 `harnessService` 读方法）、`scheduler` 的 presence 读、`clientWorkspaceFiles` 端口（由 `createObservabilityClient` 实现）与 platform 依赖；把服务注入 `createHttpApp`。路由层不选择实现。

## 5. 领域契约草案

### 5.1 工作区服务

```ts
type Workspace = {
  id: string;
  clientId: string;
  name: string;
  path: string;        // 绝对 POSIX 路径；规范化、不带尾斜杠（根除外）
  createdAt: string;
  createdBy: string | null;
};

type WorkspaceFileEntry = {
  name: string;
  type: "file" | "dir" | "symlink" | "other";
  sizeBytes: number | null;
  modifiedAt: string;
};

type WorkspaceDirectoryListing = {
  home: string;        // client 进程运行用户的 home
  path: string;        // 被列目录的绝对路径
  entries: WorkspaceFileEntry[];
  truncated: boolean;
};

type WorkspaceFileContent = {
  path: string;
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  content: string | null;
  encoding: "utf-8" | null;
  binary: boolean;
  truncated: boolean;
};

type ClientWorkspaceFiles = {
  listDirectory(input: { clientId: string; path?: string }): Promise<WorkspaceDirectoryListing>;
  readWorkspaceFile(input: { clientId: string; path: string }): Promise<WorkspaceFileContent>;
  createDirectory(input: { clientId: string; path: string }): Promise<{ path: string }>;
};

type ClientWorkspaceService = {
  /** 读：该 client 已登记的工作区；client 未绑定 Harness 时 404。 */
  list(clientId: string): Promise<Workspace[]>;
  /** 写：登记。仅校验形状与唯一性；不调用 client、不检查目录存在。 */
  register(input: { clientId: string; name: string; path: string; actor?: string }): Promise<Workspace>;
  /** 写：解除登记；只删记录，不删目录。 */
  unregister(input: { clientId: string; workspaceId: string }): Promise<void>;
  /** client 文件面：要求 client 已登记、已 poll 且声明 workspace-files 能力。 */
  listDirectory(input: { clientId: string; path?: string }): Promise<WorkspaceDirectoryListing>;
  readFile(input: { clientId: string; path: string }): Promise<WorkspaceFileContent>;
  createDirectory(input: { clientId: string; path: string }): Promise<{ path: string }>;
};
```

规则：

- `name`：去掉首尾空白后 1–80 字；禁止控制字符；同一 client 内唯一。
- `path`：绝对 POSIX 路径；长度 ≤1024；禁止 NUL/控制字符；必须是规范化形式（拒绝 `.`、`..` 段、空段、尾斜杠；根 `/` 除外）；同一 client 内唯一。服务端不解析符号链接、不检查目录存在。
- `clientId`：沿用 Harness 的 clientId 形状与注册校验；未绑定 Harness 的 clientId → `NotFoundError`。
- `unregister`：不存在或不属于该 client → `NotFoundError`；删除后不影响 run/实例（它们只持有路径）。
- `listDirectory`/`readFile`/`createDirectory`：先校验 client 已登记；再读 presence：未 poll → `ClientUnsupportedError("workspace-files", "client_not_seen")`；未声明能力 → `ClientUnsupportedError("workspace-files", "capability_missing")`。通过客户端 HTTP 面读取；不缓存、不落盘。端口方法 `readWorkspaceFile` 是为避免与既有 `ClientRunFiles.readFile` 冲突的落地命名，服务仍暴露 `readFile`。
- `register` 与工作区文件能力解耦：client 离线时仍可登记/解除登记/列记录；可访问性由浏览与发起运行验证（2026-12-17 已确认，见 §11 D-04）。

错误类型：`ValidationError`、`NotFoundError`、`WorkspaceConflictError`（新增，`code=workspace_conflict`，`details.field` 为 `name` 或 `path`）、`ClientUnsupportedError`、`ClientObservabilityUnavailableError`、`ClientObservabilityUnauthorizedError`、`ClientObservabilityInvalidError`、`ClientObservabilityHttpError`、`DatabaseUnavailableError`。

### 5.2 数据所有权与迁移

新增迁移 `0003_workspace.sql`（只向前）：

| 列 | 类型 | 规则 |
|---|---|---|
| `id` | uuid | 主键，UUIDv7 |
| `client_id` | text | 非空；不建外键（client 无独立表；与 `instance.client_id` 同口径） |
| `name` | text | 非空 |
| `path` | text | 非空 |
| `created_at` | timestamptz | 非空，默认 `now()` |
| `created_by` | text | 可空 |

约束/索引：唯一 `(client_id, name)`、唯一 `(client_id, path)`；`client_id` 索引。迁移不回填。无 `updated_at`/`revision`：本期没有更新操作；如以后加改名，再加列与新迁移。

归属与孤儿：工作区记录按 `clientId` 归属；Harness 解绑、删除或换绑不迁移、不自动删除记录。未绑定 Harness 时 API 以 404 处理该 clientId；孤儿记录清理不在本期（不新增引用保护，与实例现状一致）。

## 6. REST API 草案（编排侧）

| API | 方法 | 路径 | 行为 |
|---|---|---|---|
| `API-63` | GET | `/api/v1/clients/{clientId}/workspaces` | 列该 client 的工作区（`{items: Workspace[]}`） |
| `API-64` | POST | `/api/v1/clients/{clientId}/workspaces` | 登记工作区；体 `{name, path}`；201 返回 `Workspace` |
| `API-65` | DELETE | `/api/v1/clients/{clientId}/workspaces/{workspaceId}` | 解除登记；204；不删目录 |
| `API-66` | GET | `/api/v1/clients/{clientId}/files?path=<绝对路径>` | 列目录；`path` 可省，省略时返回 home 列表；返回 `WorkspaceDirectoryListing` |
| `API-67` | GET | `/api/v1/clients/{clientId}/files/content?path=<绝对路径>` | 读文本；`path` 必填；返回 `WorkspaceFileContent` |
| `API-68` | POST | `/api/v1/clients/{clientId}/directories` | 建一级空目录；体 `{path}`；201 返回 `{path}` |

- 现有路径风格是 `/api/v1/<资源>/{id}/...`；`clients` 是新增的资源命名空间，但客户端不在新表里，身份仍来自 Harness 的 client 绑定。
- 没有分页：单 client 的工作区数量预期很小；目录列表沿用 client 2000 条上限与 `truncated`。文件内容沿用 1 MiB 截断。
- 路径参数/查询参数解码后按 §5.1 规则校验；不合法 → `400 validation_error`。
- 创建目录是 client 侧操作；成功返回 201，目录已存在返回 client 的 `409 path_exists`（供 UI 提示），不自动覆盖。
- 没有鉴权，沿用本项目现状（仅本机监听）；生产前另立。

错误映射（新端点）：

| 场景 | HTTP | code |
|---|---|---|
| 参数/路径/名称非法 | 400 | `validation_error` |
| clientId 未绑定 Harness | 404 | `not_found` |
| 工作区不存在或不属于该 client | 404 | `not_found` |
| 同 client 名称或路径重复 | 409 | `workspace_conflict`（`details.field`） |
| client 未 poll / 未声明 `workspace-files` | 409 | `client_unsupported` |
| client 返回 404 `file_not_found` / `parent_not_found` | 404 | 保留 client 码 |
| client 返回 403 `file_permission_denied` | 403 | 保留 client 码 |
| client 返回 409 `path_exists` | 409 | `path_exists` |
| client 返回 415 `unsupported_file` | 415 | `unsupported_file` |
| client 超时/不可达/5xx | 504/502 | 沿用现有 client 适配错误 |
| 数据库不可用 | 503 | `service_unavailable` |

`API-63`–`API-68` 加入 `openapi.yaml`、字段白名单与 `http-gateway` 契约测试；`API-63`–`API-65` 的 DTO 为新的 `Workspace*` 类型，不把数据库列名暴露给调用方。

## 7. client 工作区文件面交接草案

> 权威归属：这是编排侧的交接草案；client 是服务提供方，最终契约文本由 client 仓库维护（沿用 `client-observability-v1` 由 client 维护的现状）。本仓库的规格写清消费口径，最终以 client 契约为准；若 client 变更路径/字段，双方同步。

- 复用 client 观测面 HTTP 服务与地址发现（同一个 `X-Observability-Url` 目标），新增路径前缀 `/workspace`；不新增轮询执行面端点，不升 `X-Executor-Protocol` 版本。
- 仅当 client 显式开启工作区文件能力时，poll 的能力头 `X-Executor-Capabilities` 追加 `workspace-files`；未开启时不声明，接口不承诺可用。默认关闭（见 §8）。
- 鉴权沿用观测面：非空 token 要求 Bearer；token 为空时由配置层限制为 loopback 监听。超时由编排侧按现有适配器 5 秒；响应 JSON 上限由 client 最终契约收敛为 8 MiB（见 [`2026-12-19-workspace-files-convergence`](../2026-12-19-workspace-files-convergence/design.md)）。
- 路径口径：绝对 POSIX 路径；`/workspace/files` 省略 `path` 时从运行用户 home 起；不设 root 白名单，不限制符号链接（按操作系统语义）；不把路径限制在 run 的 workspace/task-space。

| 方法 | 路径（在 client HTTP 服务 base 下） | 成功响应 |
|---|---|---|
| GET | `/workspace/files?path=<绝对路径>` | `{home, path, entries:[{name,type,sizeBytes,modifiedAt}], truncated}`；2000 条上限 |
| GET | `/workspace/files/content?path=<绝对路径>` | `{path, name, sizeBytes, modifiedAt, content, encoding, binary, truncated}`；1 MiB 上限；二进制返回元数据 |
| POST | `/workspace/directories` | 体 `{path}`；建一级空目录；201 `{path}` |

client 错误码建议：`validation_error`（400）、`file_not_found`（404）、`parent_not_found`（404）、`file_permission_denied`（403）、`path_exists`（409）、`unsupported_file`（415）。不提供写文件、重命名、删除、上传、下载。

## 8. 安全与风险

- **已接受的主要风险**：浏览范围是 client 进程用户可读的任意路径（用户选择），包括 home 外的路径与符号链接指向；编排侧产品 API 目前无鉴权、仅本机监听。任何能调用编排侧的本机进程，或能调用 client HTTP 面的进程（受 token/loopback 约束），都可能读取该用户可读的文件。不是新增的认证问题，但把文件读取面从 run 级扩大到了任意路径；生产暴露前必须补鉴权或收敛范围。
- **补偿措施（建议默认）**：client 文件面默认关闭，显式配置开启并声明 `workspace-files`；目录浏览/读文本/建目录均走 client 的 Bearer 鉴权与 loopback 规则；建目录只允许一级、不覆盖、不删改；不提供文件写入与下载；编排侧不落盘内容、不在日志写文件内容；客户端响应大小、条目数与读字节数都有上限。
- **不做的操作**：删除 client 目录、递归建目录、改权限、改文件内容、git 操作、远程命令。
- **路径校验**：编排侧只做形状校验；真正的可访问性由 client OS 权限决定。服务端不解析符号链接、不推断目录越界。
- **registration 与 client 能力解耦**：允许 client 离线时管理记录；`API-63`–`API-65` 不触发 client 调用（2026-12-17 确认 D-04 为「只校验形状与唯一性」），避免管理面依赖在线。
- **运行兼容**：登记不保证该目录能通过 client 的容器布局校验（例如根位于另一个 git 仓库内）；发起运行时仍由 client 校验并失败。用户应在浏览中选一个合适的目录。
- **命名债务**：`client_observability_*` 错误族与适配器名对目录/建目录略不贴切；本期不改已有端点契约，记为 Hold，后续可统一为 client HTTP 错误族/适配器名（会触及已有 API-48–API-53 错误码，另立设计）。

## 9. 验证计划

| 层面 | 用例 |
|---|---|
| 领域服务 | 登记成功、列表、解除登记；非法名称/路径；名称/路径重复；未绑定 Harness；client 未 poll/无能力；未登记 workspace 的 404；解除登记不影响实例/run；client 离线时列表与解除登记仍可用 |
| client HTTP 适配器 | 新端口三个方法的 URL/查询/认证头；200 正常映射；400/403/404/409/415 保留；超时/不可达/非法 JSON/超大响应错误；URL 校验与 token 缺失；不把文件内容写日志 |
| HTTP 契约 | `API-63`–`API-68` 各自正例与反例：未知 client、非法路径、重复名称/路径、client 不可用、目录不存在/权限不足、建目录已存在、读二进制/截断 |
| 场景 | `SCN-0310` 3 正 1 反（待建）：列目录与读文本；建目录并登记；列工作区与解除登记；反例覆盖路径非法、client 缺失能力或离线、重复登记（取其一组） |
| 架构 | 新组件依赖白名单；不出现 Bun 文件 API 调用；不导入 `run`/`instance` 写服务；`http-gateway` 不碰 store；无环；适配器无业务规则；无反向调用 |
| 数据/迁移 | `0003` 迁移与回滚（只向前迁移不回滚，回滚应用代码）；唯一约束并发兜底；原 21 张表无变更 |
| 回归 | 现有 68 个产品端点与 7 个执行面端点；`SCN-0301`/`SCN-0305` 不回归；`bun run check` 全绿；`bun run quality:report` 无新增违规 |
| 跨项目 | client 交接按契约自测；UI 交接用列表 API 走一遍选择（在各自仓库验收，不在本仓库） |

## 10. 发布顺序、兼容与回滚

1. 本仓库先新增表、端口、组件、适配器方法与 6 个端点；旧 client 未声明能力 → 返回 `409 client_unsupported`，不阻塞已有功能。
2. client 仓库按交接契约实现 `/workspace/*` 接口、配置开关与 `workspace-files` 能力；默认关闭，开发环境开启联调。
3. UI 仓库在 client 注册下加入工作区入口、目录浏览、登记与启动选择器。
4. 启动接口不改；工作区选择由 UI 取列表 `path` 提交现有 `workspacePath`（2026-12-17 已确认 D-03）；以后要引入 `workspaceId` 另起兼容变更任务。

兼容性：全部是加法；`workspace` 新表不改旧表；`workspace-files` 能力头是可选 token；旧 client 与旧 UI 行为不变。回滚：回滚本仓库应用代码即可停用新端点，`0003` 迁移保留（只向前）；client 关闭开关即停用文件面。

## 11. P1 确认与默认口径

**第一次人工评审（2026-12-17）**

| 编号 | 决策 | 结论 | 备选与否决理由 |
|---|---|---|---|
| D-01 | 组件切分 | **已确认**：新增 `CMP-client-workspace`，扩展 `CMP-observability-client` | 塞进 `CMP-instance` / `CMP-run` / `CMP-harness`；理由见 §3 |
| D-02 | API 归属 | **已确认**：`/clients/{clientId}/...` | `/harnesses/{harnessId}/...`；工作区属于 client，Harness 可换绑 |
| D-03 | 启动契约 | **已确认**：不改 `POST /workflows/{id}/runs`；UI 用列表选路径 | 可选 `workspaceId` / 必填 `workspaceId`；会引入 run → 工作区依赖与兼容窗口 |
| D-04 | 登记校验 | **已确认**：只校验形状与唯一性；不调用 client | 登记时同步调用 client 校验目录可读；离线不能登记，增加 404/504 语义 |

用户 2026-12-17 回答：组件切分选「新增 `CMP-client-workspace`」，启动契约选「不改启动接口」，登记校验选「只校验形状与唯一性」。2026-12-19 最终确认 D-02 与下方默认口径并授权实现；实现与验证见 [`result.md`](result.md)。

**默认口径（2026-12-19 已确认）**

| 项 | 默认 |
|---|---|
| 组件名/表名 | `CMP-client-workspace` / `workspace` |
| 场景归属 | 现有领域「工作流编排」下新增价值流「客户端工作区管理」（若要求新领域，另做结构决策） |
| client 接口 | 复用观测面 HTTP 服务与 URL；新路径 `/workspace`；独立契约文本由 client 维护 |
| 能力声明 | `workspace-files`，仅开启时声明 |
| 安全默认 | client 文件面默认关闭，dev 显式开启 |
| 解除登记 | 只删记录，不删目录 |
| 创建目录 | 一级、不递归、不覆盖；已存在返回 `path_exists` |
| 运行启动选择 | 不改启动接口；UI 取列表的 `path` 提交现有 `workspacePath` |

## 12. 参考资料

- 需求：[`REQ-0009`](../../requirements/REQ-0009-client-workspace-management.md)
- 工序：[`brief.md`](brief.md)
- 架构与现状：[`architecture.md`](../../design/architecture.md)、[`instance/spec.md`](../../design/components/instance/spec.md)、[`run/spec.md`](../../design/components/run/spec.md)、[`harness/spec.md`](../../design/components/harness/spec.md)、[`scheduler/spec.md`](../../design/components/scheduler/spec.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)、[`observability-client/spec.md`](../../design/components/observability-client/spec.md)
- 执行面契约：[`executor-http-v3`](../../design/contracts/executor-http-v3.md)
- client 现状：[`client-observability-v1`](../../../../agent-flow-client/docs/design/contracts/client-observability-v1.md)、[`CMP-observer`](../../../../agent-flow-client/docs/design/components/CMP-observer/spec.md)
- 既有 run 文件浏览：[`REQ-0002`](../../requirements/REQ-0002-run-file-browsing.md)、[`2026-11-17-run-file-browser`](../2026-11-17-run-file-browser/brief.md)
