---
layer: design
module: schedule-task
status: active
component: CMP-schedule-task
updated: 2026-12-24
---

# `CMP-schedule-task` 组件规格

> 范围：计划任务定义、宏渲染、触发事实消费、运行启动与触发执行记录。负责“触发时执行什么、如何交给运行组件”，不负责触发器周期、运行状态与人工等待。
> 不包含：触发器与定时循环（[`CMP-trigger`](../trigger/spec.md)）、运行编排与结果（[`CMP-run-orchestrator`](../run-orchestrator/spec.md)）、工作流与 Harness 定义、HTTP 传输（[`CMP-http-gateway`](../http-gateway/spec.md)）、UI。

## 1 主目标

维护计划任务：固定绑定一个触发器、一个工作流、一个 Harness、一个工作区路径和 intent 模板；消费触发事实，为每个启用任务留下触发执行记录并启动运行。它是 `scheduled_task` 与 `scheduled_execution` 两张表的唯一写入口。

**不负责**：

- 触发器定义、周期计算与触发事实（`CMP-trigger`）；
- 运行排队、节点推进、人工确认、续跑、取消与最终结果（`CMP-run-orchestrator`）；
- 工作流图、专家与 Skill 装配、Harness 生命周期；
- 调度器任务派发与 client 执行；
- 自动补跑错过触发、自动确认、计划任务侧手动执行记录或运行结果副本。

## 2 拥有的数据

迁移 [`0006_scheduled_tasks.sql`](../../../../db/migrations/0006_scheduled_tasks.sql) 中的两张表归本组件：

| 表 | 关键字段与约束 |
|---|---|
| `scheduled_task` | `id`、`name`（小写唯一）、`trigger_id`、`workflow_id`、`harness_id`、`workspace_path`、`intent_template`、`enabled`、`revision`、审计；三个外部引用为限制删除的外键 |
| `scheduled_execution` | `id`、`task_id`（级联删除）、`trigger_id`、`trigger_occurrence_id`、`scheduled_for`、`workflow_id`、`harness_id`、`workspace_path`、`intent_markdown`、`state`、`attempts`、`run_id`、`error`、时间字段 |

规则：

- 一个计划任务只绑定一个触发器；一个触发器可绑定多个计划任务。名称 1–80 字、大小写不敏感唯一；模板不超过 262144 字节且不能为空。
- 自动触发的执行记录以 `(task_id, trigger_occurrence_id)` 唯一，重复消费同一触发事实不重复建档；记录保留启动请求快照，结果不复制。
- `scheduled_execution.state` 闭集：`pending` / `starting` / `started` / `failed`；`attempts` 0–2。`started` 只表示运行已创建，运行状态与结果仍从 run 读取。
- 删除计划任务级联删除执行记录，不取消已经启动的运行、不删除工作流或 Harness。
- 停用任务只停止之后为它建档，不阻止已建档执行启动；停用任务仍算工作流、Harness、触发器引用。
- `trigger_occurrence_id` 与 `run_id` 是不建外键的 opaque 关联；执行记录里的工作流、Harness、工作区与模板是启动请求快照，不随后续任务修改改变。

## 3 公共契约

```ts
type ScheduledTask = {
  id: string;
  name: string;
  triggerId: string;
  workflowId: string;
  harnessId: string;
  workspacePath: string;
  intentTemplate: string;
  enabled: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

type ScheduledExecution = {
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

type ScheduledTaskService = {
  create(input: CreateScheduledTask, actor?: string): Promise<{ id: string; revision: number }>;
  update(id: string, revision: number, input: UpdateScheduledTask, actor?: string): Promise<{ id: string; revision: number }>;
  setEnabled(id: string, revision: number, enabled: boolean, actor?: string): Promise<{ id: string; revision: number }>;
  delete(id: string, revision: number): Promise<void>;
  get(id: string): Promise<ScheduledTask>;
  list(query: ScheduledTaskQuery): Promise<Page<ScheduledTaskSummary>>;
  execute(id: string, input: { macroTime?: string } | undefined, actor?: string): Promise<{ runId: string }>;
  listExecutions(input: { taskId: string; page: PageQuery }): Promise<Page<ScheduledExecution>>;
  start(): Promise<void>;
  stop(): void;
  tick(): Promise<void>;
};
```

- `get` 返回完整 intent 模板；`list` 返回摘要且不含模板；可按 `triggerId`、`workflowId`、启停过滤。
- `revision` 只随管理写入递增；自动触发消费与启动不改变任务修订号。
- `execute` 使用当前任务配置与触发器当前时区，立即启动运行；不写触发执行记录，不受任务或触发器停用影响；`macroTime` 只用于日期时间宏，省略时取当前时间，不延迟执行。
- `create`/`update` 校验触发器、工作流和 Harness 存在；类型只接受 timer 触发器。未知引用为 `NotFoundError`，重名为 `NameConflictError`。
- 组件同时导出 `createScheduledTaskReferenceReader({db})`，实现 kernel 的 `ScheduledTaskReferenceReader`：按 `workflow` / `harness` / `trigger` 读取绑定任务，返回 `scheduled_task` 引用。组合根用它合并删除保护；触发器删除直接使用同一读取器。
- 后台循环的异常通过注入的 `onError` 上报；本组件不直接调用 `console`。

## 4 触发消费与运行启动

触发事实消费与运行启动分为两个阶段，均在 `tick()` 中推进：

1. **消费**：读取待消费触发事实，对绑定到该触发器且启用的计划任务建立 `scheduled_execution`（`pending`）。渲染模板并保存工作流、Harness、工作区与 intent 快照；随后把触发事实标记为已消费。没有绑定任务也标记。唯一 `(task_id, trigger_occurrence_id)` 使重复消费幂等。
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
- 模板宏只替换 `{{date}}`、`{{time}}`、`{{datetime}}`、`{{workspacePath}}`；日期时间使用触发事实的 `scheduledFor` 与 `timezone` 快照；其他 `{{...}}` 原样保留；手动执行使用传入宏时间或当前时间。
- 执行记录的 `state=started` 不等价于运行完成；查看最终结果必须按 `runId` 读取运行详情。手动执行不建档，因此没有对应的执行记录。

## 5 依赖与边界

- 允许依赖：`trigger`（读取触发器配置、列待消费事实、标记已消费）、`run`（只调用 `start`）、`workflow`（创建任务时校验存在）、`harness`（创建任务时校验存在）、`platform`、`kernel`。
- 禁止依赖：`scheduler`（不直接派发任务）、`instance`（运行启动时会登记实例，本组件不直接读写实例）、`http-gateway`、`catalog`；不读写运行表、触发器或任务表以外组件的表。
- 组合根注入：`db`、`clock`、`ids`、`actor`、`trigger`、`run`、`workflowRead`、`harnessRead`、`onError`、可选 `intervalMs`。`main.ts` 启动触发器后再启动本组件；停止时一并清理循环。
- 数据所有权：`scheduled_task` 与 `scheduled_execution` 归本组件；触发器删除保护通过引用读取器，工作流/Harness 删除保护由组合根并入计划任务引用。
- 依赖测试：`tests/architecture.test.ts` 允许本组件额外依赖 `trigger`/`run`/`workflow`/`harness`；无跨组件 store 导入，无循环依赖。
- 删除测试：删掉本组件，定时触发无法转成工作流运行、计划任务与执行记录消失；运行编排本身不依赖本组件。

## 6 冷热路径、并发与恢复

- 本组件全部路径为冷路径：HTTP 管理与后台消费/启动均不参与运行节点的派发热路径，不与运行队列共享锁、连接池或事务。
- 触发消费与启动线程由 `tick()` 串行执行；后台循环与手动 `tick()` 共用进程内单飞，重启后扫描遗留 `starting`。
- 消费阶段只写本组件执行记录并调用 trigger 的公开消费契约；启动阶段只通过 `run.start` 进入运行组件，不读写运行表。
- 服务启动后由循环处理遗留触发事实与待启动记录；已经启动的运行不随任务删除取消。
- 结果权威在 `run`；执行记录与 API 只提供启动事实和 `runId`，不存储运行状态/最终结果，不参与运行队列选择。

## 7 验证

- 场景测试：`tests/components/http-gateway/schedule-execution.test.ts` 的 `TC-SCH-005`～`TC-SCH-008`、`TC-SCH-010`、`TC-SCH-011`（`SCN-0315`）；`tests/components/http-gateway/schedule.test.ts` 的 `TC-SCH-002`、`TC-SCH-003`、`TC-SCH-004`、`TC-SCH-009`（`SCN-0314`）。
- 组件行为：消费与启动两阶段、模板渲染、宏时间、自动 `autoConfirm=false`、手动不建档、重试上限与失败记录；`tests/helpers/app.ts` 装配真实服务与时钟。
- 数据库：`tests/db/schema.test.ts` 覆盖四张表、唯一约束、删除规则与迁移版本；`tests/components/platform/db.test.ts` 覆盖迁移跳过。
- 架构：`tests/architecture.test.ts` 覆盖允许依赖、无环、无跨组件 store 导入；`tests/helpers` 装配 `ScheduledTaskReferenceReader` 并用于删除保护。
- 单独运行：`bun test tests/components/http-gateway/schedule.test.ts tests/components/http-gateway/schedule-execution.test.ts`。

## 8 预算与运行

- 状态：`active`（2026-12-24 实现）。
- 预算上限：源码 + 规格 + 测试 ≤120k token。
- 运行形态：同一 Bun 进程、PostgreSQL；无新增进程、无第三方依赖。
- 迁移：`0006_scheduled_tasks.sql`；只向前。

## 9 待定

- `run.start` 启动幂等键：当前按用户选择不改，接受崩溃窗口重复/脱链风险（风险 `R-008`）。
- 执行记录与触发事实清理/保留策略：本期不做。
- 计划任务列表的 intent 预览、搜索与排序：本期不做；列表不返回完整模板。
- 其他触发器类型与多触发器绑定：本期不做。
- UI 接入：独立项目，按 HTTP 契约定。
