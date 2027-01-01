---
layer: design
module: run-orchestrator
status: active
component: CMP-run-orchestrator
updated: 2027-01-01
---

# `CMP-run-orchestrator` 组件规格

> 范围：一次工作流运行（run）的编排——运行队列与工作区执行位、启动快照、节点推进、判定与回退、人工确认、取消、制品登记、归档指令、列表可见性与列表提交内容预览。
> 不包含：任务列表与派发（[`CMP-scheduler`](../scheduler/spec.md)）、图定义与校验（[`CMP-workflow`](../workflow/spec.md)）、实例登记（[`CMP-instance`](../instance/spec.md)）、执行面 HTTP 传输（[`CMP-http-gateway`](../http-gateway/spec.md)）、client 侧 session 与日志采集。
> 状态：`active`（2026-11-11 设计冻结，2026-11-12 `T-RUN-05`/`T-RUN-06` 实现；2026-12-10 增加列表可见性 `hidden`；2026-12-19 增加列表提交内容预览 `intentPreview`；2026-12-21 增加同工作区运行排队、人工等待让出与答复优先 `REQ-0011`；2026-12-27 增加回退重入节点级上下文重置选项（设计见工作区根 [`docs/design/contracts/workflow-node-reentry-context-reset.md`](../../../../../docs/design/contracts/workflow-node-reentry-context-reset.md)），默认继续不变；2026-12-27 新增节点子代理观测只读代理 `API-88`/`API-89`（见 §3.3.1，契约 [`subagent-observability-v1`](../../../../../docs/design/contracts/subagent-observability-v1.md)）；2026-12-29 增加运行列表提示词检索 `q`、创建时间段过滤 `createdFrom`/`createdTo` 与发起方只读派生字段（见 §4.12）；2026-12-29 增加耗时 4 字段只读派生（`durationMs`/`agentRunMs`/`humanWaitMs`/`otherWaitMs`，见 §4.13）；2026-12-29 `handleTaskResult` 经 `scheduler.acceptResult` 接受结果时由 `CMP-scheduler` 幂等持久化 `result.usage` 到 `task_usage`（`REQ-0104` / `dashboard-stats-v1` §5/§8，本组件不另存、不改结算语义）；2026-12-29 增加 Dashboard 只读统计聚合 `getDashboardStats`（`API-90`，见 §4.14）；2026-12-29 初始资料支持通用附件（`RunInputMediaType` 7 类闭集、魔数优先与扩展名映射、名称清洗/去重、共用限制、`run-input-attachments` 能力协商、prompt 通用清单与迁移 `0008_run_input_media_types.sql`，见 §2/§3/§4.4/§4.15）；2027-01-01 增加外部可续跑中断（超时/外部清单，默认终止）、续跑可选提示词、人工暂停等待恢复/彻底终止（`cancel {mode}`）、`RunSummary.interruptKind`/`RunNodeView.interruptKind,resumeCount`/`RunNodePrompt.resumePrompt` 与迁移 `0010_external_interrupt_resume_and_pause.sql`（`REQ-0115`，见 §4.16）；2027-01-01 移除节点重入轮次上限与 `visit_limit_exceeded` 终态，并去掉数据库 `visit <= 100` 硬上限（`REQ-0116`，迁移 `0011_remove_node_visit_limit.sql`，见 §4.5））。服务与组件测试见 `src/components/run/`、`tests/components/run/` 与 `tests/components/http-gateway/run-*.test.ts`。
> 契约：产品面见 §3；执行面增量见 [`executor-http-v3`](../../contracts/executor-http-v3.md)。

## 1 主目标

把「工作流定义」变成一次真实执行：按启动时冻结的图快照选下一个节点、组装 prompt、入队、等结果、结算，并在 `review` 失败或 `confirm` 拒绝时沿回退边退回指定祖先节点。它同时维护每个工作区的 run 就绪队列与执行位：同一工作区同一时刻最多一个 `running` run，其余 run 排队或在人工等待。它是 `workflow_run` / `run_node` / `run_artifact` 三张表的唯一写入口；统计聚合（§4.14）对自身表与 `CMP-scheduler` 的 `task`/`task_attempt`/`task_usage` 及资产快照表只读。

**不负责**：

- 不向 client 派发任务、不重派、不判定 client 容量与节点门禁（`CMP-scheduler` 的 `S-01`–`S-08`；run 只调 `enqueue`/`resumeTask`/`cancelTasks`/`inspect`/`presence`）；
- 不保存、不校验工作流图（启动时读 `CMP-workflow` 的当前定义并冻结快照；定义后续变更不影响本 run）；
- 不创建、不校验工作区目录；不拥有实例状态（`CMP-instance` 的 `enroll`/`get`/`isDispatchable`）；
- 不执行任务、不管理 session、不采集日志（client）；
- 不解析技能包字节（`CMP-skill` 经 `kernel.SkillPackageSource` 由调度器在入队时解析）；
- 不解析 HTTP、不做鉴权、不映射状态码（`CMP-http-gateway`）；
- 不管理归档存储的物理布局之外的生命周期（保留期与清理见 `OQ-27`）。

### 1.1 与 `CMP-scheduler` 的职责分界

两者都记录「任务」，但不是两套队列：

| 维度 | `CMP-scheduler` | `CMP-run-orchestrator` |
|---|---|---|
| 拥有的事实 | 任务生命周期（`queued`/`dispatched`/`done`）、`attempt`、重派、结果接受、client 容量、节点门禁 | 工作区执行位、run 就绪队列与选择优先级、图上的节点进度（哪个节点、第几轮 `visit`）、节点语义结果、run 终态、制品与归档 |
| 数据 | `task`、`task_attempt`、`task_usage` | `workflow_run`、`run_node`、`run_artifact` |
| 是否派发 | 是，唯一向 client 派发的裁决者 | 否；只选择取得工作区执行位的 run，再调 `enqueue`/`resumeTask` |
| 是否重试 | 是（仅「未回报」的 `S-02`） | 否；失败即 run 失败（`OQ-28`） |
| 对图的理解 | 无，`nodeId` 只是标签 | 有，冻结快照 + 回退边 |
| 路径属性 | 热路径：每次 poll 都跑 | 冷路径：每个节点结算、人工答复或启动时跑 |

`run_node` 的 `dispatched` 只是「这一轮已经交给调度器」的编排投影，不参与派发决策；任务是否真的在跑、是否 timeout、重派到第几次，以调度器的 `task` / `inspect` 为准。为守住这条，`run_node` **不存 `attempt`**：`attempt` 归调度器与结果/日志键。

## 2 拥有的数据

| 表 | 关键字段 | 说明 |
|---|---|---|
| `workflow_run` | `id`、`workflow_id`、`workflow_ref_id`、`workflow_name`、`workflow_revision`、`graph_snapshot`、`intent_markdown`、`harness_id`、`harness_ref_id`、`harness_name`、`client_id`、`instance_id`、`workspace_path`、`task_space_path`、`auto_confirm`、`state`、`outcome`、`queued_at`、`answered_at`、`continuation_at`、`current_node_id`、`result`（`finalMessage`/`error`）、`archive_state`、`hidden`、`finished_at`、`created_at`/`updated_at`/`created_by` | 运行聚合根；`queued_at`/`answered_at`/`continuation_at` 是队列调度事实，不进入产品 DTO；`graph_snapshot` 是启动时冻结的 `WorkflowGraph`；`workflow_id`/`harness_id` 是活跃引用，只在 run 未终态时非空；`workflow_ref_id`/`harness_ref_id`/`*_name` 是历史快照，启动时写入、永不改变；运行创建即开始，`startedAt` 对外取 `created_at`（`0005` 迁移收敛表宽）；`hidden` 只控制默认列表可见性，默认 `false`，不参与状态机、实例占用与归档 |
| `run_node` | `run_id`、`node_id`、`visit`、`node_type`、`expert_id`、`expert_name`、`state`、`task_id`、`session_id`、`verdict`、`message`、`error`、`enter_reason`、`dispatched_at`、`finished_at`、`interrupt_kind`、`resume_count`、`resume_prompt` | 追加写为主：同一节点每次重访新增一行，旧行保留；`attempt` 归调度器，不在本表留第二真相；`expert_id` 是活跃引用，run 终态时置空；`expert_name` 是建行时冻结的历史名；`session_id` 是 client 在结果里回传的会话标识，可空且当前不对外暴露；确认点等待时 `verdict` 暂存 question/context/options，`session_id` 用于 `resumeSessionId` 续跑；`pending_answer` 保存拿到执行位前冻结的人工答复；`interrupt_kind`（`timeout`/`external`/`manual_pause`，仅 `waiting_resume` 有意义）、`resume_count`（本 visit 内成功重开续跑次数，默认 0）、`resume_prompt`（排队待下发的归一化续跑提示词或 NULL）由迁移 `0010_external_interrupt_resume_and_pause.sql` 加法新增，见 §4.16 |
| `run_artifact` | `run_id`、`node_id`（归档为 null）、`visit`、`attempt`（归档为 null）、`kind`（`session_log` / `archive`）、`store_key`、`size_bytes`、`sha256`、`created_at` | 制品元数据；一次尝试一份日志，字节在 `FileStore`，本组件不持有字节 |
| `run_input` | `id`、`run_id`（staged 为 null）、`position`（staged 为 null）、`name`、`media_type`、`size_bytes`、`sha256`、`store_key`、`state`（`staged` / `bound`）、`created_at`、`bound_at` | run 的初始资料（图片与通用附件）；`media_type` 为 7 类闭集（4 种图片 + `text/markdown` + `application/zip` + `application/octet-stream`），数据库 `run_input_media_type_check` 由迁移 `0008_run_input_media_types.sql` 放宽为同 7 值并保留历史图片数据；字节在 `FileStore`（`inputs/<inputId>`），本组件只持有元数据；`staged` 不设 TTL，绑定或 DELETE 才消失 |

不变量：

- `workflow_run.id` 为 UUIDv7，全生命周期唯一；`graph_snapshot`、`workflow_ref_id`、`harness_ref_id`、`workflow_name`、`harness_name` 写入后不再改变。
- **终态脱钩**：`workflow_run.state = 'done'` 时 `workflow_id`/`harness_id` 必须为 null，`run_node.expert_id` 必须为 null；`finishRun` 在同一事务完成 run 脱钩与该 run 全部节点脱钩。check 约束 `workflow_run_history_detached` 兜底 run 根，节点行由 `finishRun` 统一处理。
- 活跃引用由外键 `RESTRICT` 保护：工作流、Harness、专家被未终态 run 引用时不能删除；终态 run 不阻止删除。删除 409 的 `references` 可含 `type="run"`。
- `task_space_path` 由服务端在启动时生成：`<workspace_path>/task-spaces/<YYYYMMDD-HHmmss>`（本地时间，冲突追加 `-2`），**不接收调用方提供的路径分量**。工作区本身的形态（普通目录 / git 超项目 + submodule）由用户决定，编排只把它当不透明绝对路径，不做 git 校验。
- 同一个 run 同一时刻最多一个 `run_node` 处于 `queued` / `dispatched` / `waiting_confirm` / `waiting_resume`（串行推进）。
- 同一 `(run_id, node_id, visit)` 唯一；`visit` 从 1 开始，回退重访 +1，不设固定轮次上限（只要求 `visit >= 1`）。
- `workflow_run.state` 闭集 `created` / `queued` / `running` / `waiting_confirm` / `waiting_resume` / `done`；`outcome` 只在 `done` 时存在，取 `succeeded` / `failed` / `cancelled`。`waiting_resume` 表示当前节点中断等待人工续跑，中断原因由当前节点 `interrupt_kind` 区分 `timeout`（超时）/`external`（明确外部原因可续跑失败）/`manual_pause`（人主动暂停），见 §4.16；旧数据缺省按 `timeout` 归一。
- `run_node.state` 闭集 `queued` / `dispatched` / `waiting_confirm` / `waiting_resume` / `succeeded` / `rejected` / `failed`；`rejected` 只来自 `review` 判定 fail 或 `confirm` 拒绝。
- `waiting_resume` 是唯一“中断但可继续”状态（run 与当前节点），进入条件仅三类：明确超时/外部可续跑中断结果且带非空 `session_id`、人主动 `cancel {mode:"pause"}`、排队续跑窗口撤回；系统不因未提及特殊情况（无 session、client 离线/未回报耗尽、任务不可重开等）自动进入。等待期间不占执行位、不归档、保持活跃外键、重启保持等待、不自动续跑/终止；`finished_at` 为空。
- `archive_state` 闭集 `none` / `pending` / `stored` / `failed`；它**不参与** run 状态判定，run 终态不因归档失败回退。
- `hidden` 布尔，默认 `false`；只允许对 `done` 运行置 `true`，取消隐藏不限制状态。它不参与 run 状态判定、节点推进、实例占用、归档与结果结算，只影响列表默认过滤；隐藏运行仍可按 `runId` 读取详情。
- 列表缺省只返回 `hidden=false` 的运行；`hidden=true` 只返回已隐藏，`hidden=all` 返回两者。可见性过滤与 `workflowId`、多个 `state`、`limit/offset` 在同一 SQL 查询内叠加，`total` 为过滤后的总数。
- 结果前置：`P-02` 到达时该 `taskId+attempt` 必须有通过校验的 `run_artifact(kind=session_log)`，否则不接受。
- **结果 token 用量持久化归 `CMP-scheduler`**：`handleTaskResult` 接受结果时经 `scheduler.acceptResult` 在既有结算后幂等写入 `task_usage`（`usage=null`/无有效 token 不写行、重复不重复累计、失败/取消/超时带 usage 同样落库、写入失败不影响接受/推进）；`task_usage` 不归本组件所有，本组件不写该表，仅在 §4.14 统计聚合只读。
- `run_node.session_id` 只来自被接受的 `P-02` 结果里的可选 `sessionId`，在节点结算的同一事务写入；结果未带、历史行与重启补结算保持 `null`，不回填、不推导。它只在运行期供排查/对接使用；session 代理通过 `run_node.session_id` 内部读取，**不进入 `RunNodeView` 或产品响应字段**。回退重跑默认取同节点上一轮行的 `session_id`、人工确认续跑取当前等待行的 `session_id` 作为 `TaskRequest.resumeSessionId`；来源为空视为不变量破坏，run 以 `session_missing` 失败，不新建 session。例外：回退重入节点快照中 `resetContextOnReentry === true` 时不读取/不携带上一轮 `resumeSessionId`，以新 session 派发且不因上一轮缺 session 失败（见 §4.4、§4.5）；确认点续跑与超时续跑不受该字段影响。
- 文本上限：`intent_markdown` ≤ 256 KiB；组装后的 `prompt` 必须 ≤ `maxPromptBytes`（1 MiB），超限启动失败。
- 列表预览 `intentPreview` 是 `intent_markdown` 的只读派生，不落库、不是第二真相；生成规则见 §4.11。
- 列表提示词检索 `q`（`intent_markdown` 大小写不敏感字面子串，转义 `\`/`%`/`_`）、创建时间段 `createdFrom`/`createdTo`（`workflow_run.created_at` 按 UTC 闭区间）与发起方字段都是只读派生/过滤，不落库、不改写入路径、不新增索引或迁移；口径与校验见 §4.12。
- 列表/详情耗时 4 字段（`durationMs`/`agentRunMs`/`humanWaitMs`/`otherWaitMs`）由既有 `workflow_run`/`run_node`/`task`/`task_attempt` 时间戳只读派生，不落库、不迁移、不改写入路径；证据不足返回 `null`（不估算），列表按页批量查询固定 O(1) 额外查询；口径与边界见 §4.13。
- Dashboard 统计（`API-90`，§4.14）只读 `workflow_run`/`run_node`/`task`/`task_attempt`、`task_usage`（`CMP-scheduler` 写入）及 `workflow`/`expert`/`skill`/`harness`/`tool`/`trigger_definition`/`predefined_task`/`workspace` 的全库当前快照；不落库、不写业务表、不迁移，不改变 `task_usage` 写入语义。
- **同一 `instance_id` 同一时刻最多一个 `running` run**（部分唯一索引兜底）；可以有多个 `queued` / `waiting_confirm` / `waiting_resume` run。`running` 表示该 run 已取得工作区执行位并把当前节点任务交给调度器，不等于 client 已经开跑。
- `queued` 表示当前节点已就绪、等待工作区执行位；新启动 run、被答复后等待执行位的 run、因更高优先级让出的 run 都在其中。节点结算后选择顺序：`answered_at`（升序）→ `continuation_at`（降序）→ `queued_at`（升序），同类按 `queued_at`、run ID 兜底。节点一旦取得执行位就执行到结算，不因新答复中途让出。
- `answered_at` 是人工答复（`decide`/`resumeNode`）生效时间；`continuation_at` 是当前 run 在节点结算后继续执行的时间；进入 `running` / 人工等待 / `done` 时清空三个队列字段。
- `run_node.pending_answer` 保存确认点的人工答复；节点处于 `queued` 且 `task_id` 非空且 `pending_answer` 为空表示可续跑中断（超时/外部/人工暂停）等待续跑执行位（取得执行位后重开同一 task，`run_node.resume_prompt` 携带待下发提示词）；`queued` 节点不占执行位。
- 不同 `instance_id` 各自独立选择；同一 client 上的不同工作区按 `capacity.free` 并行，技能集 `S-06` 按实例校验。

## 3 公共契约

### 3.1 类型

```ts
type RunState = "created" | "queued" | "running" | "waiting_confirm" | "waiting_resume" | "done";
type RunOutcome = "succeeded" | "failed" | "cancelled";
type RunNodeState = "queued" | "dispatched" | "waiting_confirm" | "waiting_resume"
                  | "succeeded" | "rejected" | "failed";
type ArchiveState = "none" | "pending" | "stored" | "failed";
type RunArtifactKind = "session_log" | "archive";
type RunVisibility = "visible" | "hidden" | "all";

type RunInputImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";
type RunInputAttachmentMediaType = "text/markdown" | "application/zip" | "application/octet-stream";
type RunInputMediaType = RunInputImageMediaType | RunInputAttachmentMediaType;

type RunInputView = {
  inputId: string;
  name: string;
  mediaType: RunInputMediaType;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
};

type RunInputStaged = RunInputView;

type ExecutorRunInputRef = RunInputView & {
  downloadPath: string;      // 相对 /api/v1/executor：/runs/{runId}/inputs/{inputId}
};

type StartRun = {
  workflowId: string;
  harnessId: string;
  workspacePath: string;     // 绝对路径；存在性由 client 校验
  intentMarkdown: string;    // 诉求原文；写进首节点 prompt，不在 TaskRequest 下发
  autoConfirm?: boolean;     // 默认 false
  inputs?: { inputId: string }[]; // 0–8；顺序即 position
  actor?: string;
};

type RunInterruptKind = "timeout" | "external" | "manual_pause";
type RunStopMode = "pause" | "terminate";

type RunNodeView = {
  nodeId: string;
  nodeType: NodeType;
  visit: number;
  state: RunNodeState;
  taskId: string | null;
  verdict: Record<string, unknown> | null;
  message: string;
  error: { code: string; message: string } | null;
  expertName: string | null;   // confirm 为 null；删除专家后仍保留
  interruptKind: RunInterruptKind | null; // 仅 state=waiting_resume 时非空；旧/缺失归一为 timeout，其他状态 null
  resumeCount: number;         // 本 visit 已成功派发的续跑次数（≥0，默认 0）
  dispatchedAt: string | null;
  finishedAt: string | null;
};

type RunDetail = RunSummary & {
  graph: WorkflowGraph;        // 启动时冻结；工作流删除后仍可展示
  workspacePath: string;
  taskSpacePath: string;
  intentMarkdown: string;      // 启动诉求原文；启动时冻结，start 节点 prompt 使用同一份内容
  autoConfirm: boolean;
  finalMessage: string | null;
  error: { code: string; message: string } | null;
  nodes: RunNodeView[];
};

/** 调度器任务状态在 run 公开契约里的闭集；不把 TaskState 类型带进 HTTP DTO。 */
type RunNodePromptState = "queued" | "dispatched" | "done";

type RunNodePromptView = {
  visit: number;
  taskId: string;
  attempt: number;
  state: RunNodePromptState;
  prompt: string;              // task.prompt 原文；不重新组装、不截断、不因续跑提示词改写
  resumePrompt: string | null; // 当前/最近一次续跑提示词（task.resume_prompt；无则 null）
  createdAt: string;
  dispatchedAt: string | null;
  finishedAt: string | null;
};

type RunNodePromptList = {
  runId: string;
  nodeId: string;
  items: RunNodePromptView[];  // visit 升序，同 visit 按 createdAt 升序
};

type RunSummary = {
  runId: string;
  workflowId: string;          // 历史 ID；工作流删除后仍保留
  workflowName: string;
  workflowRevision: number;
  harnessId: string;           // 历史 ID；Harness 删除后仍保留
  harnessName: string;
  clientId: string;
  instanceId: string;
  state: RunState;
  outcome: RunOutcome | null;
  interruptKind: RunInterruptKind | null; // 仅 state=waiting_resume 时非空
  currentNodeId: string | null;
  archiveState: ArchiveState;
  hidden: boolean;             // 是否已从默认列表隐藏；不改变运行状态与产物
  createdAt: string;
  startedAt: string | null;    // 创建时间别名（同 created_at）
  finishedAt: string | null;
  intentPreview: string;       // 列表展示用单行预览；≤160 个 Unicode 码点，空诉求为 ""
  initiatorType: "manual" | "trigger" | "unknown"; // 发起方类型；必返非空
  initiatorActor: string | null;       // 原始 created_by；历史未记录为 null
  triggerId: string | null;            // trigger_execution 关联命中的触发器 ID
  triggerName: string | null;          // 触发器当前名称；关联/定义缺失为 null
  predefinedTaskId: string | null;     // trigger_execution 关联命中的预定义任务 ID
  predefinedTaskName: string | null;   // 预定义任务当前名称；关联/定义缺失为 null
  durationMs: number;                  // 总耗时毫秒（整数 ≥0）；终态 finished_at，进行中用 now
  agentRunMs: number | null;           // 智能体运行毫秒；证据不足为 null
  humanWaitMs: number | null;          // 人工确认/等待毫秒（含等待）；证据不足为 null
  otherWaitMs: number | null;          // 其余等待毫秒 = max(0, durationMs - agentRunMs - humanWaitMs)；任一为 null 时 null
};

type RunListSort = "created" | "queue";

type RunQuery = {
  workflowId?: string;
  states?: RunState[];         // 多个状态取并集；缺省不按状态过滤
  clientId?: string;           // 只返回该执行节点 client 的运行
  workspacePath?: string;      // 只返回规范化后等于该绝对路径的工作区运行
  q?: string;                  // 提示词子串（已 trim、≤200 码点）；匹配 intent_markdown
  createdFrom?: string;        // 创建时间下界（入口层已校验带时区 ISO-8601）
  createdTo?: string;          // 创建时间上界（入口层已校验带时区 ISO-8601）
  sort?: RunListSort;          // 缺省 created；queue 为当前工作区真实执行顺序
  hidden?: RunVisibility;      // 缺省 visible
  page: PageQuery;
};

type RunVisibilityPatch = {
  runIds: string[];            // 1–200，不得重复
  hidden: boolean;             // true 只允许 done 运行
};

type RunVisibilityResult = {
  hidden: boolean;
  updated: number;             // 实际变化行数；重复设置为 0
};

type ArchiveRequest = {
  runId: string;
  instanceId: string;
  workspacePath: string;
  taskSpacePath: string;
};

type RunService = {
  /** 启动：校验可运行性 → 校验 client 能力 → 绑定暂存资料 → 登记/复用实例 → 冻结快照 → 建首节点 → 推进。 */
  start(input: StartRun): Promise<RunDetail>;

  /** API-57：校验并落盘一个暂存初始资料（图片或通用附件），返回 inputId。 */
  stageInput(input: { name: string; mediaType?: string; bytes: Uint8Array }): Promise<RunInputStaged>;

  /** API-58：删除尚未绑定的暂存项；已绑定抛 InvalidStateError。 */
  deleteStagedInput(inputId: string): Promise<void>;

  /** API-55/56：只读已绑定到该 run 的初始资料（图片与通用附件）。 */
  listInputs(runId: string): Promise<RunInputView[]>;
  readInput(runId: string, inputId: string): Promise<{
    stream: ReadableStream<Uint8Array>;
    sizeBytes: number;
    mediaType: RunInputMediaType;
    sha256: string;
    name: string;
  }>;

  /** EXE-06/07：校验 run 属于该 client 后读取。 */
  listExecutorInputs(clientId: string, runId: string): Promise<ExecutorRunInputRef[]>;
  readExecutorInput(clientId: string, runId: string, inputId: string): Promise<{
    stream: ReadableStream<Uint8Array>;
    sizeBytes: number;
    mediaType: RunInputMediaType;
    sha256: string;
    name: string;
  }>;

  /** 触发推进/选择（幂等）：终态直接返回；当前节点就绪时参与所属工作区的执行位选择。 */
  advance(runId: string): Promise<void>;

  /** P-02 入口：有 run 归属走编排结算，无归属委托调度器（手工注入任务兼容）。 */
  handleTaskResult(clientId: string, result: TaskResult): Promise<ResultAck>;

  /** P-04：登记会话日志；先落盘后登记，同一 taskId+attempt 只保留第一份。 */
  attachSessionLog(input: {
    clientId: string;
    taskId: string;
    attempt: number;
    bytes: Uint8Array;
    sha256: string;
  }): Promise<{ stored: boolean }>;

  /** P-05：登记运行归档包；校验归属与终态，落盘后登记 artifact。 */
  storeArchive(input: {
    clientId: string;
    runId: string;
    bytes: Uint8Array;
    sha256: string;
  }): Promise<{ stored: boolean }>;

  /** P-01 归档电平：该 client 待归档的 run 列表。 */
  archiveRequestsFor(clientId: string): Promise<ArchiveRequest[]>;

  /** P-01 归档确认：client 已上传成功的 runId。 */
  ackArchived(clientId: string, runIds: string[]): Promise<void>;

  /** 人工决策：仅 waiting_confirm 可接受；幂等。 */
  decide(input: {
    runId: string;
    nodeId: string;
    decision: "pass" | "reject";
    comment?: string;
    actor?: string;
  }): Promise<RunDetail>;

  /** 人工续跑：仅 waiting_resume 可接受；进入就绪队列，取得执行位后同一 task 重开下一 attempt；可选续跑提示词。 */
  resumeNode(input: {
    runId: string;
    nodeId: string;
    actor?: string;
    prompt?: string;      // 归一化后的非空续跑提示词；缺省/空白=默认继续语义
  }): Promise<RunDetail>;

  /** 停止：默认彻底终止；mode="pause" 为人工暂停等待恢复（仅人主动选择）。幂等；只影响目标 run。 */
  cancel(runId: string, actor?: string, mode?: RunStopMode): Promise<RunDetail>;

  /** 读：run 详情与列表。 */
  get(runId: string): Promise<RunDetail>;
  list(query: RunQuery): Promise<Page<RunSummary>>;

  /** 读：Dashboard 统计聚合（API-90，只读；口径见 §4.14）。 */
  getDashboardStats(query: DashboardStatsQuery): Promise<DashboardStats>;

  /** 调试只读：该节点每次实际下发的 prompt；同一 visit 可多条。 */
  listNodePrompts(input: { runId: string; nodeId: string }): Promise<RunNodePromptList>;

  /** 批量设置列表可见性；隐藏只允许 done，整批原子且幂等。 */
  setVisibility(input: RunVisibilityPatch): Promise<RunVisibilityResult>;

  /** 读：会话日志流；未登记返回 null。 */
  readSessionLog(input: {
    runId: string;
    nodeId: string;
    visit?: number;
    attempt?: number;
  }): Promise<{ stream: ReadableStream<Uint8Array>; sizeBytes: number } | null>;

  /** 启动恢复：组合根在进程启动时调用一次；非 HTTP 入口。 */
  resumePending(): Promise<{ resumed: number }>;
};
```

### 3.2 方法契约

| 方法 | 目的 | 输入 | 输出 | 错误 | 并发/事务 |
|---|---|---|---|---|---|
| `start` | 建 run 并进入工作区队列 | `StartRun` | `RunDetail` | `ValidationError`（图/专家/字段/暂存项）、`NotFoundError`（工作流/Harness/节点；含启动窗口并发删除）、`BindingConflictError`（实例登记）、`ClientUnsupportedError`（client 未声明 `run-inputs`；引用中含非图片附件时还须声明 `run-input-attachments`）、`PayloadTooLargeError`（intent/prompt/初始资料） | 校验只读；建 run（`queued`）+ 首节点（`queued`）+ 暂存绑定单事务；提交后触发所属工作区选择；被选中时派发把 `enqueue({ tx })`、`run_node.task_id` 与 `workflow_run` 游标放在同一事务 |
| `stageInput` | 校验并暂存单个初始资料（图片或通用附件） | `name`/`mediaType?`/`bytes` | `RunInputStaged` | `ValidationError`（空文件、`file` 字段错误或 ZIP 魔数不匹配）、`PayloadTooLargeError`（单文件超限） | 按 §4.15 判定 `mediaType`/清洗名称；先写 `FileStore` 再插行，行失败补偿删除对象 |
| `deleteStagedInput` | 删除暂存项 | `inputId` | `void` | `InputNotFoundError`、`InvalidStateError`（已绑定） | 先删行再删对象；对象删除失败只留孤儿 |
| `listInputs`/`readInput` | 产品面读 | `runId`/`inputId` | 列表 / 字节流 | `RunNotFoundError`、`InputNotFoundError` | 只读，只返回 `state='bound'` |
| `listExecutorInputs`/`readExecutorInput` | 执行面读 | `clientId`/`runId`/`inputId` | 列表 / 字节流 | `RunNotFoundError`（run 不属于 client）、`InputNotFoundError` | 只读；`downloadPath` 相对 executor base |
| `advance` | 触发推进/工作区选择 | `runId` | `void` | `NotFoundError` | 同一 run 进程内单飞；`queued`/`waiting_confirm` 触发所属工作区选择，`running` 且节点等待人工时同步等待态 |
| `handleTaskResult` | 结算并推进（结果接受时由 `CMP-scheduler` 幂等写入 `task_usage`） | `clientId`、`TaskResult` | `ResultAck` | `TaskNotFoundError`、`ValidationError` | 同一 run 单飞；`acceptResult` 与 `run_node` 结算分属两个事务，先调度器后编排；调度器接受结果时按 `(task_id, attempt)` 幂等持久化 `result.usage`（`usage=null`/无有效字段不写行、写入失败被吞掉不影响返回与推进）；结果到达时 run 已 `done` 则只接受并触发工作区选择 |
| `attachSessionLog` | 登记日志 | `clientId`、`taskId`、`attempt`、`bytes`、`sha256` | `{stored}` | `TaskNotFoundError`、`PayloadTooLargeError` | 先写临时键、校验后原子改名；同键后到覆盖，`stored` 为 `created`/`replaced`/`unchanged` |
| `storeArchive` | 登记归档 | `clientId`、`runId`、`bytes`、`sha256` | `{stored}` | `RunNotFoundError`、`ValidationError`（解包非法）、`InvalidStateError`（未终态）、`PayloadTooLargeError` | 同上；后到覆盖；落盘后置 `archive_state=stored` |
| `archiveRequestsFor` / `ackArchived` | 归档电平 | `clientId`、`runIds` | 列表 / `void` | 无 | 幂等；只读 `pending` 且属于该 client 的 run |
| `decide` | confirm 决策 | `runId`、`nodeId`、`decision`、`comment`、`actor` | `RunDetail` | `NotFoundError`、`ValidationError`（状态不符/节点不是 confirm） | 同一 run 单飞；确认点冻结答复后进入 `queued`（`answered_at=now`），等待工作区执行位；`confirm` 节点按决策结算/推进；幂等：同决策重复提交返回当前详情 |
| `resumeNode` | 可续跑中断节点继续执行 | `runId`、`nodeId`、`actor`、可选 `prompt` | `RunDetail` | `NotFoundError`、`ValidationError`（prompt 非字符串/超 16384 UTF-8 字节，校验先于幂等/状态检查）、`InvalidStateError`（非 waiting_resume / 缺 task / 实例不可派发 / task 不可重开 / 无 session 等既有 reason） | 同一 run 单飞；先校验并归一化 prompt（trim 后空=缺省），节点进入 `queued`（写 `resume_prompt`）、run 进入 `queued`（`answered_at=now`）；取得执行位后再由 `scheduler.resumeTask(...,{resumePrompt?})` 重开同一 task，成功后节点置 `dispatched`、`resume_count+1`、清 `interrupt_kind`/`resume_prompt`；已 `dispatched` 或已排队幂等返回当前详情、不覆盖已排队提示词；消息见 §4.16 |
| `cancel` | 停止 run（彻底终止 / 人工暂停等待恢复） | `runId`、`actor`、可选 `mode`（缺省 `terminate`） | `RunDetail` | `NotFoundError`、`ValidationError`（mode 非 `pause`/`terminate`）、`InvalidStateError`（`pause_not_supported`） | 幂等；`withLock(runId)` + 实例锁串行；`mode="terminate"` 保持既有终态语义并调 `scheduler.cancelTasks([taskId])` 清暂停意图；`mode="pause"` 按 §4.16 状态矩阵在单事务内 `scheduler.pauseTasks([taskId],{tx})` + 节点/run 置 `waiting_resume(manual_pause)`，提交后唤醒并 `scheduleInstance`；不影响同工作区其他 run |
| `get` / `list` | 读 run | `runId` / `RunQuery` | `RunDetail` / `Page<RunSummary>` | `NotFoundError`、`ValidationError` | 只读；`nodes` 按 `dispatchedAt`、`nodeId`、`visit` 排序；`list` 缺省 `hidden=visible`，多个 `state` 取并集；支持 `clientId`/`workspacePath` 精确过滤、`q` 提示词子串与 `createdFrom`/`createdTo` 创建时间段闭区间过滤；`sort=queue` 仅与 `clientId`/`workspacePath` 和 `running`/`queued` 状态一起使用，按真实执行顺序返回；`intentMarkdown` 只在详情返回，列表返回 `intentPreview`；列表/详情均返回发起方 6 字段与耗时 4 字段（按页批量查询，详情与列表同源） |
| `listNodePrompts` | 读节点历次提示词 | `runId`、`nodeId` | `RunNodePromptList` | `RunNotFoundError`、`NotFoundError`（节点不在图快照） | 只读，不取 run 锁；经 `SchedulerPromptRead.listTaskPrompts({runId, nodeId})` 按 task 的 run 归属取 task，再按 `run_node` 当前 `task_id` 锚点归到 `visit` |
| `getDashboardStats` | 只读 Dashboard 统计聚合（`API-90`） | `DashboardStatsQuery`（`range` 已校验、`workflowId`/`harnessId` 可 null） | `DashboardStats` | 无新增错误码（参数在入口层校验；数据库异常沿用既有错误） | 只读、无事务/无写入；同一请求统一 `now`；固定批量查询（有运行 8 条、无运行 4 条，无 N+1）；资产/调度快照与 `collectedSince` 为全库口径 |
| `setVisibility` | 批量隐藏/取消隐藏 | `RunVisibilityPatch` | `RunVisibilityResult` | `NotFoundError`（任一 runId 缺失）、`InvalidStateError`（隐藏含非 `done` 运行） | 单事务：`select ... for update` 全部目标行 → 校验缺失与状态 → 统一更新；任一不满足整批不写；重复设置幂等 |
| `readSessionLog` | 读日志 | `runId`、`nodeId`、`visit`、`attempt` | 流 + 大小 或 `null` | 无 | 只读；`visit` 缺省取该节点最大 `visit`，`attempt` 缺省取该行最大 `attempt` |
| `resumePending` | 重启对账 | 无 | `{resumed}` | 无 | 启动一次；扫描 `queued`/`running`/`waiting_confirm`；补结算已接受任务、保留队列字段并按实例触发选择 |

- `list` 的过滤与排序：`clientId` 按内核 clientId 规则校验；`workspacePath` 复用启动时的绝对路径规范化（去尾斜杠、必须绝对、≤1024）；`clientId`/`workspacePath` 可与 `workflowId`/`state`/`hidden`/`q`/`createdFrom`/`createdTo` 按 AND 叠加。`sort=queue` 要求同时存在 `clientId` 与 `workspacePath`，且 `state` 非空并只包含 `running`/`queued`；返回顺序为 `running` 在前，`queued` 按 `answered_at`（升序）→ `continuation_at`（降序）→ `queued_at`（升序）；不传 `sort` 保持 `created_at desc`。列表 DTO 不增加位置或工作区字段，位置由返回顺序推导。`q`/`createdFrom`/`createdTo` 的入口校验与 SQL 过滤见 §4.12。
- `start` 的可运行性校验（按顺序）：工作流存在且图非空 → 恰好一个 `start` 与一个 `end` → 每节点 ≤1 条 seq 入/出边 → `review`/`confirm` 的回退边目标为祖先 → 专家矩阵（`start`/`agent`/`split`/`review`/`fanout`/`end` 必须绑专家且启用，`confirm` 不得绑专家）→ **不含 `split`/`fanout`**（返回 `ValidationError`，`details.field=graph.nodes[<i>].type`，`reason=unsupported_node_type`）。同一工作区可接受多个 run，不再校验单活跃 run。
- `start` 登记实例：按 `(clientId, workspacePath)` 查已有实例并**复用**（`CMP-instance` 的 `getByBinding`），不存在才 `enroll` 新实例。一个工作区一个实例、可承载多个 run——`CMP-instance` 的「同 client 同 `workspacePath` 唯一」不变量不变；同一实例同时最多一个 `running` run，多个 run 排队/等待人工；工作区级任务失败只结算同一 run 的任务（其他 run 的任务保留，等自己被选中后执行）。复用时若命中 `retired` → 拒绝启动（`ValidationError`，`reason=instance_retired`）；实例保持 `active`，同工作区下一次启动照常派发。
- `handleTaskResult` 的归属判定：`run_node.task_id = result.taskId` 命中 → 编排结算；未命中 → 委托 `scheduler.acceptResult` 并直接返回（兼容手工注入的临时任务，`jd.ts`）。结果接受时 run 已 `done`（如取消）→ 不再改变节点/run，只触发工作区选择。
- `handleTaskResult` 的用量持久化：无论命中 run_node 走编排结算还是委托 `scheduler.acceptResult`，结果被接受时调度器都会对 `result.usage` 做规范化并按 `(task_id, attempt)` 幂等写入 `task_usage`（同 task 多 attempt 各自成行；重复/迟到结果在既有校验返回 `accepted=false` 不改写；写入异常被吞掉不改变 `accepted`/任务结算/节点推进；空值/非法/无有效字段不写行，历史不回填）。本组件不写 `task_usage`，只读于 §4.14。
- 工作区选择：每次节点结算、人工答复、启动或取消后，按 `answered_at` 升序 → `continuation_at` 降序 → `queued_at` 升序选择当前 `queued` run；选中后把优先级事实冻结到 task（`answeredAt`/`continuationAt`），由 `CMP-scheduler` 在 client 容量内派发；已被选中的节点不在中途被打断。
- `decide` 的幂等：`waiting_confirm` 下同决策重复提交返回当前详情；run 已推进后再提交 → `ValidationError`（`details.reason=invalid_state`）。
- 错误经 `kernel` 统一类型；`http-gateway` 负责映射（见 [`CMP-http-gateway` §4.5](../http-gateway/spec.md)）。

### 3.3 client 观测读（文件 + session）

`CMP-run-orchestrator` 新增只读方法，全部经 `CMP-observability-client` 端口，不直接发 HTTP：

```ts
type RunFileRoot = "task-space" | "workspace";

type RunService = {
  listFiles(input: { runId: string; root: RunFileRoot; path: string }): Promise<RunFileListing>;
  readFile(input: { runId: string; root: RunFileRoot; path: string }): Promise<RunFileContent>;
  readFileRaw(input: { runId: string; root: RunFileRoot; path: string }): Promise<{
    runId: string; root: RunFileRoot; path: string; name: string;
    sizeBytes: number; mediaType: PreviewImageMediaType;
    stream: ReadableStream<Uint8Array>;
  }>;
  getSession(input: { runId: string; nodeId: string; visit?: number }): Promise<RunSessionView>;
  listSessionEvents(input: {
    runId: string; nodeId: string; visit?: number; cursor?: string; limit?: number;
  }): Promise<RunSessionEventPage>;
  openSessionEvents(input: {
    runId: string; nodeId: string; visit?: number; lastEventId?: string;
  }): Promise<ReadableStream<Uint8Array>>;
  openSessionRaw(input: {
    runId: string; nodeId: string; visit?: number;
  }): Promise<{ stream: ReadableStream<Uint8Array>; sizeBytes: number; sha256: string; etag?: string }>;
  runIdForTask(taskId: string): Promise<string | null>;
};
```

`readFileRaw` 返回 `{runId, root, path, name, sizeBytes, mediaType, stream}`；`name` 取相对路径最后一段，`mediaType` 为白名单图片 MIME，`stream` 为原始字节流。

不变量：

- 文件 root 只允许 `task-space`/`workspace`；path 相对、拒绝 `..`/绝对路径/反斜杠/NUL；不额外截断，client 的 `truncated` 原样表达。
- `readFileRaw` 与 `readFile` 使用同一 run 加载、root 与相对路径校验、空 path 拒绝；在调用 client 前检查 `file-preview-images`：未 poll → `ClientUnsupportedError`（`reason=client_not_seen`），未声明 → `capability_missing`；成功后返回 `{runId, root, path, name, sizeBytes, mediaType, stream}`，不落库、不写日志、不把字节转字符串。`O-12` 的 413/415 由适配器归一为 `PreviewImageTooLargeError` / `UnsupportedFileError`，`O-12` 的其它 4xx 保留 client 状态与错误码。
- session 通过 `runId + nodeId (+visit)` 找 `run_node.session_id`；为空且 `task_id` 存在时，用 client `O-02` 按 `runId/nodeId/taskId` 反查 sessionId（不代理 attempt、不暴露给产品）；仍为空才抛 `SessionNotLinkedError`（404 `session_not_linked`）。
- session 产品 DTO 剥离 `sessionId`/`attemptId`（含事件 `data` 中的同名键）；raw 只返回流 + size/sha/etag。
- `runIdForTask` 只读 `run_node.task_id`；手工任务返回 null。
- 文件/session 内容不落库、不写 `FileStore`。

### 3.3.1 节点子代理观测（只读）

`CMP-run-orchestrator` 新增只读方法，经 `CMP-observability-client` 调用 client `O-13`/`O-14`，不直接发 HTTP；行为以根契约 [`subagent-observability-v1`](../../../../../docs/design/contracts/subagent-observability-v1.md) §5 为准：

```ts
type RunSubagent = {
  subagentRef: string; name: string | null; label: string | null;
  mode: "continuable" | "one-shot" | "external" | "unknown";
  provider: string | null; agentProvider: string | null; agentModel: string | null;
  reasoningEffort: string | null;
  state: "active" | "completed" | "failed" | "cancelled" | "interrupted" | "unknown";
  endReason: "completed" | "error" | "aborted" | "max-tokens" | "blocked"
    | "interrupted" | "forked" | "refusal" | "unknown" | null;
  availability: "available" | "external" | "missing" | "corrupt" | "unsupported";
  depth: number; path: string[]; parentRef: string | null;
  createdAt: string | null; startedAt: string | null; finishedAt: string | null;
  lastEventAt: string | null; turnCount: number;
};

type RunService = {
  listNodeSubagents(input: {
    runId: string; nodeId: string; visit?: number; cursor?: string; limit?: number;
  }): Promise<RunSubagentList>;
  getNodeSubagent(input: {
    runId: string; nodeId: string; subagentRef: string;
    visit?: number; cursor?: string; limit?: number;
  }): Promise<RunSubagentDetail>;
};
```

`RunSubagentList` 为 `{runId, nodeId, visit, sessionLinked, items, nextCursor?, truncated, fetchedAt}`；`RunSubagentDetail` 为 `{runId, nodeId, visit, subagent, output, error, usage, eventCount, eventsTruncated, events: {items, nextCursor?}, fetchedAt}`；`RunSubagentEvent` 与 `RunSubagent` 字段严格按契约 §5.3 白名单，不含 `sessionId`/`attemptId`/`childId`/cwd/路径；`fetchedAt = clock.now().toISOString()`。

不变量：

- **参数校验**（路由已校验后服务层再校验）：`nodeId` 形状、`visit` 正整数、`limit` 1..200、API-88 `cursor` 非空且 ≤128 字符、API-89 `cursor` 非负整数字符串、`subagentRef` 匹配 `^sa_[A-Za-z0-9_-]{22}$`；非法抛 `ValidationError`（`details.field` 指明字段）。
- **解析顺序**：加载 run（不存在 → `RunNotFoundError`）→ 查 `run_node(runId,nodeId,visit?)`（`visit` 显式无行 → `NotFoundError`；缺省无行时节点在图快照外 → `NotFoundError`，在图内且从未派发 → API-88 返回 200 空态 `visit:null, sessionLinked:false`，API-89 抛 `SessionNotLinkedError`）→ 根 sessionId 优先 `run_node.session_id`，为空且有 `task_id` 时经 `O-02` 反查（不暴露 attempt）→ 仍为空时 API-88 返回 200 空态（`visit` 为行轮次、`sessionLinked:false`），API-89 抛 `SessionNotLinkedError`；不调用 client 新端点、不做能力门禁。
- **能力门禁**：仅在已有关联根 session、准备调用 client 新端点时检查 `scheduler.presence([clientId])`：未 poll/无 `lastPollAt` → `ClientUnsupportedError("subagent-observability","client_not_seen")`，未声明能力 → `capability_missing`（409 `client_unsupported`）；旧 client 不调用新端点、不阻塞主 session/run 轮询；无 session 空态不门禁。
- **visit 窗口**：`since = run_node.created_at`（历史行缺值回退 `dispatched_at`）；`until = run_node.finished_at`（非空时），否则取同节点更大 visit 行的最小 `created_at`，否则不传上界；转为 ISO-8601 UTC 作为 `createdAfter`/`createdBefore` 传给 client。同 visit 多次 attempt/确认续跑沿用同一行 `created_at`（全部子代理归该 visit）；新 visit 用下一行 `created_at` 隔离复用同一根 session 的前序子代理。`RunNodeRow`/`NODE_COLUMNS` 只读补充既有 `created_at` 列，不迁移 schema。
- **DTO 剥离**：显式白名单映射 `RunSubagent`/`RunSubagentEvent`，不信任未知字段；事件 `tool` 仅 `name/status/input/output`、`usage` 仅四 token、`error` 仅 `code/message/truncated/originalBytes`、`data` 仅 `turn/step`；`tool.input` 等结构递归丢弃 `sessionId`/`attemptId`/`childId`/`rootSessionId` 键（防御性，适配器已先剥离）。
- **错误映射**：client 4xx 透传状态/`error.code`/白名单 details（`subagent_not_found`、`observation_gone`、`subagent_gone`、`subagent_unreadable`、`validation_error` 等）；client 401 → 502 `client_observability_unauthorized`；client 5xx/超时/不可达 → 504 `client_observability_unavailable`；非法响应/缺字段 → 502 `client_observability_invalid`；错误类不新增。
- **只读**：不落库、不写 `FileStore`、不缓存响应；`API-50`–`API-53` 的解析/查询/DTO/错误语义保持不变。

## 4 状态机与不变量

### 4.1 run 状态机

```
start ──▶ queued ── 取得执行位 ──▶ running ── 节点结算后仍可继续 ──▶ queued
              ▲                      │
              │                      ├─ 人工判断 ──▶ waiting_confirm / waiting_resume ── 答复 ──▶ queued
              │                      └────────────── 终态 ──────────────▶ done
              └── 新 run / 答复 / 被更高优先级让出 ──┘
```

- `created`：保留但本期启动流程直接写 `queued`，不再作为正常状态。
- `queued`：当前节点已就绪，等待所属工作区的执行位；包含新 run、被答复后等待执行位的 run，以及因更高优先级 run 让出的 run。
- `running`：已取得工作区执行位，当前节点任务已交给 `CMP-scheduler`。task 是否真的被 client 领取、是否在等 client 容量或前置取消任务结算，以调度器为准。
- `waiting_confirm`：当前节点 `waiting_confirm`，无任务在跑，不占执行位。
- `waiting_resume`：当前节点因超时/外部可续跑中断/人主动暂停而等待继续，无任务在跑，不占执行位；当前节点 `interrupt_kind` 区分原因（旧/缺失按 `timeout` 归一），`finished_at` 为空，不归档；见 §4.16。
- `done`：终态，`outcome` 一次写入，不再改变；`archive_state` 可继续从 `pending` 变 `stored`/`failed`。进入 `done` 的同一事务把 `workflow_id`/`harness_id` 与该 run 全部 `run_node.expert_id` 置空，历史展示改用快照列。
- 同一 `instance_id` 最多一个 `running` run（数据库部分唯一索引）；`queued`/`waiting_confirm`/`waiting_resume` 可以同时有多个。选择顺序见 §2 不变量与 §4.3。

### 4.2 run_node 状态机

```
queued ──取得工作区执行位──▶ dispatched ──result──▶ succeeded ──▶ 推进
  ▲
  ├─ confirm 节点等待人工 ──▶ waiting_confirm ──pass──▶ succeeded
  │                                          └─reject─▶ rejected ──▶ 回退
  ├─ 确认点等待人工 ──▶ waiting_confirm ──decide──▶ queued（pending_answer）
  ├─ timeout / external（清单内，均带 sessionId）──▶ waiting_resume ──resume──▶ queued（同一 task）
  ├─ 人经 cancel{mode:"pause"} ──▶ waiting_resume(manual_pause) ──resume──▶ queued（同一 task）
  ├─ review fail ──▶ rejected ──▶ 回退目标 queued
  └─ 任意节点失败/取消 ──▶ failed ──▶ run 终态
```
- 节点一旦 `dispatched`，等待结果或重派；只有超时/清单内外部可续跑中断（均带 `sessionId`）或人主动暂停进入 `waiting_resume`，由人工续跑；无 session、未命中清单与普通 `cancelled` 仍终态，见 §4.16。
- 确认点（agent/review 发起的 `confirmation_request`）的 `decide` 不结算节点：节点回 `queued` 并写 `pending_answer`，取得执行位后再派发同一节点的新 task；`confirm` 节点的 `decide` 才结算 `succeeded`/`rejected`。
- `waiting_resume` 的 `resumeNode` 把节点置回 `queued`（保留 `task_id`、`session_id`）；取得执行位后再由 `resumeTask` 重开 attempt。

### 4.3 推进规则

1. 取 `current_node_id` 的下一条 `seq` 出边目标；`start` 从冻结图快照中唯一的 `start` 节点开始。
2. 目标为 `confirm`：不入队，写 `run_node(waiting_confirm)`；`auto_confirm` 为真则直接 `succeeded` 并继续推进（审计字段记 `auto`）。回退重跑会把路径上的节点（含 `confirm` 自身）预建为 `queued`；再次进入 `confirm` 时先把该行推进为 `waiting_confirm`（保留 `enter_reason`），再按 `auto_confirm` 决定等待或自动通过。
3. 目标为 `end`：节点进入 `queued`，取得执行位并成功后 `run.done(succeeded)`，`final_message` 取该节点结果的 `message`。
4. 普通/`review` 节点：按 §4.4 组装 prompt，读节点专家 `skillIds`；取得工作区执行位后 `scheduler.enqueue`，写 `run_node(dispatched, taskId)`；`attempt` 以调度器返回为准，不在本表落第二份。
5. 没有出边且不是 `end`：`run.failed(missing_out_edge)`（保存校验应已拦截，运行期兜底）。
6. 节点结算、人工答复、启动或取消后，对所属 `instance_id` 执行一次选择：没有 `running` run 时，按 `answered_at` 升序 → `continuation_at` 降序 → `queued_at` 升序取当前 `queued` run；一次只选择一个/工作区，选中后把 `answeredAt`/`continuationAt` 冻结到任务。没有 `queued` run 时保持等待。
7. 已取得执行位的节点不因新答复中途让出；新答复在下一个节点结算后的选择中参与比较。`waiting_confirm` / `waiting_resume` 释放执行位，其他 `queued` run 可被选中。
8. 同一工作区有多个 `queued` run 时，当前 run 的连续执行（`continuation_at` 最新）优先于其他就绪 run；已答复 run（`answered_at`）优先于连续执行。

### 4.4 prompt 组成

按固定顺序拼接，全部为纯文本（`prompt` 对 client 仍 opaque）：

```
[agent-flow工作流任务]
本次任务执行相关记录的 task-space：<taskSpacePath>
读取 <task-space>/intent.md 作为本系列任务运行的目标与约束，方便后续其他任务了解情况。
[输出要求] 无特别要求，跟随Skill执行。   （仅节点专家有绑定技能时）
[初始资料] 本次启动带 <N> 个初始资料（图片 <I> 个、附件 <A> 个），位于 <task-space>/inputs/：
- <name>（<mediaType>，<sizeBytes> 字节）
（若 I > 0）图片需要用 read_image 读取上面的绝对路径；同一张图只读一次，不要凭文件名猜测内容。
（若 A > 0）附件按上面的绝对路径读取，不要凭文件名猜测内容，也不要修改原文件。
（首节点追加：把这份清单写入 intent.md 的「初始资料」一节。）
[确认通道] ...（仅 agent / review 节点；文案见下方说明）
[本次进入] 节点「<被驳回节点名>」判定 fail，本节点第 <visit> 次进入（被回退重跑）。
驳回理由：<被驳回行的 verdict.reason，截断 300 字符>

（以下专家块仅首次进入输出）
[专家]
名称：<expert.name>
角色：<expert.role>
性格：<expert.persona 按序用「、」连接>
职责范围：
<expert.duty（Markdown，含分节标题）>
```

- start 节点把中间那句换成「把下面的诉求原文写入 `<taskSpacePath>/intent.md`，再开始执行」，并追加 `[启动诉求原文]`（受 `maxPromptBytes` 约束）。
- `[初始资料]` 只在 run 有绑定初始资料（图片或通用附件）时出现；N = 绑定总数，I/A 由 `mediaType` 是否属于 4 种图片闭集区分（未知/旧值按附件处理）；图片-only 时仅输出 `read_image` 提示，附件-only 时不出现 `read_image`，混合时两段都输出；所有节点都带同一份清单，首节点额外要求写入 `intent.md`。
- 节点专家没有绑定技能（`skillIds` 为空）时，`[输出要求]` 降为 `无特别要求。`，不输出「跟随Skill执行」：DSH 对空技能目录已明确要求「不要从空目录推断技能」，prompt 不能再把模型推向 skill 工具。
- 不写工作流名、节点名、工作目录与目录规范：工作目录由 DSH 的运行上下文提供，产物归属与判定标准由技能（若有）与专家职责承载。
- `[确认通道]` 按节点类型输出，两段文案互斥：
  - `agent`：`仅严重场景调用 mcp__agentflow__confirm：契约变更、规则突破、不可逆/外部副作用、P0/P1、用户意图冲突、关键信息缺失；普通决策按 auto-confirm §2 默认确认，不打断人。`
  - `review`：`评审节点仅在「必须澄清已 accepted 需求/契约口径，且该口径直接决定 verdict」时调用 mcp__agentflow__confirm；不得把评审判断本身交给人，不得用 confirm 代替 review_verdict；一次一个问题；回答后仍须自行提交 verdict。`
- 专家块空字段整行省略；`职责范围` 单独起行后原样输出 Markdown，不再拆成「职责 / 验证顺序 / 注意事项」三行。技能清单与使用顺序不进 prompt（清单由 DSH 技能目录注入，顺序只作人工查看）；prompt 只用节点专家的 `skillIds` 是否为空决定要不要输出「跟随Skill执行」，不列技能名。
- `[本次进入]` 块只在回退重跑时出现：`run_node.enter_reason` 只存指针 `{kind, from, fromVisit}`，理由正文按指针回查被驳回行的 `verdict`，不复制第二份；head 写明「本节点第 <visit> 次进入」；confirm 驳回渲染成「人工在「<节点>」节点驳回」+「驳回意见」。
- **专家块在本次派发为新 session 时输出**。首次进入输出；回退重跑（`entry` 存在）且节点 `resetContextOnReentry` 未开启（缺省/`false`）复用上一轮 session、与人工确认续跑（`confirmation` 存在）一样不拼专家块；开启重置的回退重入使用新 session，重新装配 `[专家]` 块并保留任务头、输出要求、确认通道、初始资料与 `[本次进入]`（专家块仍位于增量块之后、前有空行，与首次进入一致）。Skill 集仍按节点专家的 `skillIds` 随任务下发。`composeNodePrompt` 增加可选 `includeExpertBlock?: boolean` 显式控制专家块，缺省沿用 `entry === undefined && confirmation === undefined`；派发层按是否新 session 显式传入。
- 回退重跑默认（缺省/`false`）取同节点 `visit-1` 行的 `session_id`、人工确认续跑取当前等待行的 `session_id` 作为 `TaskRequest.resumeSessionId`；来源为空属于不变量破坏 → 当前节点 `failed(session_missing)`、run 失败，不新建 session 降级。回退重入节点 `resetContextOnReentry === true` 时不读取上一轮 `session_id`、不传 `resumeSessionId`、不触发 `session_missing`，由执行面新建 session；结果回传的新 session 标识写入本轮（新 `visit`）`run_node.session_id`，旧 `visit` 行不变。节点字段取自启动时冻结的 `graph_snapshot`，仅覆盖回退重入，确认点续跑与超时续跑不变。

- 不注入上游节点的消息正文；跨节点上下文靠 task-space 文件。
- `confirm` 不组装 prompt、不入队。
- 组装结果超过 `maxPromptBytes` → 启动/推进失败（`PayloadTooLargeError`），不截断。
- 节点超时取配置 `run.default_timeout_ms`（默认 3600000，即 60 分钟；本机部署可覆盖为 86400000），本期不支持按节点配置覆盖（待定）。

### 4.5 判定与回退

1. `review` 结果结算只取 `TaskResult.signals` 中最后一个合法的 `review_verdict` 信号（`verdict` 必须是 `pass`/`fail`）；没有合法信号 → `run_node(failed, verdict_invalid)`、`run.failed`。`message` 只作叙述，不参与判定。
2. `pass` → `succeeded` → 推进 seq。
3. `fail` → `rejected`：在冻结图中找该节点唯一 `rollback` 出边；无 → `run.failed(missing_rollback_edge)`。目标必须是当前节点的祖先（按 seq 入边回溯），否则 `run.failed(invalid_rollback_target)`。
4. 回退：`current_node_id = 目标节点`，目标节点下次执行时 `visit = 该节点历史最大 visit + 1`；目标到 `review` 之间的节点依次重跑，各自 `visit+1`，新行写入同一个 `enter_reason` 指针（指向被驳回行），派发时渲染成 prompt 的 `[本次进入]` 块。每个重跑节点默认取自己 `visit-1` 行的 `session_id` 作为 `resumeSessionId` 续跑；review 节点自身重入时同样续跑自己的上一轮 session。节点快照 `resetContextOnReentry === true` 时该节点改为以新 session 进入（不传 `resumeSessionId`、不读取上一轮 session、重新拼专家块，见 §4.4），不影响回退目标、路径、`visit` 与 `enter_reason` 指针。上一轮 `session_id` 缺失仅在节点未开启重置时导致当前节点 `failed(session_missing)`、run 失败；开启重置时不因上一轮缺 session 失败。回退路径上各重入节点按自身配置独立生效、互不传递。
5. 回退重入不设固定轮次上限：同一节点每次重入仍按 `visit+1` 建行、旧行保留，`visit` 只受数据库 `visit >= 1` 约束；不因重入次数触发运行失败。
6. `confirm` 决策：`pass` → `succeeded` → 推进；`reject` → `rejected` → 按第 3–5 条回退。
7. `review` 派发时 `TaskRequest.resultSignal.kind = "review_verdict"`，并额外下发 `TaskRequest.confirmation`（`kind=confirmation_request`、`required=false`）；schema 见 §4.9。

### 4.6 失败与取消

| 情形 | run_node | run | 后续 |
|---|---|---|---|
| 结果 `failed`（未命中外部可续跑清单/内部确定性失败/无 session 等） | `failed` | `failed` | 停在此节点，不自动重试（`OQ-28`）；默认终止 |
| 结果 `timeout` 或超时类（`class=timeout`/超时码）且有 `sessionId` | `waiting_resume(interrupt_kind=timeout)` | `waiting_resume` | 人工 `resumeNode`（可带可选提示词）：同一 task 重开 attempt，继续同一 session |
| 结果 `failed` + `class=runtime` + `error.code ∈` 外部可续跑清单且有 `sessionId` | `waiting_resume(interrupt_kind=external)` | `waiting_resume` | 保留结果 `error`/`message`；人工 `resumeNode` 同上；清单与扩展入口见 §4.16 |
| 结果 `timeout`/外部可续跑但无 `sessionId` | `failed` | `failed` | 与既有超时无 session 一致，不新建会话/不伪造 session |
| 人主动 `cancel {mode:"pause"}` | `waiting_resume(interrupt_kind=manual_pause)`（或 queued 窗口撤回/确认答复退回，见 §4.16） | `waiting_resume` 或 `waiting_confirm` | 保留 `task_id`/`session_id`，`error={code:"manual_pause",message}`；可带/不带提示词续跑或彻底终止 |
| 暂停后迟到结果 | 按实际结果优先，见 §4.16 | 按实际结果 | `cancelled` 保持人工暂停等待并补写 session；`succeeded` 清临时等待后推进；`timeout`/外部可续跑更新 `interrupt_kind`/error/session；其他失败终态 |
| 结果 `cancelled` | `failed(cancelled)` | `cancelled`（若由 cancel 触发） | 不再推进 |
| review_verdict 缺失/非法 | `failed(verdict_invalid)` | `failed` | 停在此节点 |
| 回边缺失/目标非法 | `failed` | `failed` | 保存校验应已拦截，运行期兜底 |
| 回退重跑缺少上一轮 session（节点未开启重置） | `failed(session_missing)` | `failed` | 不变量破坏；不新建 session、不续跑 |
| 回退重跑开启 `resetContextOnReentry` | 新 session 派发 | — | 不读取上一轮 session，不触发 `session_missing`；正常新建 session |
| 推进异常（结果已结算） | 保持已结算状态 | `failed(advance_failed)` | 不回滚结果；`P-02` 仍返回 `accepted=true`，client 不重报 |
| 取消 | 当前节点 `failed(cancelled)` | `cancelled` | 节点 `dispatched` 时只 `scheduler.cancelTasks([taskId])`，不取消同工作区其他 run；随后触发工作区选择 |

- 推进异常只发生在结果已接受并结算之后：不回滚 `run_node`，把失败收敛为运行级 `advance_failed` 并写入 `error`，运行进入 `done` 释放工作区执行位；`P-02` 不回 4xx，避免 client 重报后拿到 `accepted=false` 丢结果。
- 选中 run 的派发因领域错误失败时同样收敛为该 run 的 `advance_failed`，工作区继续选择下一条候选；基础设施错误向上传播，不把失败记到其他 run。
- 取消以任务结算为准：run 先置 `cancelled`，client 随后回报 `cancelled` 时不再改变 run 状态（`S-08` 首份为准）。
- 归档失败不改变 run 终态。

### 4.7 归档

1. run 进入 `done`：**只有存在成功结算节点**（`run_node.state='succeeded'`）时置 `archive_state = pending`；从未成功过的取消/失败 run 置 `none`，不下发归档指令（客户端本地没有可打包的 task-space）。
2. `archiveRequestsFor(clientId)` 返回 `pending` 且属于该 client 的 run；`poll` 按电平持续下发。
3. `storeArchive` 落盘 `history/<instanceId>/<runId>/task-space.tar.gz`、把该 run 已有的日志副本复制到同目录 `logs/<nodeId>-<visit>-a<attempt>.jsonl.gz`，并置 `stored`；`ackArchived` 后不再下发。
4. `storeArchive` 失败（超限/解包非法）置 `failed`，不再自动重试；运维处理。
5. **超时降级**：`pending` 且 `finished_at` 超过 `archivePendingTtlMs`（默认 10 分钟）仍未被确认 → 置 `failed` 并停止下发，避免客户端离线或本地目录被删导致电平长期空转；之后 client 若真的补传，`storeArchive` 仍会把状态改回 `stored`。

### 4.8 并发与恢复

- **单飞**：`advance` / `handleTaskResult` / `decide` / `cancel` 按 `runId` 进程内串行（`Map<runId, Promise>`）；工作区选择按 `instanceId` 进程内串行（`Map<instanceId, Promise>`），避免同一 run 的并发推进与同一工作区选中两个 run。取消在读写目标 run 前先取得所属工作区锁，避免与跨 run 的选择竞争而把已取消 run 再次派发。
- **跨 run**：同一 `instance_id` 同一时刻最多一个 `running` run（数据库部分唯一索引兜底），多个 run 可在 `queued` / `waiting_confirm` / `waiting_resume` 并存；不同工作区独立选择、可按 client 容量并行。fan-out 在同一 run 内并发多个任务（第二期）暂未放开，调度器当前对带 `runId` 的任务按实例串行。
- **重启恢复**（`resumePending`）：扫描 `queued` / `running` / `waiting_confirm`；`waiting_resume` 不自动续跑，保持等待。
  - 运行中的当前节点 `dispatched` 且有 `taskId` → `scheduler.inspect(taskId)`：`done` 则用结果补结算再推进；`queued`/`dispatched` 则等待（调度器 `S-02` 会重派）；
  - `queued` run 不重新构造任务，只按已持久化的 `queued_at`/`answered_at`/`continuation_at` 触发工作区选择；
  - 运行中但节点已是 `queued` → 视为当前 run 继续，写 `continuation_at` 并参与选择；
  - `waiting_confirm` / `waiting_resume`（含 `manual_pause`）→ 保持等待，不自动决策/续跑/终止；`waiting_resume` 等人工 `resumeNode` 或停止。`queued` 待续跑行的 `run_node.resume_prompt` 已持久化，恢复选择取得执行位后仍携带原提示词重开；已暂停的 `dispatched` 任务由调度器对账（`cancelSettleMs`）自行结算 `done(cancelled)` 并保留暂停标记。
  - 恢复不重建队列顺序：优先级事实全部在数据库，不依赖进程内存。

### 4.9 结果信号与临时确认点

- `agent` 节点派发时 `TaskRequest.resultSignal.kind = "confirmation_request"`；`review` 节点 `resultSignal.kind = "review_verdict"`，并额外下发 `TaskRequest.confirmation`（同一 schema，`required=false`）。契约由 `signals.ts` 的 `REVIEW_VERDICT_SIGNAL` / `CONFIRMATION_SIGNAL` / `REVIEW_CONFIRMATION_SIGNAL` 定义，调度器把两个契约一起冻结到 `task.result_signal`，视为 opaque JSON 持久化。
- `TaskResult.signals` 只在 `succeeded` 时应用，且**确认优先**：
  - `confirmation_request` → 当前 `run_node` 与 run 置 `waiting_confirm`，保存 question/context/options 与 `session_id`；不推进、不结束。该分支对 `agent` 与 `review` 相同；`review` 的确认发生时不结算 verdict、不产生 verdict。
  - `review_verdict` → §4.5。`review` 同样可以只回 verdict；没有确认信号时行为与之前一致。
- 人工 `decide(pass|reject, comment)` 对确认点都**不结算节点、不推进/回退**：把答复冻结到 `run_node.pending_answer`，节点进入 `queued`、run 进入 `queued`（`answered_at=now`）；取得工作区执行位后，用 `row.session_id` 作为 `TaskRequest.resumeSessionId` 创建同一节点的新任务；`task_id` 替换、`visit` 不变；prompt 追加 `[人工确认]`（问题、决定、comment），契约仍按节点类型重新下发（review 仍带 `review_verdict` + `confirmation`）；续跑时不再拼 `[专家]` 块。model 在同一 session 继续，最终结果再走正常结算。
- 确认的 `pass`/`reject` 都只是评审/agent 的输入，不是 verdict；`review` 回答后仍须自行提交 `review_verdict`。无答复时保持 `waiting_confirm`，不自动 pass；取消按 §4.6 收敛，不写「已通过」。
- `decide` 的 `reject` 对确认点表示“拒绝意见”，不是节点失败；只有 `confirm` 节点的 reject 走回退。
- 确认点等待期间没有在跑任务，调度器任务已 `done`；答复冻结在 `run_node.pending_answer`，取得执行位前不创建新 task。
- 若 `row.session_id` 为空，`decide` 返回 `InvalidStateError`（无法续跑），不偷偷新建 session。

### 4.10 启动诉求与提示词历史（只读）

- **最初请求**：`RunDetail.intentMarkdown` 直接取 `workflow_run.intent_markdown`，启动时冻结，与 start 节点 prompt 的 `[启动诉求原文]` 同源；只随 `RunDetail` 返回（列表不带），上限 256 KiB。UI 不读 task-space 的 `intent.md` 兜底。
- **提示词历史**：一条 item 对应 `task` 表一行（一次实际下发），不是只看 `run_node.task_id`。`run_node.task_id` 只保留该 visit 最后一次下发；确认点续跑会替换锚点，旧 task 仍在。
- **visit 归属**：以每个 `run_node` 行的当前 `task_id` 为锚点，把「上一锚点之后、本锚点之前（含）」的 task 归入该 visit；同一 visit 因此可以有多条。锚点之后多出的 task（派发已提交、节点行读取更早的竞态）归最后一轮，不丢弃。锚点指向的 task 已不存在则跳过该锚点。
- **run 归属**：`task.run_id` 在入队时冻结（来源 run.id），`listTaskPrompts` 按 `run_id + node_id` 读取；同一工作区重叠 run 不再用时间窗区分。历史任务在迁移时按 `run_node.task_id` 锚点或 `task_space_path = workflow_run.task_space_path` 回填，匹配不到的旧任务不进入 run 提示词历史。
- **原文**：`prompt` 原样取 `task.prompt`，不在读取时重新 `composeNodePrompt`，避免专家/工作流演进后历史漂移；不摘要、不截断、不缓存。`resumePrompt` 取 `task.resume_prompt` 当前值（`scheduler.listTaskPrompts` 返回的 `TaskPromptView.resumePrompt`；原 `prompt` 不因续跑提示词改写）；每次 attempt 的提示词快照保留在 `task_attempt.resume_prompt` 审计，不在列表端点展开。
- **状态时序**：`state` 是调度器 task 的当下值，允许比 run 详情晚一拍；调试面接受，不在读取时做状态推断。
- 节点不在图快照 → `NotFoundError`；节点在图中但从未派发（含 `confirm`）→ `items: []`，不是 404。
- 本轮不提供 `visit` 过滤、分页、搜索或下载；同一实例重叠 run 的提示词隔离已由 `task.run_id` 完成。

### 4.11 列表提交内容预览（只读派生）

- `RunSummary.intentPreview` 由 `intentPreviewOf(row.intent_markdown)` 在响应映射阶段生成；`RunDetail` 继承同一字段，并与 `intentMarkdown` 同源。列表仍不返回 `intentMarkdown`。
- 唯一来源是 `workflow_run.intent_markdown`（启动时冻结）；不新增表/列/缓存，不访问网络，不另存摘要。
- 生成规则：统一换行；去掉代码围栏，以及标题、引用、列表、分隔线/表格分隔行的前缀；去掉 HTML 标签、行内代码反引号与粗斜体/删除线/链接标记；图片与链接保留可读文字，代码块内容按纯文本保留。连续空白折叠为一个空格，单行输出。
- 清洗后为空而原文非空时，退回「原文折叠空白」结果；原文为空或只有空白时返回 `""`，不回落默认文案。
- 超过 160 个 Unicode 码点时，按字素边界截到最多 159 个码点并追加 `…`，总长不超过 160；不切分代理对与组合字符。
- 长度与格式是展示约束，不改变 `intentMarkdown` 的完整原文语义，也不新增错误码；过滤、分页、排序与 `total` 均不受影响。旧客户端忽略该字段；字段缺失时由 UI 显示占位，不回调详情做 N+1。
- 生成函数是纯函数，位于 `src/components/run/intent-preview.ts`；预算是列表每条最多 160 个字符（最坏约 480 B UTF-8），不增加请求数。

### 4.12 列表提示词检索、创建时间段与发起方派生（只读）

- **入口校验**（`http-gateway` `API-44`）：`q` 重复传取最后值，`trim()` 后空串视为未提供；trim 后按 Unicode 码点计数超过 200 → `400 validation_error`（`details.field="q"`）。`createdFrom`/`createdTo` 重复传取最后值；必须匹配带显式时区（`Z` 或 `±HH:mm`）的 ISO-8601/RFC 3339 日期时间，并做有效日期（含闰年）、时刻（00–23/00–59/00–59）与合法时区偏移（最大 `+14:00`）校验；空串或任一非法 → `400 validation_error`（`details.field` 为对应参数）；两侧均合法且按纳秒精度比较 `createdFrom > createdTo` → `400 validation_error`（`details.field="createdTo"`）。校验在 `routes/run.ts#listRuns` 完成，`RunQuery` 携带已校验值；既有 `state`/`workflowId`/`clientId`/`workspacePath`/`sort`/`hidden`/`limit`/`offset` 语义与错误不变。
- **SQL 过滤**（`store-run-read.ts#listRuns`）：`q` 使用 `intent_markdown ilike $n escape '\'`，参数 `%${escapeLike(q)}%`（复用 `core/kernel/sql.ts#escapeLike` 转义 `\`、`%`、`_`，参数化防注入）；`createdFrom` 为 `created_at >= $n::timestamptz`、`createdTo` 为 `created_at <= $n::timestamptz`（按 UTC 闭区间，数据库原生处理偏移与微秒）。与既有条件在同一 WHERE 按 AND 组合；`count(*)` 与分页查询共用条件与参数，`total` 为过滤后总数；默认排序 `created_at desc, id desc` 与 `sort=queue` 分支不变。不新增索引或迁移（`REQ-0105-OQ4`）。
- **发起方派生**（`store-run-read.ts#listRunInitiators` + `store-view.ts#toRunSummary`）：`RUN_COLUMNS` 增加 `created_by`。触发器来源按当前页 `runIds` 一次批量查询 `trigger_execution`（`select distinct on (run_id)`，`order by run_id, started_at desc nulls last, id desc` 每 run 取 1 条）并 `left join trigger_definition`/`predefined_task` 取当前名称；查询次数固定为 1（与页大小无关），不放大行数、不修改 `count(*)`/分页，也不逐条查询或回调详情。
- **判定**：存在 `trigger_execution.run_id = run.id` 关联或 `created_by='trigger'` → `initiatorType="trigger"`；否则 `created_by` 非空白 → `"manual"`；否则 `"unknown"`。`initiatorActor` 为原始 `created_by`（可 null，不做归一化）；`triggerId`/`predefinedTaskId` 仅在关联命中时返回；`triggerName`/`predefinedTaskName` 取当前名称，定义缺失或关联被级联删除时为 null（空字符串归一为 null；`created_by='trigger'` 仍判为 `trigger`）。重命名触发器/预定义任务后返回新名称（非启动快照）。触发器手动「立即执行」不写 `trigger_execution` 并以调用方 actor 发起，按 `manual` 展示且不伪造触发器名（已知限制）。
- **详情与列表同源**：`queries.ts#get` 对 `runId` 调用同一批量查询（1 条），`detailOf` 复用 `toRunSummary(row, initiator, timing)`；`RunDetail` 继承同一组 6 字段。`GET /runs/{id}` 与 `API-44` 列表对同一 run 的发起方字段一致。

### 4.13 列表/详情耗时派生（只读）

- **字段与类型**：`RunSummary` 新增 `durationMs`（number，必返）、`agentRunMs`/`humanWaitMs`/`otherWaitMs`（number|null）；均为整数毫秒、非负并四舍五入；`RunDetail` 继承同字段。旧客户端忽略新字段，不回退旧语义。
- **数据来源**：`workflow_run.created_at`/`finished_at`/`state`/`auto_confirm`/`answered_at`（仅 queued 窗口读取）、`run_node.node_type`/`state`/`task_id`/`error`/`pending_answer`/`dispatched_at`/`created_at`/`finished_at`、`task.run_id`/`node_id`/`state`/`attempt`/`created_at`/`finished_at`/`answered_at`、`task_attempt.task_id`/`attempt`/`dispatched_at`/`settled_at`；全部只读，不落库、不迁移、不改写入路径。
- **派生模块与查询**：纯函数在 `src/components/run/run-timing.ts#computeRunTiming`，映射在 `store-view.ts#toRunSummary(row, initiator, timing)`；只读查询在 `store-run-read.ts#listRunTimingNodes`/`listRunTimingTasks`/`listRunTimingAttempts`。列表在一次 `count(*)` + 分页查询 + 发起方批量查询之后，按当前页 `runIds` 固定追加 3 条批量查询（`run_node`、`task`（`run_id ∈ runIds ∪ 锚点 task_id`）、`task_attempt`）；详情复用已加载的 `nodes`，固定追加 2 条（`task`、`task_attempt`）。查询次数与页大小/行数无关，不逐条调用详情（无 N+1）。同一响应只取一次 `now` 并传给所有 run。
- **公式**：
  - `durationMs = round(max(0, (state='done' ? finished_at : now) - created_at))`。
  - `agentRunMs`：归属 task 集合 = `task.run_id = run.id` ∪ 该 run `run_node.task_id` 锚点；对每个 task 按 attempt 升序累计：已结算（`dispatched_at`/`settled_at` 均非空）加 `max(0, settled_at - dispatched_at)`；当前 attempt 且 `task.state='dispatched'` 且 `settled_at` 为空加 `max(0, now - dispatched_at)`；非当前 attempt 未结算（如 requeue 关闭）或 `dispatched` 却无当前 attempt 行 → 证据不完整，整字段 `null`。非 `confirm` 节点显示执行过（`state ∈ dispatched/waiting_confirm/waiting_resume/succeeded/rejected/failed` 或 `dispatched_at`/`task_id` 非空）但无任何可归属 task（含锚点缺失）→ `null`；无任何执行证据（如刚创建/排队）计 0；`confirm` 节点不派发 task，不计入。
  - `humanWaitMs`：按 visit 聚合，任一区间证据缺失 → 整字段 `null`。`waiting_resume` 的超时/外部中断/人工暂停等待均沿用既有公式（按已结算前序 attempt 的 `settled_at` → `task.answered_at`/`now`）；暂停任务尚未结算或无前序 attempt 证据时返回 `null`，不估算；≥2 次已结算前序 attempt 仍返回 `null`（既有 `REQ-0105` 限制，见 §4.16）。① `confirm` 节点：忽略 `queued` 预建未到达行；`auto_confirm=true` 自动通过不计；否则 `wait_end = finished_at ?? (state='waiting_confirm' ? now : null)`，`wait_start = max(node.created_at, 该 run 其它节点中 finished_at ≤ wait_end 的最晚 finished_at)`，加 `max(0, wait_end - wait_start)`（修正回退重入预建 `created_at` 过早）。② 非 `confirm` 节点：同一 visit 按 `(created_at, id)` 排序的相邻 task `(prev, next)` 加 `max(0, next.answered_at - prev.finished_at)`；`waiting_confirm` 取最后 task 加 `max(0, now - last.finished_at)`；等待期间取消（节点 `failed` 且 `error.code='cancelled'`）加 `max(0, node.finished_at - last.finished_at)`。③ 超时等待继续：`k = task.attempt`，`settledPrior = attempt < k 且已结算`；`settledPrior.length ≥ 2` → `null`（早期恢复决策不可还原）；`k ≥ 2` 且 `settledPrior.length === 1` 加 `max(0, task.answered_at - settledPrior[0].settled_at)`；节点仍 `waiting_resume` 时取最后已结算 attempt 加 `max(0, now - lastSettled.settled_at)`（若同 task 有一次前序恢复，则两段累计）。④ 决策后等待工作区执行位窗口（节点 `queued` 且 run `queued`）：确认点答复冻结（`pending_answer` 非空）加 `max(0, run.answered_at - last.finished_at)`；超时续跑已决策未 reopen（`task_id` 非空、`pending_answer` 空）加 `max(0, run.answered_at - 最后已结算 attempt.settled_at)`，避免把决策后的排队误计入人工或丢失已截止的等待。
  - `otherWaitMs`：`agentRunMs` 与 `humanWaitMs` 均非 null 时 `round(max(0, durationMs - agentRunMs - humanWaitMs))`（工作区排队、调度/派发、客户端取任务等待等），否则 `null`；所有区间下限 0，不出现负值。
- **历史限制与 `null`**：requeue/未结算关闭的 attempt、≥2 次已结算前序 attempt（≥2 次超时恢复）、历史 `task.run_id` 缺失且非当前锚点、关键时间戳缺失时对应字段返回 `null`，不估算、不显示 0、不做历史回填。
- **只读定位**：与 `intentPreview` 同属响应期只读派生，不新增字段落库、不新增事件表；查询次数与页大小无关。

### 4.14 Dashboard 统计聚合（只读）

- **入口与返回**：`RunService.getDashboardStats(query)`（`src/components/run/stats-queries.ts`）按契约 [`dashboard-stats-v1`](../../../../../docs/design/contracts/dashboard-stats-v1.md) §3–§4 返回 `DashboardStats`（`overview/execution/timing/tokens/assets/schedule`）；`http-gateway` `routes/stats.ts` 只负责 GET 校验与参数解析/错误字段，不做聚合。
- **查询与只读**：同一请求 `clock.now()` 只取一次作为统一 `now`（`window.to`/`generatedAt`/进行中耗时上限）。按窗口与冻结 ref 过滤读取运行（包含 `hidden` 与已归档，不 join 当前工作流/Harness/专家名称），再按 `runIds` 批量读取 `run_node`、归属 `task`（`task.run_id ∈ runIds ∪ run_node.task_id` 锚点）、`task_attempt`、`task_usage`，最后固定读取全库 `collectedSince` 与 `assets`/`schedule` 快照。有运行固定 8 条只读查询、无运行 4 条，与运行/节点/任务数量无关，无逐条详情 N+1；不写任何表。
- **窗口与分桶**：`24h`/`7d`/`30d` 为 `[now-delta, now]` 闭区间；`all` 仅 `created_at <= now` 且 `window.from` 为选中运行最早 `created_at`（无运行 `null`）。`24h` 用 UTC 小时桶、其余用 UTC 自然日桶，桶起点为 `floor(from)` 至 `floor(to)`（包含边界半桶）；`execution`/`timing`/`tokens` 趋势均按所属运行 `created_at` 归属并零值补齐（`timing` 无样本维度为 `null`、`execution`/`tokens` 为 0）；`all` 无运行时趋势为 `[]`。
- **状态与成功率**：分布按固定枚举顺序返回全部项（含 0）；`successRate = succeeded / done` 四舍五入 4 位，`done=0` 为 `null`；分组成功率分母为分组内 `state='done'` 运行数，0 为 `null`。节点/任务分布与耗时均按运行归属集合统计（同一 task 只计一次）。
- **耗时**：运行维度直接对每个运行调用 `computeRunTiming`（§4.13 同一纯函数与同一 `now`），聚合只取非 `null` 样本；`DurationStats.avg` 为四舍五入整数毫秒，`p50`/`p90` 为 nearest-rank（升序第 `ceil(p*samples)` 个，1-based），`samples=0` 三值为 `null`。`nodeDurationMs` 取 `run_node` 行 `dispatched_at` 与 `finished_at` 均非空者 `max(0, finished_at - dispatched_at)`（含全部 visit/状态）；`taskDurationMs` 取归属 `task` 行同规则；缺任一端不计入样本、不估算。`timing.trend`/`byWorkflow`/`byExpert` 使用同一口径。
- **分组与 Top 10**：工作流按冻结 `(workflow_ref_id, workflow_name)` 分组、Harness 按 `(harness_ref_id, harness_name)` 分组；专家按冻结 `run_node.expert_name` 聚合并保留组内非空 `expert_id`（终态 `finishRun` 清空后同专家运行合并，`expertId` 可为 `null`，`expertName` 保留；`confirm` 无专家不计入）。各区块 `byWorkflow`/`byHarness`/`byExpert` 均最多 10 项，按主计数（运行分组为 `runs`、专家分组为 `nodeExecutions`）降序、名称升序、ID 升序稳定排序，同一分组在 `execution`/`timing`/`tokens` 顺序一致；无数据返回 `[]`。
- **token 与覆盖率**：读取归属任务的 `task_usage` 行逐行求和（多 `(task_id, attempt)` 行累加）；分量缺失按 0，`total_tokens` 为 0 而分量非 0 时按分量和补齐；`tasksSettled` 为归属 `task` 中 `state='done'` 且 `outcome IS NOT NULL` 的任务数，`tasksWithUsage` 为其中至少有一行 `task_usage` 的任务数（同 task 去重，与 `tasksSettled` 同口径），`ratio = tasksWithUsage/tasksSettled` 四舍五入 4 位、分母 0 为 `null`。`collectedSince` 为全库最早一条有效 token 用量对应任务 `finished_at`（不受窗口/筛选影响，无则 `null`）。`tokens.byWorkflow`/`byHarness`/`byExpert` 同时给出 token 合计与各自 `tasksWithUsage`/`tasksSettled`；按任务所属节点把用量归属到专家，无节点归属的用量不强行分配给专家（总量与专家合计差额体现）。
- **资产与调度快照**：`assets` 为 `workflow`/`expert`/`skill`/`harness`(含 `health` 闭集)/`tool`(status='available')/`trigger_definition`/`predefined_task`/`workspace` 的 `count(*)`；`schedule` 为 `workflow_run` 当前 `queued/running/waiting_confirm/waiting_resume` 计数（`pendingConfirmRuns=waitingConfirm`）与 `task` 当前 `queued`/`dispatched` 计数；均为全库当前快照，不受窗口/筛选影响。
- **边界**：不回溯历史 token、不含子代理内部消耗（`REQ-0104-OQ1`）；`task_usage` 由 `CMP-scheduler` 在结果被接受时写入（T3，幂等键 `(task_id, attempt)`，空值不写行、写入失败不影响结算），本方法只读；返回 numeric 聚合已全部转为 JS 非负整数/四舍五入整数毫秒。

### 4.15 初始资料媒体类型、映射、清洗与能力协商（2026-12-29）

- **媒体类型闭集（7 类）**：`image/png`、`image/jpeg`、`image/webp`、`image/gif`、`text/markdown`、`application/zip`、`application/octet-stream`；服务端按魔数优先与扩展名映射判定，不信任客户端声明的 `RunInputUpload.mediaType`/multipart `Content-Type` 或扩展名大小写；`sniffMediaType` 仍只识别 4 种图片魔数。
- **判定顺序**：空文件 → `ValidationError("file","文件不能为空")`（400）；超过 `maxInputFileBytes` → `PayloadTooLargeError("run_input_file_bytes", max, actual)`（413）；图片魔数优先（命中则图片类型并按既有规则对齐 `.png/.jpg/.webp/.gif` 扩展名）；非图片按清洗后基础名最后一个扩展名（`.` 非首位、非末尾点，ASCII 小写比较）：`md`/`markdown` → `text/markdown`（保留原扩展名/大小写），`zip` → `application/zip` 且要求 ZIP 魔数 `PK\x03\x04`、`PK\x05\x06`、`PK\x07\x08` 任一（不匹配 → 400 `validation_error`，`details.field="file"`，reason「ZIP 文件内容与扩展名不匹配」），其他/无扩展名 → `application/octet-stream`（保留原扩展名/无扩展名，不追加 `.bin`）。不执行、不解压、不展开 zip 内容。
- **名称清洗/长度/保留名/回退/去重**：路径取最后一段、去控制字符与 `<>:"|?*`（替换 `-`）、连续空白折叠、去首尾空格与开头连续点/末尾点；空/`.`/`..` 回退图片 `image`+扩展名、附件 `file`；附件保留清洗后名称/扩展名/大小写；长度 ≤120（有扩展名时截断 stem 保留扩展名、stem 不得为空；无扩展名直接截断，不拆代理对；扩展名本身 ≥120 的极端输入按整名安全截断）；Windows 保留名（`CON/PRN/AUX/NUL/COM1–9/LPT1–9` 按不含扩展名 stem 大写）加 `_` 前缀；`bindForStart` 传入 `used` 去重为 `stem-2.ext`/`stem-3.ext`（无扩展名 `stem-2`），截断后仍 ≤120 且保留扩展名，顺序按绑定顺序；`stageInput` 不传 `used`；名称不安全不抛错（清洗后仍安全即可），仅空文件/超限/ZIP 魔数不匹配/接口字段错误返回 400/413/415。
- **限制与接口语义不变**：图片/附件/混合列表共用 `runMaxInputFiles=8`、`runMaxInputFileBytes=8 MiB`、`runMaxInputBytes=20 MiB`（默认值未改）；错误码/`details.limit` 不变（`run_input_count`/`run_input_file_bytes`/`run_input_bytes`）；`POST /run-inputs` 201 `RunInputView`、`DELETE /run-inputs/{inputId}` 已绑定 409/未知 404、`GET /runs/{id}/inputs`、`/content` 返回原始字节 + `Content-Type: mediaType` + `X-Checksum-Sha256` + `no-store` 形状不变；绑定仍只校验数量/重复/暂存态/总量（缺失行沿用 `bindForStart` 400 `validation_error` `details.field="inputs"`，不因附件能力检查绕过）。
- **能力协商与旧 client 兼容**：能力 token `run-input-attachments`（新 `af-client` 在 poll 能力头固定声明 `run-inputs,run-input-attachments[,extra...]`，纯图片流程旧 client 不变）。`start` 先校验 `inputs` 形状（数量 ≤8、UUID、不重复），`refs.length>0` 时确保目标 client 已 poll 且声明 `run-inputs`（未见 → `client_unsupported`, `details={capability:"run-inputs", reason:"client_not_seen"}`；缺少 → `capability_missing`）；若引用暂存行中存在至少一个非图片 `media_type`，再校验 presence 声明 `run-input-attachments`，缺失/未见 → `409 client_unsupported`、`message="执行节点不支持该能力"`、`details={capability:"run-input-attachments", reason:"client_not_seen"|"capability_missing"}`，不建 run、不绑定、暂存行保持 `staged`；校验在事务之前，校验顺序固定 `run-inputs` 先于 `run-input-attachments`；纯图片启动只要求 `run-inputs`，不带 `inputs` 不检查能力；引用行不存在时不触发附件能力检查，交由 `bindForStart` 返回既有 400。
- **迁移与存储**：`db/migrations/0008_run_input_media_types.sql` 只向前删除并重建 `run_input_media_type_check` 为 7 值 CHECK，保留既有 4 类图片数据、不改表结构/索引/其他约束；迁移验证使用隔离临时数据库（不写共享库）。`stageInput` 写 `FileStore` 后插行，行失败补偿删除对象；绑定/读取/派发形状不变。详见根验证用例 `WS-TC-0123` 与 `T2-result.md`。

### 4.16 外部可续跑中断、续跑提示词与人工暂停/终止（`REQ-0115`，2027-01-01）

> 需求见根 [`REQ-0115`](../../../../../docs/requirements/REQ-0115-external-interruption-resume-and-human-pause-terminate.md)、跨项目验证用例 [`WS-TC-0129`](../../../../../docs/test_matrix/WS-TC-0129-external-interruption-resume-and-human-pause-terminate.md)；执行面消息与 client 消费见 [`executor-http-v3`](../../contracts/executor-http-v3.md) §11.14；本组件不新增 run/node 状态或结果/错误 class 闭集值。

**可续跑判定与扩展清单（唯一来源 `CMP-scheduler` 的 `resume-policy.ts`；默认终止）**

| 输入条件（`TaskResult`） | 节点/run | 条件 |
|---|---|---|
| `status="timeout"`，或 `error.class="timeout"`，或 `error.code ∈ {timeout,prompt_timeout,idle_timeout}` | `waiting_resume`（`interrupt_kind="timeout"`） | `sessionId` 非空且 `error` 非空；否则既有 `failed` 终态 |
| `status="failed"` 且 `error.class="runtime"` 且 `error.code ∈ {external_gateway_auth_failed,external_upstream_unavailable,external_network_failed}` | `waiting_resume`（`interrupt_kind="external"`），保留结果 error/message/session | `sessionId` 非空；否则既有 `failed` 终态 |
| 其他 `failed`（`prompt_failed`、workspace/asset/protocol/scheduler/internal、`verdict_invalid`、`advance_failed` 等） | `failed` + run `failed` | 未命中清单/未知/内部确定性失败默认终止 |
| 普通 `cancelled`（非人工暂停） | `failed(cancelled)` + run `done(cancelled)` | 既有语义不变 |

- 共享判定/常量从 `CMP-scheduler` 公开入口导入（`isResumableTimeoutError`/`isResumableExternalError`/`isResumableTaskError`、`RESUMABLE_*`、`RUN_INTERRUPT_KINDS`、`MAX_RESUME_PROMPT_BYTES`）；本组件不复制第二套清单。未来新增 case 仅扩展该清单与 client/UI/测试/文档，未命中始终默认终止（`REQ-0115-OQ1`）。

**续跑提示词（API/DB/DTO/错误）**

- `POST /api/v1/runs/{id}/nodes/{nodeId}/resume` 可选请求体 `{prompt?: string}`；`normalizeResumePromptInput`（HTTP 与 `RunService.resumeNode` 共用）：`prompt` 非 string → 400 `validation_error`（`details.field="prompt"`、`reason="必须是字符串"`）；`trim()` 后空/纯空白归一为缺省（默认继续）；trim 后 UTF-8 > 16384 字节 → 400（`reason="不能超过 16384 字节"`）；未知字段/非法 JSON/非对象 → 400 `field="body"`；校验先于幂等/状态检查；归一化结果持久化在 `run_node.resume_prompt`（排队待用）、随重开写入 `task.resume_prompt`（无提示词写 NULL 覆盖旧值）并由调度器 `TaskEnvelope.resumePrompt` 下发，`task_attempt.resume_prompt` 按 attempt 快照（`markResent` 同 attempt 不覆盖）；`task.prompt` 永不改写。
- `run_node.resume_count` 在续跑成功派发（`dispatchResume` 调 `scheduler.resumeTask` 成功、节点转 `dispatched`）时 +1；普通派发、确认答复新 task、回退新 visit、未回报重发不计入；`queueResume`/`dispatchResume` 清 `pending_answer`，节点在续跑排队窗口 `queued` 期间不占执行位。
- 续跑幂等：`queued`/`dispatched` 节点（已排队/已派发）重复调用返回当前 `RunDetail`，不覆盖已排队提示词、不重复入队/重开。`RunNodeView` 新增 `interruptKind`（仅 `waiting_resume` 非空）、`resumeCount`；`RunSummary`/`RunDetail` 新增 `interruptKind`（详情复用已加载 nodes，列表仅当页内含 `waiting_resume` 时固定 +1 条批量查询，无 N+1，既有查询计数断言保持）；`RunNodePrompt` 新增 `resumePrompt`（来自 `task.resume_prompt`，`prompt` 仍为原 `task.prompt`）。
- 错误：400 `validation_error`（prompt/mode/body 字段；`reason` 见上）；404 `run_not_found`；409 `invalid_state` reasons：`node_not_waiting_resume`、`task_missing`、`task_not_resumable`（任务非 done/不可续跑/暂停任务仍在停止待结算等）、`session_missing`（任务可重开但节点无 session，含人工暂停无会话）、`harness_missing`、`instance_not_dispatchable`、`pause_not_supported`；503 `service_unavailable`。`assertResumeDispatchable` 检查顺序：`task_missing` → `harness`/实例可派发 → `scheduler.inspect` 重开资格（`task_not_resumable`）→ `session_missing`。

**人工停止（`POST /api/v1/runs/{id}/cancel`，可选 `{mode?: "pause" | "terminate"}`）**

- 缺省/空体/`{}`/`mode` 缺省 = `terminate`（旧调用完全兼容，保持既有终态语义）；`mode` 非法（非 `"pause"`/`"terminate"`，含 null/数字/空串）→ 400 `field="mode"` `reason="必须是 pause 或 terminate"`；未知字段/非法 JSON → 400 `field="body"`；`X-Actor` 沿用 `actorFrom`（暂停节点 `error.message` 为 `人工暂停（<actor>）`，无 actor 为 `人工暂停`，actor trim 截断 ≤200）。响应 200 `RunDetail`；404 `run_not_found`；409 `invalid_state` `pause_not_supported`；503 `service_unavailable`。同 run 由 `withLock` 串行、同实例由 `withInstanceLock` 串行，不修改/取消同工作区其他 run 的任务；暂停/终止释放执行位后 `scheduleInstance` 触发下一条 queued run。
- `mode="pause"` 状态矩阵（仅人主动选择，系统不自动暂停）：

| run 状态 / 当前节点 | 行为 | 结果 |
|---|---|---|
| `done` | no-op 返回当前详情 | 保持终态 |
| `waiting_resume`（任意 `interrupt_kind`） | no-op（保留原 `interrupt_kind`/error/task/session，不覆盖为 manual_pause） | 保持 `waiting_resume` |
| `waiting_confirm` | no-op（保留 verdict/message/session/task） | 保持 `waiting_confirm` |
| `running` 或 `queued`，节点 `dispatched` 且 `task_id` 非空 | 同一事务：`scheduler.pauseTasks([taskId],{tx})` + 节点置 `waiting_resume`（`interrupt_kind="manual_pause"`、`error={code:"manual_pause",message}`、保留 `session_id`/`task_id`、`finished_at=null`、清 `verdict`/`pending_answer`/`resume_prompt`）+ run 置 `waiting_resume`；提交后 `notifyClient` + `scheduleInstance` | 立即 `waiting_resume(manual_pause)`，执行位释放；任务停止中，结算前续跑 409 `task_not_resumable` |
| `queued`，节点 `queued`、`task_id` 非空、`pending_answer` 为空（续跑排队窗口） | 事务内节点撤回为 `waiting_resume`（保留/恢复 `interrupt_kind`：优先原 `run_node.interrupt_kind`，缺失按 `scheduler.inspect` 快照 `error` 推导；`error` 优先按 snapshot error 还原，manual_pause 无 error 用 manual_pause，否则兜底 timeout；清 `resume_prompt`/`pending_answer`），run 置 `waiting_resume`；不调用 scheduler | 原原因/task/session 保持，续跑次数不增、待下发提示词丢弃 |
| `queued`，节点 `queued`、`task_id` 非空、`pending_answer` 非空（确认答复冻结待派发） | 退回 `waiting_confirm`（清 `pending_answer`/`dispatched_at`/`interrupt_kind`/`resume_prompt`，保留 `verdict`/`message`/`session_id`/`task_id`） | 待派发答复丢弃，需重新提交决定 |
| `queued`，节点 `queued`、`task_id` 为空；或 `created`/节点缺失/其他异常态 | 拒绝，不修改任何状态 | 409 `invalid_state` `reason="pause_not_supported"` |

- `mode="terminate"`/缺省：保持既有终态（run `done(cancelled)`、当前非终态节点 `failed` + `error.code="cancelled"`、`archive_state`/脱钩按既有 `finishRun`、`finished_at` 写入、`scheduleInstance`）；对当前非终态且 `task_id` 非空的节点（含 `waiting_resume`/`queued`/`waiting_confirm`）调用 `scheduler.cancelTasks([taskId])`，由调度器清理 `pause_requested_at`（含已结算暂停任务），彻底终止覆盖暂停意图，之后任务不可因暂停标记重开。`done` 上重复 terminate/pause 均 200 no-op；先 pause 后 terminate 覆盖为终态，先 terminate 后 pause 见 done no-op。
- 暂停事务原子性 & 迟到结果（“实际结果优先”）：`applyResult` 在 run 锁内重读节点行；结果到达时若节点处于 `waiting_resume(manual_pause)`：`cancelled` → 保持 `waiting_resume(manual_pause)`（不终态化；结果带非空 `sessionId` 且节点无 session 时补写），调度器保留 `pause_requested_at`；`timeout`/外部可续跑失败 + session → 更新 `interrupt_kind`/error/session、运行保持等待；`succeeded` → 清 `workflow_run` 临时等待为 `running` 后按既有确认/评审/成功结算与 `advanceAfterResult` 推进（不留下“任务成功但 run 等待”的陷阱）；其他失败或无 session 可续跑失败 → 实际结果终态 `failed`（节点结算清 `interrupt_kind`/`resume_prompt`/`pending_answer`）。无会话暂停保持 `waiting_resume(manual_pause)`、`session_id` 为空，续跑 409 `session_missing`、可彻底终止；不自动新建会话。
- 重启恢复与对账：`waiting_resume`（含人工暂停）不自动续跑/终止；暂停在途任务由调度器 `reconcileUnreported` 在 `cancel_requested_at` 超 `cancelSettleMs` 后自行结算 `done(cancelled)`（带 `pause_requested_at`，error `manual_pause`，保留暂停标记），run 保持等待。回收逻辑/计时/统计/归档：`run-timing` 公式不改（三类等待共用，暂停未结算/无 attempt 证据返回 `null`，≥2 次恢复 `null`）；`stats*.ts` 不改（`waiting_resume` 计数含三类原因）；`archive.ts`/`references.ts` 不改（`waiting_resume` 属活跃 run，不归档、保留活跃外键，彻底终止后 `finishRun` 脱钩）；`advance`/`run-queue` 无需新状态分支。

## 5 依赖与边界

允许依赖：

- `CMP-workflow` 的 `WorkflowRead.get`（取图与 `revision`）；
- `CMP-expert` 的 `ExpertRead.get`（取 `skillIds` 与 `enabled`）；
- `CMP-harness` 的 `HarnessRead.get`（`harnessId → clientId` 与 `enabled`）；
- `CMP-instance` 的 `InstanceService.enroll` / `get`（登记与读工作区）；
- `CMP-scheduler` 的 `SchedulerService.enqueue` / `resumeTask` / `pauseTasks` / `cancelTasks` / `inspect` / `notifyClient`，`resume-policy` 的共享常量/判定函数（`RESUMABLE_*`、`RUN_INTERRUPT_KINDS`、`MAX_RESUME_PROMPT_BYTES`、`isResumable*`，唯一来源），以及 `SchedulerPresenceRead.presence`、`SchedulerPromptRead.listTaskPrompts`（只读能力）；
- `CMP-kernel` 的 `FileStore` 端口、`ClientRunFiles`/`ClientSessionObservability` 端口、`Clock`、`IdGenerator`、错误类型、分页；
- `CMP-platform` 的 `Db`（事务与查询）。

本组件实现 `kernel.RunReferenceReader`：按活跃 run 查询工作流/Harness/专家的引用，供组合根与 `catalog` 的引用合并成删除 guard。该端口只读，不写其他组件的数据。

禁止依赖：

- `CMP-http-gateway`、`CMP-catalog`、`CMP-skill` 的写服务；
- 直接读写 `task`/`instance`/`harness`/`expert`/`workflow` 表（§4.13/§4.14 只读耗时派生与统计聚合只读查询 `task`/`task_attempt`/`task_usage` 与资产快照表除外，不修改其写入语义）；
- 在组件内拼 HTTP 响应、DTO、状态码；发起对 client 的网络请求；
- 使用 Bun 文件 API（字节一律经 `FileStore`）。

组合根注入：`createRunService({ db, clock, ids, fileStore, workflowRead, expertRead, harnessRead, instance, scheduler, config })`；`http-gateway` 只调用公开方法。

## 6 验证计划

| 覆盖 | 用例 |
|---|---|
| 启动 | 合法图建 run 并进入 `queued`，空闲工作区选中并派发首节点；同工作区第二个 run 进入 `queued`；`split`/`fanout`/缺专家/缺 `start` 均 400 且不建 run；instance 重复登记冲突 409 |
| 推进 | 首节点成功→当前 run 继续并派发后继；`end` 成功→`done(succeeded)`；无出边→`failed` |
| 队列与人工等待 | 同工作区一个 `running` + 多个 `queued`；`waiting_confirm` / `waiting_resume` 释放执行位；已答复按答复时间优先、当前 run 继续、无答复 FIFO；选中节点不中途让出；取消排队 run 不影响运行中的 run |
| 等待与边界 | 同工作区没有就绪 run 时等待；不同工作区独立选择 |
| 判定 | `review_verdict` 信号 pass 推进；fail 回退到祖先且 `visit+1`；回退重跑默认续跑各自上一轮 session，prompt 只带 `[本次进入]` 不带专家块；信号缺失/非法→`failed(verdict_invalid)`，message JSON 不参与判定；无回边→`failed` |
| 重入上下文重置 | 回退重入节点 `resetContextOnReentry=true` 时任务不带 `resumeSessionId`、prompt 含 `[专家]` 与 `[本次进入]`、不因上一轮缺 session 失败；默认继续行为不变；回退路径混合配置逐节点生效；`review` 自身重入、`start` 作为回退目标正确；确认点续跑与超时续跑即使字段为 true 仍沿用原 session/原 prompt |
| 轮次 | 回退重入无固定次数上限：同一节点超过 5 次（第 6/7 次进入）仍正常派发且旧 visit 行保留，最终通过可正常完成；不产生 `visit_limit_exceeded`；`visit >= 1` 约束仍拒绝 0/负数（迁移 `0011`） |
| 确认 | `waiting_confirm` 无任务；pass 推进、reject 回退；`auto_confirm` 不等待；非 `waiting_confirm` 决策 409；review 确认 → `waiting_confirm`，pass/reject 续跑同一 session、prompt 不含专家块，之后仍由评审提交 verdict |
| 日志 | 缺日志报结果 409 且不结算；补传后接受；同内容重复 200 `unchanged`、异内容后到覆盖 200 `replaced`；超限 413 |
| 会话绑定 | 结果带 `sessionId` 时落 `run_node.session_id`（成功与失败路径）；未带、历史行与重启补结算保持 `null`；产品 API 不出现该字段；回退重跑与确认续跑取上一轮 session，缺失→`session_missing` |
| 可续跑中断续跑 | timeout/清单内外部码（均带 `sessionId`）进入 `waiting_resume(timeout|external)`；`resumeNode({prompt?})` 先进入 `queued`，取得执行位后调 scheduler 重开同一 task；无 session/未命中清单仍失败；等待期可停止（彻底终止或暂停 no-op） |
| 归档 | 终态后电平下发；上传后落 `history/<instanceId>/<runId>/` 并置 `stored`；`archivedRuns` 确认后停止；损坏包 400；未终态 409 |
| 取消 | 节点 `dispatched` 时经 `cancelTasks` 只取消该 run 的任务；`waiting_confirm` / `queued` 直接取消；重复取消幂等；同工作区其他 run 不受影响 |
| 恢复 | `dispatched` 已结算补结算；`queued` 按持久化队列字段重新触发选择；`waiting_confirm` / `waiting_resume` 保持 |
| 脱钩 | 四条终态路径（end 成功、失败、取消、超时失败/重启补结算）后 `workflow_id`/`harness_id`/`run_node.expert_id` 为空，快照列不变；`waiting_resume` 保持活跃外键；check 约束拒绝终态非空 |
| 删除 | 终态 run 不阻止删除工作流/Harness/专家；未终态 run 返回 409 且 `references` 含 `type="run"`；删除后 `get` 仍返回 `workflowName`/`harnessName`/`graph`/`expertName` |
| 边界 | 不依赖 `http-gateway`/`catalog`/`skill` 写服务；无跨组件 store 导入；无 Bun 文件 API；文件/session 只经 client 端口 |
| 契约 | `RunSummary.workflowName`/`harnessName`、`RunDetail.graph`、`RunNodeView.expertName` 在 HTTP 响应中可读；`workflowId` 过滤按 `workflow_ref_id` 命中已删除工作流的历史 run |
| client 观测 | 文件列表/内容映射 `truncated`；session 详情/事件剥 ID；`session_not_linked`；`runIdForTask` |
| 节点子代理观测 | `API-88`/`API-89` 的 visit 窗口（`created_at`/`finished_at`/下一 visit/缺值回退）、同根多 visit 与同 visit 多 attempt 隔离、未派发/无 session 空态、图外/显式 visit 无行 404、能力门禁顺序（未 poll/未声明/声明成功/无 session 不门禁）、client 4xx 透传与 401/5xx/超时/非法响应映射、DTO 白名单与内部键递归剥离、`fetchedAt`/`nextCursor`/`truncated`；`API-50`–`API-53` 回归 |
| 可见性 | 默认列表排除隐藏；`hidden=true/all` 分别查看已隐藏/全部；详情仍可读；批量隐藏/取消隐藏幂等且任一非 `done` 整批拒绝；`state` 多值并集与分页 `total`/`offset` 叠加正确 |
| 列表过滤/队列顺序 | `clientId`/`workspacePath` 组合与单条件、尾斜杠规范化、AND 过滤；`sort=queue` running 置顶、queued 按答复/延续/FIFO；非法组合 400；默认排序不变 |
| 提示词历史 | `RunDetail.intentMarkdown` 与启动入参一致、列表不带；`listNodePrompts` 按 visit 与 createdAt 升序；确认点同一 visit 两条且初始下发不丢；回退 `visit+1`；同一 instance 重叠 run 按 `task.run_id` 不串；`confirm`/未派发节点空列表；图外节点 404；只读不写状态 |
| 列表预览 | 列表每项 `intentPreview` 为单行纯文本且 ≤160 码点、不带完整 `intentMarkdown`；详情仍回完整原文且预览同源；Markdown 清洗、空/空白、超长截断、代理对/组合字符；多运行过滤/分页各自的预览与顺序、`total` 不变 |
| 列表检索/时间段/发起方 | `q` 大小写不敏感字面子串、转义 `%`/`_`/`\`、trim 空视为未提供、200/201 码点边界与 `details.field="q"`；`createdFrom`/`createdTo` 格式/日期/时刻/时区校验、偏移等价、闭区间端点、单边、反向 `details.field="createdTo"`、与其它条件 AND、分页/`total`/默认排序与 `sort=queue` 不变；发起方 manual（`X-Actor`/默认 actor）、unknown（`created_by` null）、trigger（定时触发关联给出触发器/预定义任务名与 ID、重命名取当前名、关联缺失/级联删除回退 null）、手动触发执行按 manual、多 `trigger_execution` 行不放大行数；列表与详情同源；列表额外查询数与页大小无关（无 N+1） |
| 列表耗时派生 | `durationMs` 进行中按统一 `now` 动态、终态按 `finished_at`；`agentRunMs` 按 `task_attempt` 累计（进行中当前 attempt、确认点续跑新 task、超时续跑多 attempt、回退重入新 visit；`confirm` 不计）；`humanWaitMs` 含 confirm 节点等待/`auto_confirm` 不计/回退重入 `wait_start` 修正、执行中确认点等待与取消、超时等待继续、≥2 次恢复 `null`；`otherWaitMs` 差额并下限 0；requeue 未结算/历史 task 归属缺失 → `null`，无执行证据 → 0；列表/详情同源且查询次数与页大小无关 |
| 结果用量持久化 | `handleTaskResult` 经 `scheduler.acceptResult` 接受成功/失败/取消/超时结果时按 `(task_id, attempt)` 幂等写入 `result.usage` 到 `task_usage`；同 task 多 attempt 各自记录、重复上报不重复累计、缺失/部分/非法安全、空值不写行、写入失败不影响接受/节点结算/运行推进；断言见 `TC-RUN-USAGE-001`–`005` 与 `TC-EXU-001`–`004` |
| Dashboard 统计聚合 | `API-90` 空库/空聚合、窗口闭区间（24h/7d/30d/all）、UTC 小时/日桶零值补齐、隐藏/归档纳入与冻结分组、专家冻结名/`expertId=null`、四类运行耗时与节点/任务耗时（均值/nearest-rank p50/p90/`null`）、token 多 attempt/部分字段/覆盖率/`collectedSince`/趋势/排行、Top 10 稳定排序、资产与调度全库快照、参数校验/非 GET 404/未知 UUID 200 空聚合、只读与固定查询数（无 N+1）、既有 API 回归；`TC-STA-001`～`TC-STA-030`、`TC-STA-040` 与场景 `SCN-0320` |
| 外部可续跑中断/提示词/暂停终止（`REQ-0115`） | 外部三码（含截图式 401）→ `waiting_resume(external)`；无 session/未命中清单/内部失败/普通 `cancelled` 保持既有终态；`timeout` 类等价判定；续跑提示词校验/归一/排队/下发/幂等/多次续跑/`resumeCount`/`RunNodePrompt.resumePrompt`/`task_attempt` 快照/`task.prompt` 不变；暂停状态矩阵（running/dispatched、queued 无任务 409、续跑窗口撤回、确认答复退回、waiting_resume/waiting_confirm/done no-op）、暂停事务与迟到结果（cancelled 保等待补 session、succeeded 清等待推进、timeout/external 更新原因、其他失败终态）、actor 消息、释放执行位与同工作区其他 run 不受影响、彻底终止清暂停标记/幂等、重启不自动续跑/终止、`queued` 提示词恢复、等待期归档脱钩/引用/计时；断言见 `tests/components/run/service.test.ts` 新增 8 用例、`tests/components/http-gateway/run-interrupt.test.ts` 9 用例、`tests/components/run/run-timing.test.ts` 与 `tests/components/http-gateway/run-prompts.test.ts`/`run-queue.test.ts` 回归 |
| prompt | 组成顺序固定；首轮含专家块，默认回退/确认续跑不含，开启重置的回退重入含专家块与 `[本次进入]`；`includeExpertBlock` 缺省行为不变；超 `maxPromptBytes` 不截断直接失败；`confirm` 不组装；agent/review 两段确认通道文案互斥；初始资料通用清单（图片/附件计数、`read_image` 图片提示、附件路径提示、start 写 `intent.md`） |
| 初始资料通用附件 | `TC-RUN-021`–`028`/`090`–`092`：图片回归、附件映射（md/zip/octet-stream、图片魔数优先、忽略客户端声明）、空文件/超限/ZIP 魔数不匹配、名称清洗/回退/长度/Windows 保留名/去重、能力协商（旧 client 拒附件/纯图片可用/未 poll/缺失行不绕过 400）、混合绑定顺序与 prompt、迁移 `0008` 与 OpenAPI 7 类闭集；断言见 `tests/components/run/service.test.ts`/`tests/components/run/prompt.test.ts`/`tests/components/http-gateway/run-inputs.test.ts`/`openapi.test.ts`/`tests/db/run-input-media-migration.test.ts` |

## 7 预算与运行

- 预算上限：源码 + 规格 + 测试 ≤120k token；当前规格约 12 KB。
- 单独验证入口：`src/components/run/service.ts` 的 `createRunService`；命令 `bun test tests/components/run tests/components/http-gateway/run-*.test.ts`。
- 当前状态：`active`；契约见 [`executor-http-v3`](../../contracts/executor-http-v3.md)，实现与任务状态见 [`T-RUN-05`/`T-RUN-06`](../../../history/works/2026-11-11-workflow-run-orchestration/result.md)；同工作区运行排队与人工等待调度见 [`2026-12-21-workspace-run-scheduling`](../../../works/2026-12-21-workspace-run-scheduling/result.md)。

## 8 待定

- 节点级超时覆盖（当前统一取 `run.default_timeout_ms`，默认 60 分钟）。
- 超时续跑的 TTL / 次数上限（当前不做；等待期靠人工续跑或取消）。
- 失败后「从当前节点原地重试」（`OQ-28`）。
- `split`/`fanout` 的执行语义（第二期；`OQ-26`）。
- 会话日志与归档的保留期与清理（`OQ-27`）。
- 暂存初始资料的孤儿清理：当前不设 TTL，未 DELETE 的 `staged` 行/对象由运维处理；是否加手动清理端点或配额待定。
- `fan-out` 与「带 `runId` 的任务在同实例串行」的兼容策略：第二期实现时需决定放行方式，当前按实例串行是产品约束。
