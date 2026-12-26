---
layer: design
module: harness
status: current
component: CMP-harness
updated: 2026-12-26
---

# `CMP-harness` 组件规格

## 1 主目标

维护 Harness 聚合的生命周期、标签与不变量，并作为**执行节点目录**：一个 Harness 绑定一个 client 节点（`clientId`），供执行面判定「这个节点还能不能接活」。它是 `harness` / `harness_tag` 的唯一写入口。

**不负责**：工具管理、在线状态推进（由 `CMP-scheduler` 的 poll 观测派生，见 §3.3）、任务派发、跨资产读模型、HTTP 路由、client 自注册（`executor-http-v3` 没有注册端点）。

## 2 拥有的数据

| 表 | 关键字段 | 说明 |
|---|---|---|
| `harness` | `id`、`name`、`kind`、`address`、`access_mode`、`description`、`concurrency_max`、`queue_policy`、`enabled`、`client_id`、`client_token`、`health`、`last_heartbeat_at`、`revision`、审计字段 | 聚合根；`client_id` 是节点目录绑定，可空、唯一；`client_token` 是该节点的 Bearer 凭据，可空、唯一 |
| `harness_tag` | `harness_id`、`position`、`tag` | 有序子实体，随 Harness 级联删除 |

不变量：

- `name` 大小写不敏感唯一。
- `kind ∈ container / server / desktop / laptop`。
- `access_mode ∈ agent / ssh / container_registry`。
- `queue_policy ∈ fifo / priority`；`concurrency_max ≥ 1`。
- 新对象 `health=unknown`、`last_heartbeat_at=null`；**两列保留但不再作为权威**：对外读值由 `catalog` 按 `CMP-scheduler` 的 presence 派生（§3.3），本组件不写这两列。
- `client_id` 可空、全局唯一（非空时唯一）；绑定后同一节点不允许再绑第二个 Harness。空串视为未绑定，与 `null` 等价。
- `client_id` 与 `client_token` 只能经 `bindClient` / `unbindClient` 修改，不进入 `create` / `update`：避免全量 `PUT` 漏传即解绑。
- `client_id` 与 `client_token` 同时写入、同时清空；`client_token` 非空时 `client_id` 必填（表级 check 兜底）。两者都是 1–64 / 1–128 个不含空白与控制字符的字符串。
- `client_token` 是该节点的 Bearer 凭据，**永久保存在 Harness 表**（不是 `.env`、不是启动配置）；仅供本机调试从详情读回，不进入列表读模型，不出现在错误 `details` 与日志中。
- 有工具、未终态 run 或预定义任务引用时不可删除；删除前调用 `ReferenceGuard`，非空抛 `ReferencedError`。终态 run 已在 `finishRun` 把 `harness_id` 置空，不阻止删除；预定义任务无论是否绑定都算引用。
- 标签同 Harness 内唯一、按 `position` 连续；数量上限在表级设计确认。

## 3 公共契约

```ts
type HarnessService = {
  create(input: CreateHarness): Promise<{ id: string; revision: number }>;
  update(id: string, revision: number, input: UpdateHarness): Promise<{ id: string; revision: number }>;
  setEnabled(id: string, revision: number, enabled: boolean): Promise<{ id: string; revision: number }>;
  /** 登记执行节点：写入 clientId 与该节点凭据；同一 clientId 与同一 token 都不能被两个 Harness 占用。 */
  bindClient(id: string, revision: number, binding: HarnessClientBinding): Promise<{ id: string; revision: number }>;
  /** 解绑：清空 clientId 与凭据，节点回到未登记状态，不再参与执行面派发。 */
  unbindClient(id: string, revision: number): Promise<{ id: string; revision: number }>;
  delete(id: string, revision: number): Promise<void>;
};

/** 节点目录端口实现（kernel.NodeDirectory），供 scheduler 派发前校验。 */
type HarnessNodeDirectory = {
  /** 节点存在、已绑定 clientId、enabled；未知 clientId 返回 false。 */
  isDispatchable(clientId: string): Promise<boolean>;
  /** 已绑定且 enabled 的 clientId 列表；启动校验与排障用。 */
  listClientIds(): Promise<string[]>;
};

/** 执行面凭据解析（kernel.ExecutorAuthenticator），供执行端端点鉴权。 */
type HarnessAuthenticator = {
  /** 未知 token、已解绑或已轮换的旧 token 返回 null。 */
  resolveClientId(token: string): Promise<string | null>;
};

type HarnessRead = {
  list(query: HarnessQuery): Promise<Page<HarnessSummary>>;
  get(id: string): Promise<HarnessDetail>;
  /** 按执行节点反查；未绑定返回 null。供 NodeDirectory 实现使用。 */
  getByClientId(clientId: string): Promise<HarnessSummary | null>;
};
```

- 输入/输出使用领域字段（`camelCase`），不出现 HTTP 状态码、DTO 包装、SQL 列名。
- `delete` 先 `ReferenceGuard.check("harness", id)`；有工具、未终态 run 或预定义任务引用直接抛 `ReferencedError`，不先删。
- 版本冲突抛 `RevisionConflictError`；不存在抛 `NotFoundError`；名称冲突抛 `NameConflictError`。
- `health` / `lastHeartbeatAt` 不在写契约中；两列不再被写入，读值派生（§3.3）。
- `clientId` 在 `HarnessSummary` 中可读；写入只经 `bindClient` / `unbindClient`。

### 3.1 领域类型

```ts
type HarnessKind = "container" | "server" | "desktop" | "laptop";
type HarnessAccessMode = "agent" | "ssh" | "container_registry";
type HarnessHealth = "unknown" | "online" | "offline" | "overloaded";
type QueuePolicy = "fifo" | "priority";

type CreateHarness = {
  name: string;
  kind: HarnessKind;
  address: string;
  accessMode: HarnessAccessMode;
  description?: string;
  concurrencyMax: number;
  queuePolicy: QueuePolicy;
  tags?: string[];
  enabled?: boolean;
};

type UpdateHarness = Omit<CreateHarness, "enabled">;

type HarnessSummary = {
  id: string;
  name: string;
  kind: HarnessKind;
  address: string;
  accessMode: HarnessAccessMode;
  enabled: boolean;
  clientId: string | null;   // 绑定的执行节点；null = 未登记
  health: HarnessHealth;     // 派生值（§3.3），本组件不写
  lastHeartbeatAt: string | null; // 派生值：最近一次 poll 时间
  concurrencyMax: number;
  queuePolicy: QueuePolicy;
  tags: string[];
  revision: number;
  updatedAt: string;
};

type HarnessDetail = HarnessSummary & {
  description: string;
  /** 明文凭据；只在详情读模型返回，列表不含。 */
  clientToken: string | null;
  createdAt: string;
};

type HarnessQuery = {
  q?: string;
  kind?: HarnessKind;
  enabled?: boolean;
  health?: HarnessHealth;
  page: PageQuery;
  sort?: "name" | "-name" | "updatedAt" | "-updatedAt";
};
```

`HarnessSummary` 不包含 `toolCount`；该字段由 `catalog` 组合时计算。`health` 与 `lastHeartbeatAt` 是 `catalog` 组合出来的派生值，`HarnessRead` 只返回列内事实（`health` 列为历史值，组合方不再使用）。

### 3.2 方法契约

| 方法 | 目的 | 输入 | 输出 | 错误 | 事务/并发 |
|---|---|---|---|---|---|
| `create` | 创建 Harness 与标签 | `CreateHarness` | `{ id, revision }` | `ValidationError`、`NameConflictError` | 单事务插入根与标签 |
| `update` | 更新 Harness，整体替换标签 | `id`、`revision`、`UpdateHarness` | `{ id, revision }` | `NotFoundError`、`RevisionConflictError`、`NameConflictError`、`ValidationError` | 单事务；`revision` 乐观锁 |
| `setEnabled` | 启停 | `id`、`revision`、`enabled` | `{ id, revision }` | `NotFoundError`、`RevisionConflictError` | 单行更新并递增 `revision`；停用不改变已下发未结算任务 |
| `bindClient` | 登记/换绑节点并写入凭据 | `id`、`revision`、`HarnessClientBinding` | `{ id, revision }` | `NotFoundError`、`RevisionConflictError`、`ValidationError`（`clientId`/`token` 为空、含空白或超长）、`BindingConflictError`（`clientId` 或 token 已被其他 Harness 占用） | 单行更新并递增 `revision`；两个唯一索引兜底 |
| `unbindClient` | 解绑节点并清空凭据 | `id`、`revision` | `{ id, revision }` | `NotFoundError`、`RevisionConflictError` | 幂等：本就未绑定视为成功，仍递增 `revision` |
| `ensureNode` | 开发期自注册：确保该 `clientId` 有可派发节点行 | `clientId`、`{ address?, actor? }` | `{ id, created }` | `ValidationError`（`clientId` 形状非法）、`NameConflictError`（后缀用尽） | 先按 `client_id` 唯一索引查；不存在则在单事务内插入（`client_id` 随插入写入）；已存在不改任何字段 |
| `delete` | 删除 Harness | `id`、`revision` | `void` | `NotFoundError`、`RevisionConflictError`、`ReferencedError` | 先 `ReferenceGuard`（工具 + 未终态 run + 预定义任务），再删除；同一事务 |
| `list` | 列表查询 | `HarnessQuery` | `Page<HarnessSummary>` | `ValidationError` | 读 |
| `get` | 详情查询 | `id` | `HarnessDetail` | `NotFoundError` | 读 |
| `getByClientId` | 按节点反查 | `clientId` | `HarnessSummary \| null` | 无 | 读；唯一索引命中 |
| `ExecutorAuthenticator.resolveClientId` | 凭据解析 | `token` | `string \| null` | `DatabaseUnavailableError` | 读；`client_token` 唯一索引命中，未登记/已解绑返回 `null` |

方法定义是本组件的权威来源；`http-gateway` 只把 DTO 映射到这些方法，不定义业务方法。


### 3.3 节点目录与在线状态口径

Harness 是执行节点目录：`client_id` 绑定 `CMP-instance` 里实例所属的 `clientId`；节点是否可派发由 `enabled` + 绑定决定，**在线状态只用于展示**。

| 值 | 判定（`catalog` 组合时） |
|---|---|
| `unknown` | 该 `clientId` 尚未被调度器观测到 poll（含调度器重启后、未绑定） |
| `online` | 最近一次 poll 距 now ≤ `clientSilentMs`（120s），且该 client 上报 `free > 0` |
| `overloaded` | 最近一次 poll 距 now ≤ `clientSilentMs`，且该 client 上报 `free = 0` |
| `offline` | 最近一次 poll 距 now > `clientSilentMs` |

- 权威来源是 `CMP-scheduler` 的 presence 读契约（[`scheduler` §3.3](../scheduler/spec.md)）；本组件不写 `health` / `last_heartbeat_at`，两列保留但非权威。
- `lastHeartbeatAt` 派生为「最近一次 poll 时间」；从未 poll 则为 `null`。
- 调度器不可用时，组合方降级为 `unknown`，不伪造 `offline`；当前没有结构化日志设施，降级不额外打日志（可观测性欠账，记 `OQ-10` 范围）。
- 在线状态不参与派发：派发只看 `NodeDirectory.isDispatchable`（`enabled` + 已绑定）与 client 自报的 `capacity.free`（`executor-http-v3` §9 规定容量不做二次限制）。
- 停用（`enabled=false`）语义：不派发新任务；在跑任务继续跑完；不向 client 下发 `stop`（`stop` 只由运维停止动作触发，见 `scheduler` §4.6）。

### 3.4 开发期自注册（`ensureNode`）

`EXECUTOR_AUTH=off` 时执行面按 `X-Client-Id` 放行（[`http-gateway` §5.5](../http-gateway/spec.md)），节点行由本方法补齐：

- **默认值**：`name=clientId`（超过 80 字截断，与已有资产同名时追加 `-2`、`-3`… 最多 5 次）、`kind=container`、`accessMode=agent`、`address=上报值或 auto`、`concurrencyMax=4`、`queuePolicy=fifo`、`enabled=true`、`createdBy=auto-enroll`；`tags` 为空。
- **幂等**：同一 `clientId` 只对应一行；已存在则原样返回 `{ id, created:false }`，不修改 `enabled`、`address` 与任何人工维护字段。停用节点不会被自动复活。
- **并发**：两个请求同时登记同一 `clientId` 时，唯一索引兜底；插入冲突后回查并复用已有行，不报 `409`。
- **不写凭据**：自动登记的节点 `client_token` 为 `null`；`EXECUTOR_AUTH=on` 前需要用 `API-41` 补登记凭据。
- 本方法是开发期旁路的唯一写入口，管理面 `create` / `update` 仍不接受 `clientId`。

## 4 依赖与边界

- 允许：`platform` 的 `Db`；`kernel` 的 `Clock`、`IdGenerator`、`ReferenceGuard` 端口、`NodeDirectory` 与 `ExecutorAuthenticator` 端口、错误类型。
- 本组件实现 `NodeDirectory`（`HarnessNodeDirectory`）与 `ExecutorAuthenticator`（`HarnessAuthenticator`），由组合根注入 `scheduler` 与执行端路由；不依赖 `scheduler`、`instance` 或 `http-gateway`。
- 禁止：导入 `tool` 组件的 store/service；直接读 `tool` 表；在组件内拼 HTTP 响应。
- `HarnessRead` 供 `catalog` 组合使用；不把领域实体直接暴露给 HTTP。

## 5 验证

- 规则：名称唯一、枚举、`concurrencyMax` 下限、标签顺序/唯一。
- 存储：创建带标签、更新整体替换标签、启停、删除级联。
- 删除保护：注入假的 `ReferenceGuard` 返回工具或 run 列表，断言不删除并抛 `ReferencedError`；终态 run 的 `harness_id` 为空后删除成功。
- 读契约：列表筛选/分页/排序、详情。`toolCount` 由 `catalog` 通过工具读契约组合，Harness 组件不读工具表。
- 节点目录：登记/解绑幂等；`clientId` 空串、空白、超长拒绝；同一 `clientId` 或同一 token 被第二个 Harness 使用 → `BindingConflictError`，凭据冲突不回显 token；解绑后 `isDispatchable` 为 `false`、旧 token 解析为 `null`。
- 凭据读模型：详情返回 `clientToken`，列表不返回；`getByClientId` 不返回凭据。
- 派生状态：四类状态各一例（从未 poll、`free>0`、`free=0` 且有在跑、超过 `clientSilentMs`）；调度器不可用时降级 `unknown`。
- 开发期自注册（§3.4）：未知 `clientId` 建默认行且 `clientId` 直接落库、重复调用不新增行、已存在行（含停用）不被修改、同名资产追加后缀、`clientId` 形状非法拒绝。
- 契约：对应 REST 端点的 3 正 1 反在 `http-gateway` 规格中列明。

## 6 预算与运行

- 预算上限：源码 + 规格 + 测试 ≤120k token；当前规格约 5 KB。
- 单独验证命令：`bun test tests/components/harness`。
- 当前状态：`current`；已实现并通过契约测试，实施与验证的历史记录见 [`result.md`](../../../history/works/2026-10-24-db-backend-infra/result.md)（归档件，仅作追溯）。

## 7 B1 实现口径

- 保留 `health=overloaded` 枚举，用于外部界面的「高负载」展示；该值由派生口径产出，不由本组件写入。
- `client_id`、`client_token`、`bindClient`/`unbindClient`、`NodeDirectory` 与 `ExecutorAuthenticator` 已实现（2026-11-10，见 [`history/decisions/2026-11-10-harness-node-registry.md`](../../../history/decisions/2026-11-10-harness-node-registry.md) 与 [`2026-11-10-executor-client-token.md`](../../../history/decisions/2026-11-10-executor-client-token.md)）；直接在基线加列，未做数据迁移。
- `health` / `lastHeartbeatAt` 的派生读（§3.3）已实现：由 `catalog` 组合 `CMP-scheduler` 的 `presence` 覆盖列值；本组件不写这两列。
- `harness_tag` 不设业务数量上限，只做字段级长度与请求体校验。
- `ensureNode`（§3.4）已实现（2026-11-12，[`2026-11-12-executor-auth-dev-bypass.md`](../../../history/decisions/2026-11-12-executor-auth-dev-bypass.md)）：`client_id` 随插入写入，绕开 `bindClient` 需要 token 的约束。
