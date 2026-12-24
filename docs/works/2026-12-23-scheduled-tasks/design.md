---
layer: works
module: global
status: active
updated: 2026-12-24
procedure: 2026-12-23-scheduled-tasks
level: P1
---

# 设计：计划任务（定时触发器驱动工作流运行）

> 需求：[`REQ-0013`](../../requirements/REQ-0013-scheduled-tasks.md)。本文件是 P1 架构规格与修改方案；2026-12-24 用户确认后已按本方案实现，最终以组件规格与代码为准。
> 关联场景：[`SCN-0314`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/trigger-and-scheduled-task-management/scenario.md)、[`SCN-0315`](../../design/scenarios/workflow-orchestration/scheduled-task-scheduling/scheduled-run-firing-and-result/scenario.md)。

## 1 目标与边界

新增两个组件：`CMP-trigger` 负责触发器定义、周期计算和触发事实；`CMP-schedule-task` 负责计划任务、宏渲染、触发消费和启动运行。定时器是第一个触发器类型；触发器和计划任务分别管理、分别暴露接口。

本设计不改变运行编排的排队、人工等待、确认、续跑、取消与结果语义，不给 `run.start` 增加幂等键，不改 client 执行面协议。计划任务不等待运行完成，也不根据上一轮运行状态作决策。

## 2 现状与问题

- `run.start` 需要 `workflowId`、`harnessId`、`workspacePath`、`intentMarkdown`，默认 `autoConfirm=false`；人工等待与同工作区多运行的排队已在 `REQ-0011` 中落地。
- 运行编排没有时间概念，现有时间相关能力是节点超时与运行超时续跑，不是“到某个时刻启动一个运行”。
- 没有计划任务、触发器、触发事实与“计划任务 → 运行”的关联记录。
- 工作流、Harness 的删除保护由 `catalog` 的定义侧引用和 `CMP-run-orchestrator` 的活跃运行引用在组合根合成；计划任务将成为新的引用来源。
- 单个 Bun 进程已有运行恢复入口 `resumePending`，尚无定时循环与跨组件的持久触发消费机制。

## 3 业务能力与变化轴

| 能力 | 触发 | 结果 | 数据 | 失败语义 | 冷/热 |
|---|---|---|---|---|---|
| 维护触发器 | 管理请求 | 触发器定义与下一次时间 | `trigger_definition` | 校验失败不写入 | 冷 |
| 计算并产生触发事实 | 定时循环 | 一条持久触发事实 | `trigger_occurrence` | 错过跳过；唯一约束防重 | 冷 |
| 维护计划任务 | 管理请求 | 任务与触发器、工作流、Harness、工作区的绑定 | `scheduled_task` | 引用不存在不写入；删除受引用保护 | 冷 |
| 消费触发事实 | 触发事实 | 每个绑定任务的触发执行记录 | `scheduled_execution` | 重复消费幂等；启动失败留记录 | 冷 |
| 启动运行 | 待启动执行记录或手动执行 | 一个 `runId` | 读取 `scheduled_execution`，调用 run | 启动失败记录错误；不等待完成 | 冷 |
| 查看执行结果 | 查询 | 触发执行记录与 `runId` | 读取 `scheduled_execution`；运行详情来自 run | 只读 | 冷 |
| 引用保护 | 删除 | 409 或删除成功 | 计划任务引用读取 | 有引用则拒绝 | 冷 |

最可能变化的三个轴：触发器类型（本期只有定时器）、周期形状与计算规则、计划任务执行目标与运行启动契约。最不能破的三个不变量：运行结果只由运行组件拥有；触发器不等待或不干预运行；触发器与计划任务通过公开契约交接、互不读写对方数据。最痛的失败：启动结果未知造成重复或脱链、服务停机错过触发、删除资产误伤引用或留下悬空任务。

## 4 候选方案与取舍

### 4.1 组件划分

| 方案 | 内容 | 结论 |
|---|---|---|
| A（采用） | 新增 `CMP-trigger` 与 `CMP-schedule-task`。触发器产出持久触发事实，计划任务消费事实并启动运行 | 触发器可以独立演进和复用；计划任务可以独立管理宏、执行记录与运行启动。用户已选择 |
| B | 只新增一个 `CMP-schedule`，内部再分聚合 | 组件更少，但触发器难以独立复用，未来给其他消费方使用时需要拆组件；用户未选 |
| C | 把触发器与计划任务并入 `CMP-run-orchestrator` | 组件数最少，但把时间规则、任务管理和运行状态机混在一起，`run` 的“单次运行”职责被扩大；否决 |

### 4.2 触发器到计划任务的交接

| 方案 | 内容 | 结论 |
|---|---|---|
| A（采用） | 触发器组件把触发事实写入数据库并对外提供待消费查询与标记已消费契约；计划任务组件轮询消费 | 一个组件崩溃后可以恢复；触发器不知道消费方，未来可增加消费方；跨组件不共享事务 |
| B | 触发器在内存中回调计划任务服务 | 无需轮询，但回调失败后没有持久恢复入口，跨重启会丢触发；除非再补持久化，等于方案 A 的子集；否决 |
| C | 触发器直接调用运行启动 | 触发器和运行耦合，计划任务只能绕开触发器；破坏“触发器不知道工作流和运行”的边界；否决 |

### 4.3 周期表达

采用结构化周期（用户已确认）：一次性、每天、每周、每两周、每月，另带 IANA 时区。拒绝 cron 与 RRULE 字符串作为内部契约：cron 难以表达每两周，RRULE 需要解析、校验与展示规则且会扩大本期的输入面。首期不提供任意规则，未知周期类型直接校验失败。

### 4.4 启动可靠性

用户在“给 `run.start` 增加启动幂等键”与“不改运行契约、接受重复风险”之间选择了后者。本设计因此：

- 自动执行先落执行记录，再启动运行；
- 执行记录遇到进程中断而处于启动中时，恢复后最多再尝试一次；
- 两次尝试仍无法确认的，标记失败并保留错误；
- 不承诺恰好一次。最坏情况是同一触发启动两次运行，或留下一条无法关联的运行；手动执行提供兜底。

被否决的替代方案是 `run.start` 接收可选启动幂等键（以执行记录 ID 为键，重复调用返回已有运行）。它能关闭崩溃窗口，但需要修改运行组件契约与表结构，本轮按用户选择不做。

### 4.5 手动执行、目标与基数

- 手动执行是计划任务上的“立即执行”，时间可以设定但只用于宏渲染；不进入计划任务侧执行记录。被否决的方案是触发器级手动触发、按历史错过时刻补跑和手动执行也留记录。
- 计划任务固定保存 `harnessId` 与 `workspacePath`；目录路径宏取工作区路径。被否决的方案是只在任务上保存路径再按实例绑定推导 Harness（同一路径可能有多个 client 绑定），或触发时再选执行目标。
- 一个触发器绑定多个计划任务，一个计划任务只绑定一个触发器。多对多关系会扩大删除、启停和去重语义，本期不做。

### 4.6 管理约定

按现有管理资源约定补名称与修订号：触发器与计划任务都有唯一名称、`revision` 与 `If-Match`；启停单独操作；列表分页。搜索词 `q` 本期不加（需求明确不考虑快找）。这些默认随 2026-12-24 的 P1 确认落地；实现中另加后台循环 `onError` 注入与公开 `tick()` 供测试和恢复使用，组件规格已登记。

## 5 组件、依赖与数据

| 组件 | 状态 | 本次职责 | 拥有的数据 |
|---|---|---|---|
| `CMP-trigger` | planned | 触发器聚合；周期校验与下一次时间；定时循环；触发事实；引用检查 | `trigger_definition`、`trigger_occurrence` |
| `CMP-schedule-task` | planned | 计划任务聚合；宏渲染；触发消费；执行记录；启动运行；手动执行；引用读取 | `scheduled_task`、`scheduled_execution` |
| `CMP-kernel` | 修改 | 引用类型增加 `scheduled_task`；新增计划任务引用读取端口 | 无 |
| `CMP-http-gateway` | 修改 | 计划任务与触发器端点、DTO、OpenAPI、错误映射 | 无 |
| `CMP-platform` | 修改 | 迁移执行；无业务规则 | 无新增业务数据 |
| `CMP-run-orchestrator` | 不变 | 被调用 `start`；继续拥有运行、排队、人工等待与结果 | `workflow_run`、`run_node` 等不变 |
| `CMP-workflow`、`CMP-harness` | 不变 | 提供存在性读与删除；删除保护组合加入计划任务引用 | 不变 |

`CMP-trigger` 依赖 `platform`、`kernel` 与 `ScheduledTaskReferenceReader` 端口；不知道计划任务、工作流、运行或执行面。`CMP-schedule-task` 依赖 `trigger`、`run`、`workflow`（读）、`harness`（读）、`platform` 与 `kernel`；它实现计划任务引用读取端口，供触发器删除和组合根引用检查使用。`http-gateway` 依赖 `trigger` 与 `schedule-task`。组合根负责创建实例、注入引用读取器、启动循环；`run` 不依赖任何新组件。

禁止的边：`trigger` 读写 `scheduled_task` / `scheduled_execution` / `workflow` / `workflow_run`；`schedule-task` 读写 `trigger_definition` / `trigger_occurrence` / `workflow_run`；`run` 依赖 `trigger` 或 `schedule-task`；`scheduler` 依赖新组件；`http-gateway` 直连表或存储。触发器不属于既有 `ReferenceOwner`，因此触发器服务不使用 `guard.check`；它通过 `ScheduledTaskReferenceReader` 直接取得计划任务引用，使用既有 `ReferencedError` 返回同一错误形状。

### 5.1 数据所有权

| 表 | 所有者 | 关键字段与约束 | 说明 |
|---|---|---|---|
| `trigger_definition` | `CMP-trigger` | `id`、`name`（唯一）、`type`、`config`、`enabled`、`next_fire_at`、`revision`、审计字段 | `type='timer'`；`config` 保存时区与结构化周期；`next_fire_at` 为服务端计算，只在启用且未完成时非空 |
| `trigger_occurrence` | `CMP-trigger` | `id`、`trigger_id`（级联删除）、`scheduled_for`、`timezone`、`created_at`、`processed_at` | 唯一 `(trigger_id, scheduled_for)`；`timezone` 是触发时刻的快照，供宏渲染 |
| `scheduled_task` | `CMP-schedule-task` | `id`、`name`（唯一）、`trigger_id`、`workflow_id`、`harness_id`、`workspace_path`、`intent_template`、`enabled`、`revision`、审计字段 | 三个外部引用使用数据库外键（限制删除）；名称与触发器名称各自唯一，比较不区分大小写 |
| `scheduled_execution` | `CMP-schedule-task` | `id`、`task_id`（级联删除）、`trigger_id`、`trigger_occurrence_id`、`scheduled_for`、`workflow_id`、`harness_id`、`workspace_path`、`intent_markdown`、`state`、`attempts`、`run_id`、`error`、时间字段 | 唯一 `(task_id, trigger_occurrence_id)`；`trigger_occurrence_id` 与 `run_id` 是 opaque 关联，不建外键；`workflow_id`、`harness_id`、`workspace_path`、`intent_markdown` 是启动请求快照 |

- `trigger_occurrence` 的已消费记录本期不清理（需求非目标）。`scheduled_execution` 随计划任务删除；已启动的运行不随计划任务或触发器删除而取消。
- 计划任务引用工作流或 Harness 时，删除工作流或 Harness 返回引用；停用的计划任务也算引用。触发器删除同样检查绑定的计划任务，停用任务也算。
- 引用类型新增 `scheduled_task`；引用读取返回任务 ID 与名称。触发器删除、工作流删除、Harness 删除都通过同一个引用读取端口获得计划任务引用。
- `run` 仍是运行状态、结果与人工答复的唯一权威。`scheduled_execution` 只保存启动请求与启动状态，不保存运行结果、不参与运行状态机。

### 5.2 计划任务引用端口

在 `CMP-kernel` 定义并由 `CMP-schedule-task` 实现：

```ts
type ScheduledTaskReferenceOwner = "workflow" | "harness" | "trigger";

type ScheduledTaskReferenceReader = {
  active(owner: ScheduledTaskReferenceOwner, id: string): Promise<Reference[]>;
};
```

组合根的 `ReferenceGuard` 在检查 `workflow` / `harness` 时合并该读取器的结果；触发器服务删除前直接调用 `active("trigger", id)`。返回的引用类型为 `scheduled_task`。不修改 `ReferenceOwner` 的闭集，不把触发器塞进 catalog 的定义侧引用。

## 6 接口与契约

### 6.1 触发器服务

- `create({ name, type, config, enabled? })`：校验并计算下一次触发时间；创建返回 `{ id, revision }`。
- `get(id)`、`list({ enabled?, limit, offset })`：列表返回触发器摘要。
- `update(id, revision, input)`：部分更新名称或配置；配置变化后按当前时间重算下一次时间；必须带 `If-Match`。
- `setEnabled(id, revision, enabled)`：停用清空下一次时间；启用按当前时间重算；一次性触发器没有未来时刻时返回 `InvalidStateError`。
- `delete(id, revision)`：先取计划任务引用；有引用返回 `ReferencedError`，否则删除并级联触发事实。
- `start()` / `stop()`：进程生命周期；`start` 先执行启动跳过，再启动定时循环。
- `listPendingOccurrences({ limit })`、`markOccurrenceProcessed(id)`：供计划任务组件消费触发事实；重复标记幂等。

不变量：触发器不知道计划任务、工作流与运行；每条触发事实关联一个已出现的时间；`next_fire_at` 与触发事实的推进在同一事务完成；触发器停用不删除已产生的触发事实。

### 6.2 计划任务服务

- `create({ name, triggerId, workflowId, harnessId, workspacePath, intentTemplate, enabled? })`：校验引用存在、路径为绝对路径、模板不超过 256 KiB；创建返回 `{ id, revision }`。
- `get(id)`、`list({ triggerId?, workflowId?, enabled?, limit, offset })`：列表不返回完整 intent 模板；详情返回模板。
- `update(id, revision, input)`：部分更新名称、触发器、工作流、Harness、工作区路径、intent 模板；必须带 `If-Match`。
- `setEnabled(id, revision, enabled)`：只影响之后的触发消费，不影响已产生的执行记录和已启动的运行。
- `delete(id, revision)`：删除计划任务并级联执行记录；不取消已启动的运行。
- `execute(id, { macroTime? })`：手动立即启动；按当前任务配置渲染；不写执行记录；允许任务或触发器停用；返回 `{ runId }`。
- `listExecutions({ taskId, limit, offset })`：返回该任务自动触发产生的执行记录与 `runId`。
- `start()` / `stop()`：启动触发事实消费与待启动执行处理的循环。

不变量：任务只绑定一个触发器；同一 `(task_id, trigger_occurrence_id)` 最多一条执行记录；`autoConfirm` 固定为 false；手动执行不产生 `scheduled_execution`；运行结果只读 run。

### 6.3 HTTP 端点

新增 `API-71`～`API-84`，业务端点总数由 76 增至 90；DTO、字段与错误映射以 `CMP-http-gateway` 规格为准。

| ID | 方法 | 路径 | 用途 |
|---|---|---|---|
| `API-71` | POST | `/triggers` | 创建定时触发器 |
| `API-72` | GET | `/triggers` | 触发器列表，可按启停过滤，分页 |
| `API-73` | GET | `/triggers/{id}` | 触发器详情 |
| `API-74` | PATCH | `/triggers/{id}` | 更新名称或周期配置，需 `If-Match` |
| `API-75` | PATCH | `/triggers/{id}/enabled` | 启停触发器，需 `If-Match` |
| `API-76` | DELETE | `/triggers/{id}` | 删除触发器，需 `If-Match`；有任务引用返回 409 |
| `API-77` | POST | `/scheduled-tasks` | 创建计划任务 |
| `API-78` | GET | `/scheduled-tasks` | 计划任务列表，可按触发器、工作流、启停过滤，分页 |
| `API-79` | GET | `/scheduled-tasks/{id}` | 计划任务详情（含 intent 模板） |
| `API-80` | PATCH | `/scheduled-tasks/{id}` | 更新计划任务，需 `If-Match` |
| `API-81` | PATCH | `/scheduled-tasks/{id}/enabled` | 启停计划任务，需 `If-Match` |
| `API-82` | DELETE | `/scheduled-tasks/{id}` | 删除计划任务，需 `If-Match` |
| `API-83` | POST | `/scheduled-tasks/{id}/execute` | 手动立即执行；可选宏时间；返回 `runId` |
| `API-84` | GET | `/scheduled-tasks/{id}/executions` | 自动触发执行记录列表，分页，返回 `runId` |

`API-83` 成功为 201 `{ runId }` 与运行 Location；不要求 `If-Match`。`API-84` 只返回自动触发记录，不返回手动执行。执行记录详情不在本端点返回运行结果，调用方用 `runId` 走 `API-43`。

### 6.4 DTO 与宏

触发器：

```ts
type TimerRecurrence =
  | { kind: "once"; date: string; time: string }       // YYYY-MM-DD, HH:mm
  | { kind: "daily"; time: string }
  | { kind: "weekly"; weekdays: number[]; time: string } // 1=周一…7=周日
  | { kind: "biweekly"; weekdays: number[]; time: string; anchorDate: string }
  | { kind: "monthly"; dayOfMonth: number; time: string }; // 1–31

type TriggerView = {
  id: string;
  name: string;
  type: "timer";
  config: { timezone: string; recurrence: TimerRecurrence };
  enabled: boolean;
  nextFireAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
};
```

计划任务：

```ts
type ScheduledTaskSummary = {
  id: string;
  name: string;
  triggerId: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  enabled: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

type ScheduledTaskView = ScheduledTaskSummary & { intentTemplate: string };
```

执行记录：

```ts
type ScheduledExecutionView = {
  id: string;
  taskId: string;
  triggerId: string;
  scheduledFor: string;
  state: "pending" | "starting" | "started" | "failed";
  attempts: number;
  runId: string | null;
  error: { code: string; message: string } | null;
  createdAt: string;
  startedAt: string | null;
};
```

宏在服务端按下列规则替换，只替换白名单：

| 宏 | 自动触发取值 | 手动执行取值 |
|---|---|---|
| `{{date}}` | 预定触发时刻在触发器时区的 `YYYY-MM-DD` | 传入宏时间或当前时间在触发器时区的 `YYYY-MM-DD` |
| `{{time}}` | 同一时区的 `HH:mm:ss` | 同上 |
| `{{datetime}}` | 同一时区的 RFC 3339 时间（带偏移） | 同上 |
| `{{workspacePath}}` | 任务的绝对工作区路径 | 任务的绝对工作区路径 |

未识别的 `{{...}}` 原样保留；不做嵌套、条件、格式化参数或表达式求值。自动触发必须使用触发事实里的时区快照，不能读取之后被修改的触发器时区。

### 6.5 错误与并发

- 缺 `If-Match`：428 `precondition_required`；格式错误：400；版本不匹配：409 `revision_conflict`；名称大小写不敏感重复：409 `name_conflict`。
- 非法周期、时区、日期、时间、路径、模板长度：400 `validation_error`。未知触发器、工作流、Harness、计划任务：404；未知字段：400。
- 删除有引用的触发器、工作流或 Harness：409 `referenced`，含 `scheduled_task` 引用。计划任务或触发器停用不解除引用。
- 启用已过去的一次性触发器等无未来时刻：409 `invalid_state`，不改变启停状态。
- 自动启动失败：写入 `scheduled_execution.error`，不抛给 HTTP 调用方；手动执行失败按 `run.start` 的既有错误返回 HTTP。
- `trigger` 与 `scheduled_task` 的更新/删除/启停均以 `revision` 做乐观并发控制；列表分页沿用现有 `Page` 约定。

## 7 时间规则

- 时间按触发器的 IANA 时区解释；每天的 `time`、每周/每两周的 `weekdays`、每月的 `dayOfMonth` 都是该时区的本地时刻。周期只有一个日期字段时，按本地日期计算。
- 每周的 `weekdays` 非空且不重复；每两周的 `anchorDate` 所在周（周一为一周起点）为第一个活跃周，之后每两周一个活跃周，只取 `anchorDate` 当天及之后的匹配日。每月 `dayOfMonth` 在当月不存在时跳过，不顺延到月末。
- `next_fire_at` 只在启用且还有未来时刻时存在。下一次触发严格晚于当前时间；一次性触发执行后没有下一次，触发器转为停用。停用清空 `next_fire_at`；启用、修改周期、服务启动都按当前时间重算，错过的时刻不产生触发事实。
- 定时循环用 `Clock` 取当前时间，按“启用且 `next_fire_at <= now`”取到期触发器；在事务内写入 `trigger_occurrence`（按 `(trigger_id, scheduled_for)` 唯一）并把 `next_fire_at` 推进到当前时间之后。循环延迟期间更晚的周期不补；启动时已经过期的触发不补。
- 触发事实保存 `scheduled_for` 与触发时区快照。宏渲染和触发执行记录使用这两个快照，不读取之后可能变化的触发器配置。
- 时间计算使用 Bun 自带 Temporal 的 IANA 时区能力，不引入第三方日期库；本地时刻不存在时按 compatible 语义顺延，重复时取较早一次。

## 8 触发消费、运行启动与失败

### 8.1 触发事实消费

1. `CMP-schedule-task` 的消费者按 `created_at` 顺序读取待消费触发事实。
2. 对每条事实，取该触发器绑定且启用的计划任务；为每个任务插入一条 `scheduled_execution`，记录触发时刻、请求快照和 `state=pending`。唯一 `(task_id, trigger_occurrence_id)` 使重复读取不重复建档。
3. 所有任务处理完后把触发事实标记为已消费；没有绑定任务也标记。中途崩溃在恢复后重试，已建档的任务跳过。
4. 消费以消费时的任务绑定和启停为准：触发事实产生后、消费前对任务的修改会影响本次选择。消费者不启动运行，也不等待运行。

### 8.2 执行记录状态机

```text
pending ──claim──▶ starting ──run.start 返回──▶ started
                      │
                      ├─ run.start 报错 ──▶ failed
                      └─ 进程中断后恢复：
                           attempts < 2 → 再尝试一次
                           attempts ≥ 2 → failed(start_unknown)
```

- 启动前把状态从 `pending` 改为 `starting` 并递增 `attempts`，**先提交再调用 run.start**。`run.start` 成功写 `started` 与 `runId`；失败写 `failed` 与错误。
- 恢复时只对 `starting` 且 `attempts < 2` 的记录再尝试一次。`attempts` 达 2 仍停在 `starting` 的记录标记 `failed`，错误码 `start_unknown`。
- 执行记录持有请求快照（工作流、Harness、工作区路径、渲染后的 intent），重启后按快照启动，不重新读取可能已修改的任务。手动执行不建立记录，因此没有这条恢复路径。
- 本次选择不检查上一轮运行状态；并发或人工等待中的运行不会阻止新运行创建。运行组件仍负责工作区执行位、`queued`、`waiting_confirm`、`waiting_resume` 与 `done`。
- `autoConfirm` 固定 false；任务停用只阻止之后的触发消费，不阻止已建档执行启动；触发器停用只阻止产生新事实，已产生事实继续被消费。

### 8.3 手动执行与结果

- 手动执行按当前任务配置、触发器当前时区与宏时间渲染，直接调用 `run.start(autoConfirm=false)`，返回 `runId`，不写执行记录，也不写触发事实。
- 手动执行不在计划任务侧产生“这次是手动触发”的记录；其结果通过运行列表或 `runId` 查看。需求明确不保存这类记录。
- `API-84` 只按计划任务返回自动执行记录；需要运行状态和最终结果时读取 run。计划任务列表不复制运行结果，避免两份状态。

## 9 删除保护、并发与恢复

- 计划任务引用工作流和 Harness；计划任务引用触发器。组合根的 `ReferenceGuard` 在检查 workflow/harness 时追加计划任务引用。触发器服务删除前调用计划任务引用读取器。引用检查在写入事务前完成，数据库外键在并发竞态时兜底；冲突返回既有 409 语义。
- 删除计划任务不取消其已经启动的运行；删除触发器只允许在没有任何绑定任务时进行。已经启动的运行继续由运行编排拥有。
- 删除计划任务会级联删除它的触发执行记录；已经启动的运行的归档、日志和结果不依赖计划任务。
- 服务启动顺序：加载配置与数据库 → 运行编排恢复 → `CMP-trigger.start()`（跳过已过期触发并启动定时循环）→ `CMP-schedule-task.start()`（消费遗留触发事实并恢复待启动执行）。已产生的触发事实与执行记录不因服务重启丢失。
- 触发器定时循环、触发事实消费、待启动执行处理各自独立运行，不与运行队列共享锁、事务或连接池语义。定时循环只写触发器数据；消费者只写计划任务数据；启动器只通过 `run.start` 进入运行组件。
- 进程内单飞定时循环；多实例重复时由触发事实与执行记录的数据库唯一约束兜底。启动中记录恢复可能产生重复运行，这是第 4.4 节接受的风险。

## 10 验证计划

| 范围 | 验证 |
|---|---|
| 触发器 | 五种周期的下一次时间；时区、周末/每两周锚点、月内缺日；启停与修改后的跳过；一次性完成；触发事实唯一；启动跳过；删除引用检查 |
| 计划任务 | 绑定与去重；引用存在性；路径与模板校验；名称与修订；启用/停用；手动执行；宏渲染（含时区与未识别宏原样保留） |
| 触发执行 | 触发事实消费、重复消费不重复建档；每个启用任务各一条记录；启动成功/失败；崩溃恢复最多再试一次；失败后手动兜底 |
| 运行衔接 | 每次触发新建 run；`autoConfirm=false`；人工等待释放执行位；上一轮 run 未结束不影响下一次；不同工作区并行 |
| HTTP | `API-71`～`API-84` 的请求/响应、`If-Match`、错误码、分页、200/201/204、OpenAPI 与端点计数 90 |
| 架构 | 新组件依赖白名单；无反向依赖、无跨组件表读写；引用读取器唯一实现；架构测试覆盖 |
| 迁移与既有行为 | 新表、外键与唯一索引；工作流/Harness 既有删除路径在有/无计划任务引用时都正确；现有运行场景不回归 |

场景测试：`SCN-0314` 的 `TC-SCH-001`～`TC-SCH-004` 与 `SCN-0315` 的 `TC-SCH-005`～`TC-SCH-008` 按场景卡执行；补充用例见两卡。实现完成后补 `entries`、`docs`、`tests` 并转 `verified`。交付前执行 `bun run check`、`bun run quality:report`（需要门禁时 `bun run quality:gate`），并重启服务验证 `/healthz` 与 `/openapi.yaml` 已含新端点。

## 11 决策、待定与确认

已记录的决策：

| 日期 | 决策 |
|---|---|
| 2026-12-23 | 拆成 `CMP-trigger` 与 `CMP-schedule-task`，触发器产出持久触发事实，计划任务消费 |
| 2026-12-23 | 计划任务固定 `harnessId` 与 `workspacePath`；一个触发器绑定多个计划任务，一个任务只绑定一个触发器 |
| 2026-12-23 | 结构化周期：一次性、每天、每周、每两周、每月，带 IANA 时区；每月缺日跳过 |
| 2026-12-23 | 停机错过不自动补；手动执行立即运行，可选时间只用于宏，不写执行记录 |
| 2026-12-23 | 每次触发新建运行，不根据上一轮运行状态跳过；人工等待由现有运行编排处理 |
| 2026-12-23 | 计划任务固定 `autoConfirm=false`，不提供自动确认开关 |
| 2026-12-23 | 宏只支持 `{{date}}`、`{{time}}`、`{{datetime}}`、`{{workspacePath}}` |
| 2026-12-23 | 不给 `run.start` 增加幂等键，接受崩溃窗口的重复/脱链风险；执行记录最多重试一次 |
| 2026-12-23 | 工作流、Harness、触发器存在计划任务引用时禁止删除；停用不解除引用 |
| 2026-12-23 | 删除计划任务不取消已启动的运行 |

确认：2026-12-24 用户确认按本方案实现，组件名、公开契约、表结构与失败语义按本文件落地；最终结果见 [`result.md`](result.md)。以下事项不在本轮范围内，记录为后续方向：`run.start` 启动幂等键、计划任务执行历史的保留与清理、运行结果在计划任务列表直接展示、`q` 搜索、触发器级手动触发与更多触发器类型。

风险见 [`docs/plan/risks.md`](../../plan/risks.md) 的 `R-008`；本次不把“无 `run.start` 幂等键”写成可保证恰好一次。

## 12 分级

**P1**：新增两个组件并将它们加入组件依赖图；新增跨组件触发事实契约、`scheduled_task` 引用类型和计划任务引用读取端口；新增四张表、对外 REST 端点与计划任务到运行启动的编排。按 `arch-design-spec`，须在模块切分与契约确认后冻结，再编码；本工序按用户确认完成实现与验证。
