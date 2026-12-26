---
layer: design
module: predefined-task
status: active
component: CMP-predefined-task
updated: 2026-12-26
---

# `CMP-predefined-task` 组件规格

> 范围：可复用预定义任务、触发器任务绑定和它们的自动执行记录。负责“触发时执行哪个已定义任务、如何启动运行”，不负责触发器周期、运行状态与人工等待。
> 不包含：触发器定义、定时循环与触发事实（[`CMP-trigger`](../trigger/spec.md)）、运行编排与结果（[`CMP-run-orchestrator`](../run-orchestrator/spec.md)）、工作流与 Harness 定义、HTTP 传输（[`CMP-http-gateway`](../http-gateway/spec.md)）、UI。
>
> 2026-12-26 模型修订：原“计划任务”只是任务定义，已改名“预定义任务”；原 `scheduled_task` 的触发器绑定拆为触发器内的 `trigger_task`。本特性未通过人工验收，直接重写迁移 `0006`，不提供兼容迁移。

## 1 主目标

维护两类数据：可跨触发器复用的**预定义任务**（工作流、Harness、工作区路径与 intent 模板），以及**触发器任务绑定**（把预定义任务绑定到某个触发器，只保存引用与启停）。出现触发事实时，为触发器内每个启用的绑定建立触发执行记录并调用 `run.start`。本组件是 `predefined_task`、`trigger_task`、`trigger_execution` 三张表的唯一写入口。

**不负责**：

- 触发器定义、周期计算、下一次时间、触发事实与触发类型扩展（`CMP-trigger`）；
- 运行排队、节点推进、人工确认、续跑、取消与最终结果（`CMP-run-orchestrator`）；
- 工作流图、专家与 Skill 装配、Harness 生命周期；
- 调度器任务派发与 client 执行；
- 自动补跑、自动确认、任务绑定字段覆盖或运行结果副本。

## 2 拥有的数据

迁移 [`0006_predefined_tasks.sql`](../../../../db/migrations/0006_predefined_tasks.sql) 中三张表归本组件：

| 表 | 关键字段与约束 |
|---|---|
| `predefined_task` | `id`、`name`（小写唯一）、`workflow_id`、`harness_id`、`workspace_path`、`intent_template`、`revision`、审计；两个外部引用外键限制删除 |
| `trigger_task` | `id`、`trigger_id`、`predefined_task_id`、`enabled`、`revision`、审计；`(trigger_id, predefined_task_id)` 唯一，两个 FK 为限制删除 |
| `trigger_execution` | 绑定/触发器/预定义任务与触发事实 ID、预定时间、工作流/Harness/工作区/intent 快照、状态、尝试次数、`run_id`、错误、时间字段；`trigger_task_id` 级联删除 |

规则：

- 预定义任务只保存任务定义，不保存 `triggerId` 或 `enabled`；名称 1–80 字、大小写不敏感唯一，模板不能为空且不超过 262144 字节。
- 一个预定义任务可被多个触发器绑定；一个触发器可绑定多个预定义任务。绑定项只保存引用、`enabled`、修订号与审计，不覆盖任务字段。
- 同一触发器内同一预定义任务只能出现一次绑定。绑定停用只停止之后为它新建执行记录，不取消已启动运行；绑定停用不解除引用。
- 删除触发器绑定会级联删除该绑定的自动执行记录，不删除预定义任务或已启动运行；删除预定义任务前必须没有绑定；仍有绑定时返回 `ReferencedError`（引用类型 `trigger`）。删除触发器前同样必须没有绑定（引用类型 `predefined_task`）。
- 预定义任务更新不修改已有绑定、不递增绑定 revision；之后处理的触发事实使用新定义，已经建好的执行记录保留原快照。
- `trigger_execution.state` 闭集：`pending` / `starting` / `started` / `failed`；`attempts` 0–2。`started` 只表示运行已创建，运行状态与结果仍从 run 读取。
- 自动执行记录以 `(trigger_task_id, trigger_occurrence_id)` 唯一。执行记录另外保存的 `trigger_id`、`predefined_task_id`、`trigger_occurrence_id` 与 `run_id` 是不建外键的关联；生命周期由 `trigger_task_id` 的级联约束负责。快照字段不随后续任务修改改变。

## 3 公共契约

```ts
type PredefinedTask = {
  id: string;
  name: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentTemplate: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

type TriggerTask = {
  id: string;
  triggerId: string;
  predefinedTaskId: string;
  enabled: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

type TriggerExecution = {
  id: string;
  triggerTaskId: string;
  triggerId: string;
  predefinedTaskId: string;
  scheduledFor: string;
  state: "pending" | "starting" | "started" | "failed";
  attempts: number;
  runId: string | null;
  error: { code: string; message: string } | null;
  createdAt: string;
  startedAt: string | null;
};

type PredefinedTaskService = {
  createPredefinedTask(input: CreatePredefinedTask, actor?: string): Promise<{ id: string; revision: number }>;
  updatePredefinedTask(id: string, revision: number, input: UpdatePredefinedTask, actor?: string): Promise<{ id: string; revision: number }>;
  deletePredefinedTask(id: string, revision: number): Promise<void>;
  getPredefinedTask(id: string): Promise<PredefinedTask>;
  listPredefinedTasks(query: PredefinedTaskQuery): Promise<Page<PredefinedTaskSummary>>;
  listTriggerTasks(query: TriggerTaskQuery): Promise<Page<TriggerTask>>;
  createTriggerTask(triggerId: string, input: CreateTriggerTask, actor?: string): Promise<{ id: string; revision: number }>;
  setTriggerTaskEnabled(id: string, revision: number, enabled: boolean, actor?: string): Promise<{ id: string; revision: number }>;
  deleteTriggerTask(id: string, revision: number): Promise<void>;
  executeTriggerTask(id: string, input: { macroTime?: string } | undefined, actor?: string): Promise<{ runId: string }>;
  listTriggerExecutions(input: { triggerTaskId: string; page: PageQuery }): Promise<Page<TriggerExecution>>;
  start(): Promise<void>;
  stop(): void;
  tick(): Promise<void>;
};
```

### 3.1 方法契约

| 方法 | 输入 | 输出 | 错误/约束 |
|---|---|---|---|
| `createPredefinedTask` | 名称、工作流、Harness、工作区路径、intent 模板 | `{id, revision}` | 名称冲突 409；目标不存在 404；字段非法 400 |
| `updatePredefinedTask` | `id`、`revision`、至少一个定义字段 | `{id, revision}` | `If-Match` 语义；重名/旧版本冲突 |
| `deletePredefinedTask` | `id`、`revision` | `void` | 仍有触发器任务绑定时 `ReferencedError`（`type=trigger`） |
| `getPredefinedTask` / `listPredefinedTasks` | `id` / `workflowId?`、`harnessId?`、分页 | `PredefinedTask` / `Page<PredefinedTaskSummary>` | 列表不返回模板；按更新时间倒序 |
| `listTriggerTasks` | `triggerId`、分页 | `Page<TriggerTask>` | 触发器不存在 404；含停用绑定 |
| `createTriggerTask` | `triggerId`、`predefinedTaskId`、可选 `enabled` | `{id, revision}` | 目标不存在 404；同一触发器重复绑定 400；默认启用 |
| `setTriggerTaskEnabled` | 绑定 `id`、`revision`、`enabled` | `{id, revision}` | 启停只影响后续处理；停用不取消运行 |
| `deleteTriggerTask` | 绑定 `id`、`revision` | `void` | 级联删该绑定的自动执行记录；不删任务或运行 |
| `executeTriggerTask` | 绑定 `id`、可选 `macroTime` | `{runId}` | 立即启动；不写记录；任务/触发器停用也可执行；沿用 `run.start` 错误 |
| `listTriggerExecutions` | 绑定 `id`、分页 | `Page<TriggerExecution>` | 按预定触发时间倒序；无状态过滤 |
| `start` / `stop` / `tick` | 无 | `void` | `tick` 单飞；后台异常交 `onError`；启动时扫遗留记录 |

- 组件同时导出 `createPredefinedTaskReferenceReader({db})`，实现 kernel 的 `PredefinedTaskReferenceReader`：`workflow`/`harness` 返回引用它的预定义任务，`trigger` 返回该触发器绑定的预定义任务（含停用绑定）。
- 预定义任务删除的引用由本组件直接检查：仍被绑定时以 `type=trigger` 返回引用。`trigger` 与 workflow/Harness 的删除保护通过上述端口。
- 待定：是否提供预定义任务的绑定/触发器反查接口、是否在列表中返回绑定数与最近执行；本期没有这些字段或接口。

## 4 触发消费与运行启动

触发事实消费与运行启动分为两个阶段，均在 `tick()` 中推进：

1. **消费**：读取待消费触发事实，查询该触发器 `enabled` 的触发任务绑定，为每个绑定建立 `trigger_execution`（`pending`），渲染模板并保存工作流、Harness、工作区与 intent 快照；随后把触发事实标记为已消费。没有绑定也标记。唯一 `(trigger_task_id, trigger_occurrence_id)` 使重复消费幂等。
2. **启动**：读取 `pending` 与 `starting` 记录。`pending` 记录抢占为 `starting` 并把 `attempts` 加 1；`starting` 且 `attempts < 2` 的记录恢复后重试一次；`starting` 且 `attempts >= 2` 的记录记失败 `start_unknown`。启动调用 `run.start({autoConfirm:false})`；成功写 `started` 与 `runId`，失败写 `failed` 与错误。
3. **状态机**：

```text
pending ──claim──▶ starting ──run.start 返回──▶ started
                      ├─ run.start 报错 ──▶ failed
                      └─ 恢复：attempts < 2 再试一次
                               attempts >= 2 → failed(start_unknown)
```

- 先提交 `starting` 再调用 run.start；每次 tick 单飞，只有进程崩溃会留下被恢复的 `starting`。最多两次尝试，不承诺恰好一次；`run.start` 无幂等键，崩溃窗口可能重复创建或留下脱链运行，见风险 `R-008`。
- 本次触发不检查上一轮运行状态，也不等待运行完成；同一工作区的排队与人工等待由 `CMP-run-orchestrator` 处理。
- 自动触发固定 `autoConfirm=false`；运行进入 `waiting_confirm` / `waiting_resume` 时释放工作区执行位，不阻塞下一次触发。
- 模板宏只替换 `{{date}}`、`{{time}}`、`{{datetime}}`、`{{workspacePath}}`；自动触发使用触发事实的 `scheduledFor` 与 `timezone` 快照，手动执行使用 `macroTime` 或当前时间与触发器当前时区；其他 `{{...}}` 原样保留。
- 执行记录的 `state=started` 不等价于运行完成；查看最终结果必须按 `runId` 读取运行详情。手动执行不建档，因此没有对应的执行记录。
- 触发器类型扩展点：预定义任务与绑定不包含 timer 专属字段；`trigger_task` 只引用 `trigger_id`。现有自动启动使用触发事实的时区；未来触发器需给出自己的触发事实/时区上下文并复用本组件的绑定与执行接口。

## 5 依赖与边界

- 允许依赖：`trigger`（读取触发器配置、列待消费事实、标记已消费）、`run`（只调用 `start`）、`workflow`（校验存在）、`harness`（校验存在）、`platform`、`kernel`。
- 禁止依赖：`scheduler`、`instance`、`http-gateway`、`catalog`；不读写其他组件的表。触发器配置用于手动执行时区，绑定/任务表不保存其副本。
- 组合根注入：`db`、`clock`、`ids`、`actor`、`trigger`、`run`、`workflowRead`、`harnessRead`、`onError`、可选 `intervalMs`。`main.ts` 启动触发器后再启动本组件；停止时一并清理循环。
- 数据所有权：`predefined_task`、`trigger_task`、`trigger_execution` 归本组件。触发器归 `trigger_definition`/`trigger_occurrence`；引用读取端口由本组件实现。
- 依赖测试：`tests/architecture.test.ts` 允许本组件额外依赖 `trigger`/`run`/`workflow`/`harness`；无跨组件 store 导入，无循环依赖。
- 删除测试：删掉本组件，定时触发无法转成工作流运行，预定义任务、绑定与执行记录消失；运行编排本身不依赖本组件。

## 6 冷热路径、并发与恢复

- 本组件全部路径为冷路径：HTTP 管理与后台消费/启动均不参与运行节点的派发热路径，不与运行队列共享锁、连接池或事务。
- 触发消费与启动线程由 `tick()` 串行执行；后台循环与手动 `tick()` 共用进程内单飞，重启后扫描遗留 `starting`。
- 消费阶段只写本组件执行记录并调用 trigger 的公开消费契约；启动阶段只通过 `run.start` 进入运行组件，不读写运行表。
- 服务启动后由循环处理遗留触发事实与待启动记录；已启动运行不随任务/绑定删除取消。
- 绑定停用或绑定删除不修改既有 `started` 记录；绑定删除级联删除该绑定的记录。运行结果权威仍在 `run`。

## 7 验证

- 场景测试：`tests/components/http-gateway/trigger-task-execution.test.ts` 的 `TC-SCH-005`～`TC-SCH-008`、`TC-SCH-010`、`TC-SCH-011`（`SCN-0315`）；`tests/components/http-gateway/predefined-task.test.ts` 的 `TC-SCH-002`、`TC-SCH-003`、`TC-SCH-004`、`TC-SCH-009`（`SCN-0314`）。
- 组件行为：预定义任务/绑定 CRUD、跨触发器复用、绑定启停、手动执行、消费与启动两阶段、模板渲染、自动 `autoConfirm=false`、重试上限、失败记录。`tests/helpers/app.ts` 装配真实服务与时钟。
- 数据库：`tests/db/schema.test.ts` 覆盖三张表、唯一约束、FK 删除规则与迁移版本；`tests/components/platform/db.test.ts` 覆盖迁移跳过。
- 架构：`tests/architecture.test.ts` 覆盖允许依赖、无环、无跨组件 store 导入；`tests/helpers` 注入 `PredefinedTaskReferenceReader`。
- 单独运行：`bun test tests/components/http-gateway/predefined-task.test.ts tests/components/http-gateway/trigger-task-execution.test.ts`。

## 8 预算与运行

- 状态：`active`（2026-12-26 模型修订）。
- 预算上限：源码 + 规格 + 测试 ≤120k token。
- 运行形态：同一 Bun 进程、PostgreSQL；无新增进程、无第三方依赖。
- 迁移：`0006_predefined_tasks.sql`；本特性未通过人工验收，直接重写，不保留旧 `scheduled_task`/`scheduled_execution` 数据。

## 9 待定

- `run.start` 启动幂等键：当前按用户选择不改，接受崩溃窗口重复/脱链风险（`R-008`）。
- 预定义任务反查绑定/触发器的接口、列表绑定数与最近执行：本期不做。
- 触发事实与触发执行记录清理/保留策略：本期不做。
- 其他触发器类型：本期只有 timer；绑定与预定义任务不含 timer 专用字段，后续类型通过 `type`/`config` 扩展。
