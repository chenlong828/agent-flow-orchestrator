---
layer: design
module: trigger
status: active
component: CMP-trigger
updated: 2026-12-26
---

# `CMP-trigger` 组件规格

> 范围：定时触发器定义、结构化周期计算、定时循环与持久触发事实。负责“何时触发”，不负责执行什么、如何启动运行，也不理解工作流或任务定义。
> 不包含：预定义任务、触发器任务绑定与运行启动（[`CMP-predefined-task`](../predefined-task/spec.md)）、运行编排与队列（[`CMP-run-orchestrator`](../run-orchestrator/spec.md)）、HTTP 传输（[`CMP-http-gateway`](../http-gateway/spec.md)）、UI。
>
> 2026-12-26 模型修订：触发器只定义周期并产生触发事实；预定义任务与触发器任务绑定归 `CMP-predefined-task`。触发器不持有任务定义。

## 1 主目标

维护触发器和触发事实：保存周期配置、计算下一次触发时间、按到期时刻产生唯一的触发事实，并把触发事实交给预定义任务组件消费。它是 `trigger_definition` 与 `trigger_occurrence` 两张表的唯一写入口。

**不负责**：

- 预定义任务、触发器任务绑定、工作流、Harness、运行或执行面任务；
- 组装 intent、启动运行、等待运行完成或查看运行结果；
- 运行队列、人工等待、确认与取消；
- client 协议、文件写入或 URL 访问；
- 触发事实的 HTTP 历史页与清理策略。

## 2 拥有的数据

迁移 [`0006_predefined_tasks.sql`](../../../../db/migrations/0006_predefined_tasks.sql) 中两张表归本组件：

| 表 | 说明 |
|---|---|
| `trigger_definition` | 聚合根：名称、类型、配置、启停、下一次触发时间、修订号与审计字段 |
| `trigger_occurrence` | 触发事实：触发器、预定触发时间、触发时区快照、创建/消费时间 |

规则：

- `name` 为 1–80 字，按小写唯一；`type` 本期只接受 `timer`，数据库列保留为通用文本，`type` + `config` 是后续多类型触发器的扩展点；当前 `config` 是包含 `timezone` 与 `recurrence` 的 JSON 对象。
- `enabled` 与 `next_fire_at` 必须同时存在或同时为空：启用且未完成时有未来时间；停用或一次性完成后为空。数据库检查约束兜底。
- `trigger_occurrence` 以 `(trigger_id, scheduled_for)` 唯一；同一触发器同一触发时刻最多一条事实。`timezone` 是产生事实时的时区快照，供后续宏渲染，不随后续触发器配置修改。
- 删除触发器级联删除其触发事实；仍有 `trigger_task` 绑定时不能删除（引用类型 `predefined_task`）。绑定表由 `CMP-predefined-task` 写，本组件只通过引用读取端口查询。停用不删除已产生的触发事实。
- 触发事实的 `processed_at` 由预定义任务组件经 `markOccurrenceProcessed` 标记；本组件不清理已消费记录。

## 3 公共契约

```ts
type DayOfWeek = 1 | 2 | 3 | 4 | 5 | 6 | 7;

type TimerRecurrence =
  | { kind: "once"; date: string; time: string }
  | { kind: "daily"; time: string }
  | { kind: "weekly"; weekdays: DayOfWeek[]; time: string }
  | { kind: "biweekly"; weekdays: DayOfWeek[]; time: string; anchorDate: string }
  | { kind: "monthly"; dayOfMonth: number; time: string };

type TimerConfig = { timezone: string; recurrence: TimerRecurrence };

type Trigger = {
  id: string;
  name: string;
  type: "timer";
  config: TimerConfig;
  enabled: boolean;
  nextFireAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

type TriggerOccurrence = {
  id: string;
  triggerId: string;
  scheduledFor: string;
  timezone: string;
  createdAt: string;
};

type TriggerService = {
  create(input: CreateTrigger, actor?: string): Promise<{ id: string; revision: number }>;
  update(id: string, revision: number, input: UpdateTrigger, actor?: string): Promise<{ id: string; revision: number }>;
  setEnabled(id: string, revision: number, enabled: boolean, actor?: string): Promise<{ id: string; revision: number }>;
  delete(id: string, revision: number): Promise<void>;
  get(id: string): Promise<Trigger>;
  list(query: TriggerQuery): Promise<Page<Trigger>>;
  listPendingOccurrences(input: { limit: number }): Promise<TriggerOccurrence[]>;
  markOccurrenceProcessed(id: string): Promise<void>;
  start(): Promise<void>;
  stop(): void;
  tick(): Promise<void>;
};
```

### 3.1 方法契约

| 方法 | 输入 | 输出 | 错误/约束 |
|---|---|---|---|
| `create` | `name`、`type`、`config`、可选 `enabled` | `{id, revision}` | 配置非法/一次性没有未来时刻 `ValidationError`；重名 `NameConflictError` |
| `update` | `id`、`revision`、可选 `name`/`config` | `{id, revision}` | 至少一个字段；版本冲突、未知资源、重名、无未来时刻 |
| `setEnabled` | `id`、`revision`、`enabled` | `{id, revision}` | 启用已过期一次性规则抛 `InvalidStateError("no_future_occurrence")` |
| `delete` | `id`、`revision` | `void` | 仍有触发器任务绑定抛 `ReferencedError`（引用类型 `predefined_task`） |
| `get` / `list` | `id` / 可选 `enabled` + 分页 | `Trigger` / `Page<Trigger>` | 未知资源 `NotFoundError`；按更新时间倒序 |
| `listPendingOccurrences` / `markOccurrenceProcessed` | 批量上限 / 触发事实 ID | 待消费事实 / `void` | 标记幂等；不更改触发器配置 |
| `start` / `stop` / `tick` | 无 | `void` | `start` 先跳过已过期触发再启动循环；后台异常交 `onError`；`tick` 单飞 |

- `revision` 只随管理写入（创建、更新、启停）递增；定时循环推进 `next_fire_at` 和一次性完成后的自动停用不递增，避免后台时间变化使人工 `If-Match` 失败。
- `references` 端口是 `kernel` 的 `PredefinedTaskReferenceReader`；本组件删除前直接查询 `active("trigger", id)`，得到绑定的预定义任务引用，不依赖预定义任务组件的内部表。
- `onError` 由组合根注入；本组件不直接调用 `console`。
- 周期计算与配置校验的具体规则见 §4；数据库约束兜底，服务层负责业务错误分类。

## 4 定时规则

- 时间按触发器的 IANA 时区解释；`time` 使用 24 小时 `HH:mm`；本地日期用 `YYYY-MM-DD`。
- `once`：在指定本地日期与时刻触发一次；时刻必须严格晚于创建/更新/启用的当前时间，否则拒绝。触发后清除 `next_fire_at` 并自动停用。
- `daily`：每天同一本地时刻；`weekly`：指定星期几（1=周一至 7=周日）；`biweekly`：以 `anchorDate` 所在周（周一为周起点）为第一个活跃周，之后每两周一个活跃周，只触发 `anchorDate` 当天及之后的匹配日；`monthly`：指定 1–31 日，当月不存在该日则跳过。
- 下一次触发严格晚于当前时间。`next_fire_at` 在创建、配置更新、启停与服务启动时按当前时间重算；已错过的周期不补。定时循环到期时创建触发事实，并把下一次推进到当前时间之后。
- 循环用 `Clock` 取当前时间；启动时先执行一次“跳过已过期”。运行期间循环延迟只处理当前到期的一次，随后不补更早周期。
- 时间计算使用 Bun 自带 Temporal 的 IANA 时区能力；不使用第三方日期库。夏令时消歧采用 Temporal 的 `compatible` 语义（不存在的本地时刻顺延，重复时刻取较早一次）。
- 触发器停用不删除已经产生的触发事实；预定义任务组件仍可消费这些事实。

## 5 依赖与边界

- 允许依赖：`platform` 的 `Db`/事务、`Clock`、`IdGenerator`、唯一/引用约束判断；`kernel` 的错误、分页与 `PredefinedTaskReferenceReader` 端口。
- 禁止依赖：`run`、`workflow`、`predefined-task`、`scheduler`、`http-gateway`；不直接读写其他组件的表。
- 组合根注入：`db`、`clock`、`ids`、`references`、`actor`、`onError`、可选 `intervalMs`；`main.ts` 在运行恢复之后启动本组件，再启动预定义任务组件。
- 数据所有权：`trigger_definition`、`trigger_occurrence` 归本组件；预定义任务与绑定由 `CMP-predefined-task` 写，不写这两张表。
- 依赖测试：`tests/architecture.test.ts` 把 `trigger` 加入领域组件白名单；只允许 `kernel`/`platform`。触发器不依赖运行或工作流，删除保护通过端口完成。

## 6 冷热路径、并发与恢复

- 本组件的全部运行路径为冷路径：HTTP 管理与定时循环均不在运行派发热路径上；不共享运行队列的锁、队列或事务。
- 定时循环单飞，按到期时间顺序取一批候选；每个触发器在事务内锁定并再次检查到期与启停，以 `(trigger_id, scheduled_for)` 唯一约束防止重复事实。
- 服务启动先跳过过期触发，再启动循环；预定义任务组件消费已产生的触发事实，不因触发器重启而丢失已产生的事实。
- 循环异常通过组合根注入的 `onError` 上报，不阻塞 HTTP 服务；管理请求不依赖后台循环成功。
- 本组件保留已消费触发事实，不实现清理；需求明确不做保留策略。

## 7 验证

- 周期与校验单测：`tests/components/trigger/recurrence.test.ts`，覆盖五种周期、时区、月末缺日、过期一次性、非法配置。
- HTTP 组件场景：`tests/components/http-gateway/predefined-task.test.ts` 的 `TC-SCH-001`、`TC-SCH-003`、`TC-SCH-004`、`TC-SCH-009` 覆盖周期、启停、一次性完成、删除保护与校验；`SCN-0314`。
- 触发执行场景：`tests/components/http-gateway/trigger-task-execution.test.ts` 的 `TC-SCH-005`～`TC-SCH-008`、`TC-SCH-010`、`TC-SCH-011` 覆盖触发事实可见行为、错过跳过与启动失败；`SCN-0315`。
- 数据库：`tests/db/schema.test.ts` 覆盖迁移 `0006` 的触发器、预定义任务、绑定与执行表。
- 单独运行：`bun test tests/components/trigger/recurrence.test.ts tests/components/http-gateway/predefined-task.test.ts tests/components/http-gateway/trigger-task-execution.test.ts`。

## 8 预算与运行

- 状态：`active`（2026-12-26 模型修订）。
- 预算上限：源码 + 规格 + 测试 ≤120k token。
- 运行形态：同一 Bun 进程、PostgreSQL；无新增进程、无第三方日期库。
- 迁移：`0006_predefined_tasks.sql`；本特性未通过人工验收，直接重写，不保留旧计划任务表。

## 9 待定

- 触发事实清理/保留周期：需求明确不做，后续另有数据增长需求时再立。
- 触发器类型扩展：只实现 timer；后续类型沿用 `type` + `config`，需要新的类型校验/触发逻辑。数据库 type 列已不再硬编码为 timer。
- 触发事实与预定义任务的消费包装、跨实例租约：当前单进程 + 唯一约束；若多实例并跑需要另立分布式消费设计。
