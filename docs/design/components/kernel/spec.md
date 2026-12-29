---
layer: design
module: kernel
status: current
component: CMP-kernel
updated: 2026-12-29
---

# `CMP-kernel` 共享契约组件规格

## 1. 主目标

**只定义跨组件共享的契约词汇与端口**：统一错误分类、分页类型、引用检查端口、时钟与 ID 生成端口、文件存储端口；不实现业务规则、不访问数据库、不处理 HTTP。

## 2. 不负责

- 不实现 Harness/工具/Skill/专家业务规则。
- 不连接数据库、不执行 SQL、不管理迁移。
- 不解析 HTTP、不生成 DTO、不映射状态码。
- 不组合跨组件读模型；`catalog` 负责组合，`http-gateway` 负责传输。
- 不实现文件存储；只定义端口，由 `platform` 适配。
- 不持有任何业务数据或运行时可变状态。

## 3. 公共契约

### 3.1 错误

```ts
type ErrorCode =
  | "validation_error"        // 400
  | "not_found"               // 404
  | "name_conflict"           // 409
  | "revision_conflict"       // 409
  | "referenced"              // 409
  | "file_conflict"           // 409
  | "draft_expired"           // 410
  | "payload_too_large"       // 413
  | "unsupported_media_type"  // 415
  | "unsupported_file"        // 415
  | "skill_md_too_large"      // 422
  | "precondition_required"   // 428
  | "task_not_found"          // 404
  | "binding_conflict"        // 409
  | "workspace_conflict"      // 409
  | "package_unavailable"     // 500
  | "unsupported_protocol"    // 400
  | "unauthorized"            // 401
  | "run_not_found"           // 404
  | "session_log_missing"     // 409
  | "invalid_state"           // 409
  | "invalid_archive"         // 400
  | "unsupported_node_type"   // 400
  | "database_unavailable";   // 503

type ErrorDetails = Record<string, unknown>;

class AppError extends Error {
  readonly code: ErrorCode;
  readonly details?: ErrorDetails;
  readonly retryable: boolean;
}

class ValidationError extends AppError {}
class NotFoundError extends AppError {}
class NameConflictError extends AppError {}
class RevisionConflictError extends AppError {}
class ReferencedError extends AppError {}
class FileConflictError extends AppError {}
class DraftExpiredError extends AppError {}
class PayloadTooLargeError extends AppError {}
class UnsupportedMediaTypeError extends AppError {}
class UnsupportedFileError extends AppError {}
class PreviewImageTooLargeError extends AppError {}
class SkillMdTooLargeError extends AppError {}
class PreconditionRequiredError extends AppError {}
class TaskNotFoundError extends AppError {}
class BindingConflictError extends AppError {}
class WorkspaceConflictError extends AppError {}
class PackageUnavailableError extends AppError {}
class UnsupportedProtocolError extends AppError {}
class UnauthorizedError extends AppError {}
class RunNotFoundError extends AppError {}
class SessionLogMissingError extends AppError {}
class InvalidStateError extends AppError {}
class InvalidArchiveError extends AppError {}
class UnsupportedNodeTypeError extends AppError {}
class DatabaseUnavailableError extends AppError {}
```

- 领域组件只抛上述错误类型；`http-gateway` 负责映射为 HTTP 状态码与 `error` 响应体。
- `ReferencedError.details` 至少包含 `references`，与 REST 契约的 `details` 结构一致。
- `name_conflict` 用于任何名称唯一约束冲突；Harness、工具、Skill、专家按各自唯一规则使用。
- `draft_expired` 只用于草稿记录仍在但 `expires_at` 已过；草稿已清理时用 `not_found`。
- `file_conflict` 用于草稿附件改名目标已存在；`revision_conflict` 只用于 revision/baseRevision 闸门。
- `payload_too_large` 覆盖单文件、文件数、包总量/草稿总量与预览图片超限；`PreviewImageTooLargeError` 的 `details` 为 `{limit:"preview_image_bytes", maxBytes:8388608}`，不强塞 `limitValue`/`actualValue`；`skill_md_too_large` 只覆盖生成的 `SKILL.md`。
- `unsupported_file` 只用于预览图片：类型不在白名单或字节魔数不符时由 `UnsupportedFileError` 抛出，`details.reason=unsupported_image_format`；与请求体媒体类型错误的 `unsupported_media_type` 区分。
- `package_unavailable` 表示已保存 Skill 的包缺失/损坏/`SKILL.md` 无效；不用于草稿目录缺失。
- `unauthorized` 只由执行面守护产生：Bearer 缺失或 token 未映射到 `clientId`；产品端点不使用。
- `task_not_found` 只用于执行面 `P-02`：请求的 `taskId` 不存在或不属于该 client 的实例；其他资源的「不存在」仍用 `not_found`。
- `binding_conflict` 只用于执行面的节点绑定与实例登记：Harness 登记时 `clientId` 或 token 已被其他节点占用（`details.field` 区分，凭据冲突不回显 token 值）；实例登记时同 `instanceId` 的 `clientId`/`workspacePath` 被改成不同值，或同一 client 下 `workspacePath` 重复登记。不用于任务或资产名称。
- `workspace_conflict` 只用于客户端工作区登记：同一 client 下名称或路径重复，`details.field` 为 `name` 或 `path`；不用于实例绑定（仍用 `binding_conflict`）或资产名称（仍用 `name_conflict`）。
- `unsupported_protocol` 只用于 `X-Executor-Protocol` 与当前整数版本不匹配（`executor-http-v3` §3、§13）；请求体形状错误用 `validation_error`。
- `run_not_found` 只用于执行面 `P-05` 与产品面 run 端点：`runId` 不存在或其所属实例不绑定该 `clientId`；其他资源的「不存在」仍用 `not_found`。
- `session_log_missing` 只用于执行面 `P-02`：结果到达时该 `taskId+attempt` 没有已上传并校验通过的会话日志；任务不结算、不重派。
- `invalid_state` 用于「当前状态不允许该操作」：`P-05` 的 run 未终态、产品面决策时节点不在 `waiting_confirm`；与 `revision_conflict` 的区别是后者只针对 revision 闸门。
- `invalid_archive` 只用于 `P-05`：gzip/tar 损坏、含绝对路径/`..`/越界符号链接、超出条目或解压总量上限。
- `unsupported_node_type` 只用于启动 run 时图含本期不支持的节点类型（`split`/`fanout`）；保存工作流时不使用（保存允许这两类）。
- `database_unavailable` 只由 `platform` 在连接不可用时抛出；`http-gateway` 映射为 503。

### 3.2 分页

```ts
type PageQuery = {
  limit: number;
  offset: number;
};

type Page<T> = {
  items: T[];
  total: number;
  limit: number;
  offset: number;
};

const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 200;
```

- 领域查询接受已规范化的 `PageQuery`；`http-gateway` 负责解析查询参数并调用 `normalizePageQuery`。
- `normalizePageQuery(limit?: number, offset?: number): PageQuery` 对缺失值用默认值，对非法值抛 `ValidationError`，`limit` 上限 200。

### 3.3 引用检查端口

```ts
type ReferenceOwner = "harness" | "tool" | "skill" | "expert" | "workflow";

type Reference = {
  type: "tool" | "expert" | "workflow" | "run" | "predefined_task" | "trigger";
  id: string;
  name: string;
};

/** 未终态 run 的引用；由 CMP-run-orchestrator 实现。 */
type RunReferenceReader = {
  active(owner: "workflow" | "harness" | "expert", id: string): Promise<Reference[]>;
};

/** 预定义任务引用；由 CMP-predefined-task 实现，供工作流/Harness/触发器删除保护使用。 */
type PredefinedTaskReferenceReader = {
  active(owner: "workflow" | "harness" | "trigger", id: string): Promise<Reference[]>;
};

/** 只读专家状态端口；由 CMP-expert 实现，组合根注入工作流服务。 */
type ExpertStatusReader = {
  statuses(expertIds: string[]): Promise<Record<string, boolean>>;
};

/** 只读技能系统标识端口；由 CMP-skill 实现，组合根注入专家服务。 */
type SkillSlugReader = {
  /** 返回已存在技能的 `id → slug`；未知 id 不出现在结果中。 */
  slugsFor(skillIds: string[]): Promise<Record<string, string>>;
};

type ReferenceGuard = {
  check(owner: ReferenceOwner, id: string): Promise<Reference[]>;
};
```

- `ReferenceGuard` 是端口：定义侧引用由 `catalog` 实现，未终态 run 引用由 `CMP-run-orchestrator` 的 `RunReferenceReader` 实现，预定义任务引用由 `CMP-predefined-task` 的 `PredefinedTaskReferenceReader` 实现，组合根合成后注入领域删除服务。`expert` owner 返回引用该专家的去重工作流摘要（`type="workflow"`）与未终态 run（`type="run"`）；`workflow` 与 `harness` owner 返回定义侧引用、未终态 run 与预定义任务引用（`type="predefined_task"`）；`workflow`/`harness` 的预定义任务引用由组合根合并。
- `RunReferenceReader.active` 只返回 `created`/`running`/`waiting_confirm`/`waiting_resume` 的 run；终态 run 不返回，也不负责删除后的补偿。
- `PredefinedTaskReferenceReader.active` 对 `workflow`/`harness` 返回引用它的预定义任务（含停用），对 `trigger` 返回该触发器内绑定的预定义任务（含停用绑定）；适用于 `workflow`、`harness`、`trigger` 三个来源。触发器不是资产 `ReferenceOwner`，触发器服务删除前直接调用该端口，不经过 `ReferenceGuard`。删除预定义任务时直接检查其绑定并返回 `type="trigger"` 的引用；`type="trigger"` 只出现在这一类删除引用中。
- 返回空数组表示可删除；返回非空数组表示被引用，由领域服务抛 `ReferencedError`。
- 本端口不负责删除后的级联清理；工作流删除级联自身定义/引用，不跨聚合删除专家。
- `ExpertStatusReader` 只返回启停状态，不暴露专家实体；供工作流保存/校验判断 `expert_missing` / `expert_disabled`。
- `SkillSlugReader` 只返回系统标识，不暴露展示名、正文或包；供专家装配入口断言同一专家内 Skill 的 `slug` 不重复（客户端按 `slug` 建技能目录）。
- 端口返回映射而非数组，调用方按传入顺序自行判重；未知 id 不产生条目，存在性仍由装配外键判定。

### 3.4 时钟与 ID 端口

```ts
type Clock = {
  now(): Date;
};

type IdGenerator = {
  next(): string;
};
```

- `platform` 提供实现；领域组件通过构造参数接收，不在内部直接读系统时钟或生成随机 ID。
- B1 的 ID 为 UUIDv7 字符串；端口签名不暴露 UUID 细节，替换实现不改变领域契约。

### 3.5 文件存储端口

```ts
type FileData = Uint8Array | ReadableStream<Uint8Array>;

type FileStat = {
  key: string;        // 相对存储根的 POSIX 键
  size: number;       // 字节数
  modifiedAt: Date;
};

type FileStore = {
  put(key: string, data: FileData): Promise<void>;
  get(key: string): Promise<ReadableStream<Uint8Array>>;
  head(key: string): Promise<FileStat | null>;
  list(prefix: string): Promise<FileStat[]>;
  delete(key: string): Promise<void>;
  move(from: string, to: string): Promise<void>;
};
```

- 端口由 `platform` 实现；`skill` 只依赖本端口，不直接使用 Bun 文件 API。
- `key` 必须是相对存储根的 POSIX 路径；实现拒绝绝对路径、`..`、反斜杠与控制字符。
- `put` 原子覆盖：同根临时文件 → fsync 文件 → rename → fsync 目录；失败不留下半文件。
- `get` 返回流；不存在由调用方按 `head` 判定，`get` 失败抛平台存储错误。
- `head` 不存在返回 `null`；`list` 只返回文件，不返回目录，按 `key` 排序。
- `delete` 幂等，不存在视为成功；只删文件或空目录，不递归删非空目录。
- `move` 在同一存储根内原子改名；目标存在时由调用方先保证不存在。

### 3.6 执行面制品端口

```ts
/** 不可变技能包引用；packageId 与内容一一对应，由 CMP-skill 发放。 */
type SkillPackageRef = {
  packageId: string;
  skillId: string;
  name: string;
  version: string;
  digest: string;      // sha256:<hex>，包字节摘要
  sizeBytes: number;
  etag: string;        // HTTP ETag 值（含引号），与 P-03 一致
};

type SkillPackageSource = {
  /** 入队冻结：取 Skill 当前包的不可变引用。 */
  currentForSkill(skillId: string): Promise<SkillPackageRef>;
  /** P-03 解析：未知或已下架返回 null。 */
  describe(packageId: string): Promise<SkillPackageRef | null>;
  /** P-03 取流：与 describe 同一引用；包缺失/损坏抛 PackageUnavailableError。 */
  open(packageId: string): Promise<{ ref: SkillPackageRef; stream: ReadableStream<Uint8Array> }>;
};
```

- 端口由 `CMP-skill` 实现，组合根注入 `CMP-scheduler`（冻结技能集）与 `CMP-http-gateway`（`P-03` 供流）。
- `packageId` 必须对应不可变内容：内容变化必须换 `packageId`；`digest` 与 `etag` 由内容派生，不允许调用方自行拼装。
- `currentForSkill` 在 Skill 不存在时抛 `NotFoundError`，包缺失时抛 `PackageUnavailableError`；`describe` 只区分「有/无」，不抛包损坏。
- 端口不含 HTTP 语义（状态码、头部名、304 判定）；条件请求由 `CMP-http-gateway` 用 `etag` 比较后决定。

### 3.7 执行节点目录端口

```ts
/** 执行节点目录：client 节点是否可接任务。由 CMP-harness 实现，组合根注入 scheduler。 */
type NodeDirectory = {
  /** 节点存在、已绑定 clientId 且 enabled；未知 clientId 返回 false。 */
  isDispatchable(clientId: string): Promise<boolean>;
  /** 已绑定且 enabled 的 clientId；启动交集校验与排障用。 */
  listClientIds(): Promise<string[]>;
};
```

- 端口定义在 kernel，实现在 `CMP-harness` 的读契约之上；`scheduler` 只依赖本端口，不导入 Harness 组件。
- `isDispatchable` 只回答「节点是否接活」，不回答实例是否可派发；实例归属仍由 `CMP-instance` 判定。
- 端口不含在线状态：在线/离线/满载由 `CMP-scheduler` 的 presence 观测派生，`catalog` 组合展示（见 `harness` §3.3）。
- 端口不含 HTTP 语义；错误只抛 `DatabaseUnavailableError`（读库失败）。

### 3.8 执行面凭据解析端口

```ts
/** 执行面 Bearer 凭据解析：token → clientId。由 CMP-harness 实现，执行端路由使用。 */
type ExecutorAuthenticator = {
  /** 未知 token 或未绑定节点返回 null；不区分「凭据不存在」与「节点已解绑」。 */
  resolveClientId(token: string): Promise<string | null>;
};
```

- 端口定义在 kernel，实现在 `CMP-harness`（`harness.client_token` 唯一索引）；执行端路由只依赖本端口。
- 返回 `null` 时由调用方决定语义：执行端返回 `401 unauthorized`。
- 端口不含 HTTP 语义，也不返回节点状态；「节点启用/停用」由 `NodeDirectory` 回答。
- 错误只抛 `DatabaseUnavailableError`。

### 3.9 方法契约

| 方法 | 目的 | 输入 | 输出 | 错误 | 说明 |
|---|---|---|---|---|---|
| `normalizePageQuery` | 规范化分页参数 | `limit?`, `offset?` | `PageQuery` | `ValidationError` | 默认 50，上限 200 |
| `ReferenceGuard.check` | 查询引用方 | `owner`, `id` | `Reference[]` | 无 | 空数组表示可删除；owner 含 expert |
| `PredefinedTaskReferenceReader.active` | 查询预定义任务引用 | `workflow`/`harness`/`trigger` + `id` | `Reference[]` | 无 | 启停绑定都算引用；返回 `type=predefined_task` |
| `ExpertStatusReader.statuses` | 批量专家启停 | `expertIds[]` | `Record<string,boolean>` | 无 | 只读状态，不暴露实体 |
| `SkillSlugReader.slugsFor` | 批量技能系统标识 | `skillIds[]` | `Record<string,string>` | 无 | 未知 id 不出现；空输入返回空对象 |
| `FileStore.put` | 原子写/覆盖 | `key`, `data` | `void` | 平台存储错误 | fsync 文件与目录 |
| `FileStore.get` | 读流 | `key` | `ReadableStream<Uint8Array>` | 平台存储错误 | 不存在由 `head` 判定 |
| `FileStore.head` | 文件元数据 | `key` | `FileStat \| null` | 平台存储错误 | 不存在返回 null |
| `FileStore.list` | 列文件 | `prefix` | `FileStat[]` | 平台存储错误 | 只返回文件，按 key 排序 |
| `FileStore.delete` | 幂等删除 | `key` | `void` | 平台存储错误 | 不存在成功；不递归 |
| `FileStore.move` | 原子改名 | `from`, `to` | `void` | 平台存储错误 | 同根内 |
| `SkillPackageSource.currentForSkill` | 取当前包引用 | `skillId` | `SkillPackageRef` | `NotFoundError`、`PackageUnavailableError` | 不读整包内容 |
| `SkillPackageSource.describe` | 解析包引用 | `packageId` | `SkillPackageRef \| null` | 无 | 未知返回 null |
| `SkillPackageSource.open` | 取包字节流 | `packageId` | `{ref, stream}` | `PackageUnavailableError` | 由 `skill` 实现；流不经过业务内存 |
| `NodeDirectory.isDispatchable` | 节点是否可接活 | `clientId` | `boolean` | `DatabaseUnavailableError` | 由 `harness` 实现；`enabled` + 已绑定 |
| `NodeDirectory.listClientIds` | 可派发节点清单 | 无 | `string[]` | `DatabaseUnavailableError` | 启动交集校验用 |
| `ExecutorAuthenticator.resolveClientId` | 凭据解析 | `token` | `string \| null` | `DatabaseUnavailableError` | 未登记/已解绑返回 `null` |
| `ClientWorkspaceFiles.listDirectory` | 列 client 目录 | `{clientId, path?}` | `ClientWorkspaceDirectoryListing` | client HTTP 错误 | `path` 省略时为 home；最多 2000 条 |
| `ClientWorkspaceFiles.readWorkspaceFile` | 读 client 文本 | `{clientId, path}` | `ClientWorkspaceFileContent` | client HTTP 错误 | 1 MiB 上限；二进制只返回元数据 |
| `ClientWorkspaceFiles.readWorkspaceFileRaw` | 读 client 图片原始字节 | `{clientId, path}` | `ClientImageFile` | 图片 413/415 映射；client HTTP 错误 | 8 MiB 上限；流返回，不转文本 |
| `ClientWorkspaceFiles.createDirectory` | 建一级目录 | `{clientId, path}` | `{path}` | client HTTP 错误 | 不递归、不覆盖；已存在 `path_exists` |

### 3.10 client 工作区文件端口

```ts
type ClientWorkspaceFileEntry = {
  name: string;
  type: "file" | "dir" | "symlink" | "other";
  sizeBytes: number | null;
  modifiedAt: string;
};

type ClientWorkspaceDirectoryListing = {
  home: string;
  path: string;
  entries: ClientWorkspaceFileEntry[];
  truncated: boolean;
};

type ClientWorkspaceFileContent = {
  path: string;
  name: string;
  sizeBytes: number;
  modifiedAt: string;
  content: string | null;
  encoding: "utf-8" | null;
  binary: boolean;
  truncated: boolean;
};

type ClientImageFile = {
  stream: ReadableStream<Uint8Array>;
  sizeBytes: number;
  mediaType: PreviewImageMediaType;
};

type ClientWorkspaceFiles = {
  listDirectory(input: { clientId: string; path?: string }): Promise<ClientWorkspaceDirectoryListing>;
  readWorkspaceFile(input: { clientId: string; path: string }): Promise<ClientWorkspaceFileContent>;
  readWorkspaceFileRaw(input: { clientId: string; path: string }): Promise<ClientImageFile>;
  createDirectory(input: { clientId: string; path: string }): Promise<{ path: string }>;
};
```

- 端口由 `CMP-observability-client` 实现，组合根注入 `CMP-client-workspace`；对应 client HTTP 面的 `/workspace/files`、`/workspace/files/content`、`/workspace/files/raw`、`/workspace/directories`。
- `readWorkspaceFile` / `readWorkspaceFileRaw` 命名用于避免与 `ClientRunFiles.readFile` / `readFileRaw` 冲突；`ClientRunFiles`/`ClientSessionObservability` 已是既有端口，`ClientRunFiles` 另增 `readFileRaw`（返回同一 `ClientImageFile`）。
- 路径是绝对 POSIX 路径（由业务组件校验规范化）；端口只做传输与响应形状校验，不判断 Harness。`path` 省略时由 client 返回 home；客户端错误保留状态与错误码。
- 结果类型不落盘、不缓存；client 是文件内容的权威。端口不含 HTTP 状态码、URL 或 token 语义。

### 3.11 图片预览常量与类型

- `PREVIEW_IMAGE_MEDIA_TYPES`：`image/png`、`image/jpeg`、`image/gif`、`image/webp`、`image/bmp`、`image/avif`；SVG 不在首期白名单。
- `MAX_PREVIEW_IMAGE_BYTES = 8 * 1024 * 1024`（8,388,608）。
- `previewImageMediaTypeOf(value)` 只接受白名单内的完整媒体类型；缺省、非法或带非白名单类型返回 `null`。
- 这些常量由编排侧适配器、业务组件与测试共用，不新增表或配置项；client 侧实现同一组值，契约见 [`client-proposal.md`](../../../works/2026-12-23-image-preview/client-proposal.md)。

### 3.12 client 子代理观测端口

```ts
type ClientSubagentMode = "continuable" | "one-shot" | "external" | "unknown";
type ClientSubagentState = "active" | "completed" | "failed" | "cancelled" | "interrupted" | "unknown";
type ClientSubagentEndReason =
  | "completed" | "error" | "aborted" | "max-tokens" | "blocked"
  | "interrupted" | "forked" | "refusal" | "unknown" | null;
type ClientSubagentAvailability = "available" | "external" | "missing" | "corrupt" | "unsupported";

type ClientSubagentSummary = {
  subagentRef: string;
  name: string | null; label: string | null;
  mode: ClientSubagentMode; provider: string | null;
  agentProvider: string | null; agentModel: string | null; reasoningEffort: string | null;
  state: ClientSubagentState; endReason: ClientSubagentEndReason;
  availability: ClientSubagentAvailability;
  depth: number; path: string[]; parentRef: string | null;
  createdAt: string | null; startedAt: string | null; finishedAt: string | null;
  lastEventAt: string | null; turnCount: number;
};

type ClientSubagentUsage = {
  inputTokens: number; outputTokens: number; totalTokens: number; cacheReadTokens: number;
};
type ClientSubagentOutput = { text: string; truncated: boolean; originalBytes: number };
type ClientSubagentError = {
  kind: string; code: string | null; message: string | null;
  truncated: boolean; originalBytes: number | null;
};
type ClientSubagentEvent = {
  seq: number; ts: string;
  kind: "message" | "thought" | "tool_call" | "tool_result" | "usage" | "phase" | "error" | "other";
  event:
    | "agent_message_chunk" | "agent_thought_chunk" | "user_message"
    | "tool_call" | "tool_call_update" | "usage_update"
    | "turn_start" | "turn_end" | "assistant_attempt";
  message: string;
  toolCallId?: string;
  tool?: { name?: string; status?: "in_progress" | "completed" | "failed"; input?: unknown; output?: string };
  usage?: ClientSubagentUsage;
  stopReason?: string;
  error?: { code?: string; message?: string; truncated?: boolean; originalBytes?: number };
  data?: { turn?: number; step?: number };
  truncated?: boolean; originalBytes?: number;
};
type ClientSubagentList = { items: ClientSubagentSummary[]; nextCursor?: string; truncated: boolean };
type ClientSubagentEventPage = { items: ClientSubagentEvent[]; nextCursor?: string };
type ClientSubagentDetail = {
  subagent: ClientSubagentSummary;
  output: ClientSubagentOutput | null;
  error: ClientSubagentError | null;
  usage: ClientSubagentUsage | null;
  eventCount: number; eventsTruncated: boolean;
  events: ClientSubagentEventPage;
};

/** 既有 ClientSessionObservability 端口在 O-13/O-14 上的扩展。 */
type ClientSubagentObservability = {
  listSubagents(input: {
    clientId: string; sessionId: string;
    createdAfter?: string; createdBefore?: string; cursor?: string; limit?: number;
  }): Promise<ClientSubagentList>;
  getSubagent(input: {
    clientId: string; sessionId: string; subagentRef: string;
    createdAfter?: string; createdBefore?: string; cursor?: string; limit?: number;
  }): Promise<ClientSubagentDetail>;
};
```

- 类型与行为以根契约 [`subagent-observability-v1`](../../../../../docs/design/contracts/subagent-observability-v1.md) §4/§5.3 为准；`ClientSessionObservability` 扩展上述两个只读方法，由 `CMP-observability-client` 实现、组合根注入 `CMP-run-orchestrator`。
- 不新增错误类：client 4xx 用既有 `ClientObservabilityHttpError`（保留 `status`/`clientCode`；可选 `clientDetails` 仅携带白名单筛选后的 `reason`/`scope`/`field` 供 4xx 透传），能力门禁用既有 `ClientUnsupportedError`（`capability=subagent-observability`），未关联 session 用既有 `SessionNotLinkedError`；401/5xx/超时/非法响应沿用既有观测错误类。
- 端口不含 HTTP 语义与产品字段重排；`subagentRef` 之外不暴露 `sessionId`/`attemptId`/`childId`，`tool.input` 内部标识键由适配器映射层递归剥离。

## 4. 依赖与边界

- 允许依赖：仅 TypeScript 标准库与纯类型工具。
- 禁止依赖：`platform`、任何领域组件、`catalog`、`http-gateway`、Bun/PostgreSQL 驱动。
- 本组件不拥有数据表；`schema_migrations` 属于 `platform`。
- **实现状态**：`SkillSlugReader` 已随专家装配入口断言实现（2026-11-12）；`binding_conflict`、`NodeDirectory`、`ExecutorAuthenticator` 已实现（节点目录）；`task_not_found`、`package_not_found`、`unsupported_protocol`、`unauthorized` 与 `SkillPackageSource` 端口已随调度层实现（2026-11-11）；`run_not_found`、`session_log_missing`、`invalid_state`、`invalid_archive`、`unsupported_node_type` 已设计冻结、随运行编排实现（2026-11-11）；`run_conflict` 已于 2026-12-21 删除（REQ-0011 允许同工作区多 run）；`workspace_conflict` 与 `ClientWorkspaceFiles` 端口已随客户端工作区组件实现（2026-12-19）；`unsupported_file`、`PreviewImageTooLargeError`、`ClientImageFile`、图片白名单常量与两个 `read*Raw` 端口方法随图片原始字节工序实现（2026-12-23）；其余错误类型与端口不变。
- 所有公开类型不得包含 HTTP 状态码、SQL 行类型或框架类型。
- `TaskUsage`/执行面 `usage` 加法可选字段不定义在 `kernel`（不是跨组件共享端口词汇）：`CMP-scheduler` 定义公共 `TaskUsage` 类型并在结果接受时规范化写入 `task_usage`，`CMP-http-gateway` 只做 `P-02` 传输形状透传，`CMP-run-orchestrator` 统计聚合只读；kernel 不新增端口/类型（2026-12-29 复核 `REQ-0104` / `dashboard-stats-v1` §2/§5/§8）。

## 5. 单独验证

```bash
bun test tests/components/kernel
bunx tsc --noEmit
```

| 验证 | 证明 |
|---|---|
| 错误码映射 | 每个 `AppError` 子类的 `code` 与 `retryable` 正确 |
| 分页 | 缺省、边界、超上限、负数均符合契约 |
| 引用端口 | 空/非空引用返回结构稳定，领域可用假实现替换 |
| 技能标识端口 | 已存在 id 返回 `id → slug`；未知 id 不出现；空输入返回空对象 |
| 存储端口 | `put/get/head/list/delete/move` 的 key 约束、幂等与流语义稳定，领域可用假实现替换 |
| 制品端口 | `currentForSkill`/`describe`/`open` 的不可变与错误语义稳定，可用假实现替换 |
| 节点目录端口 | `isDispatchable`/`listClientIds` 的语义稳定，可用假实现替换；未知 client 返回 `false`/`[]` |
| 凭据解析端口 | `resolveClientId` 未知 token 返回 `null`；解绑后旧 token 返回 `null` |
| 依赖边界 | `kernel` 不导入 `platform`/领域/`catalog`/`http-gateway` |

## 6. 预算

- 目标 ≤35 KB；上限 ≤55 KB（源码 + 规格 + 测试）。
- 超出先合并重复类型，不新增抽象层。
