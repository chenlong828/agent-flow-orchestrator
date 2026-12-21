---
layer: works
module: global
status: closed
updated: 2026-12-21
procedure: 2026-12-21-workspace-run-scheduling
level: P1
---

# 设计：同工作区多运行的排队与人工等待调度

> 需求：[`REQ-0011`](../../requirements/REQ-0011-workspace-run-queue-and-human-wait-scheduling.md)。本文件是 P1 架构规格与修改方案；确认并冻结后才编码。

## 1 目标与边界

目标：同一工作区允许多个未结束 run；同一时刻只执行一个 run 的节点任务；人工等待释放工作区执行位；答复后按答复时间优先；没有就绪 run 时等待；不同工作区可按 client 容量并行；取消只影响目标 run；提示词历史按 run 隔离。

不做：同一工作区并行执行多个节点任务、run 跨工作区迁移、fan-out、失败节点自动重试、手动调序/队列上限、UI、client 执行面协议改动。

## 2 现状与问题

- `CMP-run-orchestrator` 的启动校验禁止同 `instance_id` 出现第二个活跃 run，`waiting_confirm`/`waiting_resume` 也计入活跃状态；第二个 run 返回 `409 run_conflict`。
- `CMP-scheduler` 队列按任务创建时间 FIFO；一次 poll 按 `capacity.free` 派发，派发前用该 client 第一个已下发任务的 digest 过滤所有排队任务，跨 `instance_id` 也被串行。
- 任务表没有 run 关联；节点提示词历史依赖「`instance_id` + `node_id` + 时间窗」限定本次 run，同工作区时间重叠时会串数据。
- run 取消调用 `cancelInstances([instanceId])`，语义是实例级；同工作区多个 run 时会误伤其他 run 的任务。
- 人工等待期间没有在跑任务，但「活跃 run」仍占着工作区；run 没有可用的排队/回复就绪状态。

## 3 候选方案与取舍

| 方案 | 内容 | 结论 |
|---|---|---|
| A（采用） | `CMP-run-orchestrator` 拥有工作区执行位与 run 队列；只有被选中的 run 才向 `CMP-scheduler` 入队节点任务。`CMP-scheduler` 保留任务派发与容量，新增跨工作区任务优先级、按实例 run 串行与任务级取消 | 调度规则贴近 run/节点语义，放在 `CMP-run-orchestrator`；容量与 client 派发仍归 `CMP-scheduler`。不新增组件，不产生 `scheduler → run` 反向依赖 |
| B | 由 `CMP-scheduler` 维护 run 队列、人工等待和答复优先 | 需要把 run 状态、答复时间、节点语义引入调度器，破坏调度器「不理解图与 run」的边界；否决 |
| C | 仅移除 `run_conflict`，其余由调度器 FIFO 承担 | 不能表达人工答复优先、当前 run 连续执行、run 级 `queued` 状态与取消隔离；否决 |
| D | 新增独立的 run 调度组件 | 职责是 `CMP-run-orchestrator` 的自然延伸，新增组件会增加队列数据、跨组件协议与恢复路径；否决 |

数据落点候选：

- 队列事实放在 `workflow_run`（采用）而不是新表：一个 run 同时只有一个当前节点，队列顺序与答复时间是 run 的生命周期事实，写入口仍在 `CMP-run-orchestrator`。
- 任务优先级与 `run_id` 放在 `task`（采用）：它们是调度器自己的派发输入；`run_id` 是 opaque 关联，不建外键，避免 `CMP-scheduler` 依赖 `CMP-run-orchestrator` 的表。
- 提示词历史按 `task.run_id + node_id` 读取（采用），不再按时间窗。

## 4 组件与数据职责

| 组件 | 本次职责 | 数据/契约 |
|---|---|---|
| `CMP-run-orchestrator` | 工作区执行位、run 就绪队列、节点结算后的选择、人工等待释放、待答复/待续跑、取消、恢复 | `workflow_run` 新增 `queued_at` / `answered_at` / `continuation_at`；`run_node.pending_answer`；`RunState.queued` |
| `CMP-scheduler` | 任务优先级、按实例的 run 任务串行、按实例 digest 门禁、任务级取消、按 run 的提示词读 | `task.run_id` / `answered_at` / `continuation_at`；`TaskDraft` 新增可选字段；`cancelTasks`；`listTaskPrompts({runId,nodeId})` |
| `CMP-http-gateway` | `RunState.queued`、启动语义与错误映射、OpenAPI | 移除 `run_conflict` 的启动失败路径；`state=queued` 可过滤 |
| `CMP-kernel` | 移除 `run_conflict` 错误类型 | 错误码集合收窄 |
| `CMP-instance` | 不变；仍提供实例查询、绑定与可用性 | — |

不新增组件、模块、外部依赖或 client 协议字段。`runId` 已在 `executor-http-v3` 的 `TaskRequest` 中可选；现有网关仍从 `run_node.task_id` 注入，不改变执行面契约。

## 5 运行侧模型

### 5.1 执行位与状态

- 工作区执行位按 `instance_id`，同一时刻最多一个 `running` run。数据库用 `workflow_run` 的部分唯一索引 `(instance_id) WHERE state = 'running'` 兜底，进程内再按 `instance_id` 串行选择。
- `workflow_run.state` 增加 `queued`：
  - `queued`：当前节点已就绪（或待人工答复后的续跑），等待该工作区执行位。包含新启动的 run、被答复后等待执行位的 run、被更高优先级 run 让出的 run。
  - `running`：已获得工作区执行位，当前节点任务已交给 `CMP-scheduler`。即使任务还在等 client 容量或等待前一取消任务结算，run 仍是 `running`；client 容量与任务队列是调度器内部事实。
  - `waiting_confirm` / `waiting_resume`：等待人工，不占执行位。
  - `done`：终态。
- `created` 保留但不新增使用。`run_conflict` 不再由启动返回。

### 5.2 队列与优先级事实

`workflow_run` 新增（内部字段，不进入 REST DTO）：

| 字段 | 含义 |
|---|---|
| `queued_at` | 本次进入就绪队列的时间；FIFO 排序 |
| `answered_at` | 人工答复生效时间；非空表示该 run 是「已答复等待执行位」 |
| `continuation_at` | 当前 run 在某节点结算后仍可继续的时间；表示应继续当前 run |

- 进入 `running`、`waiting_confirm`、`waiting_resume`、`done` 时清空三个字段。
- 同一工作区的 run 选择顺序：
  1. `answered_at` 非空：按 `answered_at` 升序，`queued_at` 升序，再按 run ID。
  2. 否则 `continuation_at` 非空：按 `continuation_at` 降序（最近结算的当前 run 优先），`queued_at` 升序。
  3. 否则按 `queued_at` 升序（就绪 FIFO）。
- 这个顺序和任务侧优先级使用同一组事实：已答复 > 当前 run 连续执行 > 就绪 FIFO。

### 5.3 节点边界与切换

- 节点一旦被选中并进入 `running`，就执行完当前节点，不因新的人工答复中途让出；新答复等到该节点结算后的下一次选择参与比较。
- 每次节点结算后，`CMP-run-orchestrator` 先把当前 run 推进到下一节点/等待/终态：
  - 下一节点就绪：run 进入 `queued`，`continuation_at = now`、`queued_at = now`；
  - 进入人工等待：run 进入 `waiting_confirm` / `waiting_resume`，清空队列字段；
  - 终态：`done`。
- 人工答复到达时：
  - `confirm` 节点 pass/reject：结算节点并推进；若下一节点就绪，run 进入 `queued`，`answered_at = now`、`queued_at = now`；
  - 确认点（`confirmation_request`）：不结算节点，节点回到 `queued` 并保存待答复（`run_node.pending_answer`），run 进入 `queued` 且 `answered_at = now`；
  - `waiting_resume`：节点回到 `queued` 并保留 `task_id`，run 进入 `queued` 且 `answered_at = now`；被选中时用同一 task 的下一 attempt 续跑。
- 每次状态变化后触发该工作区的选择；没有可选的 `queued` run 时保持等待。新 run、人工答复、节点结算、取消都会触发选择。

### 5.4 取消与任务交接

- 取消 run 不按实例取消：节点处于 `dispatched` 时调用调度器 `cancelTasks([taskId])`，只标记该任务；节点处于 `queued`/等待状态不调用任务取消。
- 取消 run 后，`CMP-run-orchestrator` 标记该 run `done(cancelled)`，再触发工作区选择。下一个被选中的 run 即使已入队，其任务也要等被取消任务结算后才能被调度器下发；调度器的「带 `runId` 的任务在同一实例最多一个 dispatched」规则保证不会重叠执行。
- `cancelInstances` 保留给实例回收/运维路径；run 取消改走任务级取消。执行面仍只接收 `cancelInstances` 电平信号，client 协议不变；因为同一实例不会同时有多个 run 任务被下发，实例级信号不会误伤其他 run。
- 排队或等待人工的 run 取消后不产生新任务；重复取消幂等。

### 5.5 重启与恢复

- 队列事实全部落 `workflow_run` / `run_node`；不依赖进程内存。
- 启动恢复扫描 `queued` / `running` / `waiting_confirm` run：对 `dispatched` 节点用调度器 `inspect` 对账，已结算则补结算并推进；随后按 `instance_id` 触发选择。`waiting_resume` 不自动推进。
- 恢复后仍按 `answered_at` / `continuation_at` / `queued_at` 排序，不重排。

## 6 调度器侧模型

### 6.1 任务调度事实

- `task` 新增 `run_id`（可空 UUID）、`answered_at`、`continuation_at`。`run_id` 为 opaque 关联，不建外键；手工任务没有 `runId`。
- `TaskDraft` 增加可选 `runId`、`answeredAt`、`continuationAt`；入队时冻结到任务行。`answeredAt`/`continuationAt` 只用于调度排序，不下发 client，不进入 `TaskEnvelope`。
- `resumeTask` 接受可选 `answeredAt` / `runId` 与调用方事务，用于人工续跑时更新优先级并保证任务重开与 run 节点状态同事务提交。

### 6.2 派发优先级与容量

- 排队任务排序：
  1. `answered_at` 非空：按 `answered_at` 升序；
  2. 否则 `continuation_at` 非空：按 `continuation_at` 降序；
  3. 否则按 `created_at` 升序。
- 仍受 `min(free, maxTasksPerPoll)` 约束；未确认重发继续优先并占用容量，重发计数规则不变。

### 6.3 按实例的门禁

- **digest**：`S-06` 的校验范围改为 `instance_id`。去掉当前 client 级 `activeDigest`/`pickByDigest` 过滤；同一实例内若有已下发任务，候选任务的 digest 必须与之相同。不同实例可以带不同 digest 并发。
- **run 任务串行**：带 `run_id` 的任务是 run 节点任务。同一实例有任一下发中的任务（无论是否带 `runId`）时，不再下发新的 run 任务；run 任务下发后，该实例在下发期间也不下发其他任务（run 或手工）。这样 run 节点任务不会与其他任务共享工作区。
- 无 `run_id` 的手工任务保持现有能力：同一实例上同 digest 可并发；有 run 任务下发时等待。该约束为后续 fan-out 保留调整点。

### 6.4 任务级取消

- 增加 `cancelTasks(taskIds)`：
  - `queued` → `done(cancelled)`；
  - `dispatched` → 只置 `cancel_requested_at`，由客户端结果或调度器超时结算；
  - `done` → 不变。
- 只影响列出的任务；poll 的 `cancelInstances` 仍由带 `cancel_requested_at` 的 dispatched 任务派生，保持现有电平信号语义。
- `cancelInstances` 仍用于实例级回收，语义不变。

### 6.5 提示词历史

- `SchedulerPromptRead.listTaskPrompts` 改为 `{runId, nodeId}`；按 `task.run_id = runId AND task.node_id = nodeId` 查询并按创建时间升序。
- run 编排不再按时间窗取任务；`SCN-0309` 的重叠 run 隔离由该查询保证。
- 手工任务没有 `run_id` 时不通过 run 提示词接口读取。

## 7 契约与数据变更

### 7.1 产品 REST

- `RunState` 增加 `queued`；`GET /runs` 的 `state` 过滤接受 `queued`；列表/详情可能返回 `queued`。
- 删除启动时的 `409 run_conflict` 语义：同工作区的第二个 run 返回已创建运行（通常 `queued`，空闲时可能 `running`）。
- 不新增端点、不新增公开字段；`startedAt` 等现有字段含义不变。
- 提示词端点 `API-62` 的响应结构不变，内部过滤改为按 run。

### 7.2 内部契约

- `CMP-run-orchestrator` → `CMP-scheduler`：`enqueue` 携带 `runId`/`answeredAt`/`continuationAt`；新增 `cancelTasks`；`resumeTask` 增可选调度参数与事务；`listTaskPrompts` 改按 run。
- `CMP-scheduler` 不依赖 `CMP-run-orchestrator`；`task.run_id` 不建外键，写入值由 run 提供。
- `RunState`、`RunNodeState` 公开类型同步；`run_conflict` 从 `ErrorCode` 与 HTTP 映射删除。

### 7.3 迁移 `0004` / `0005`（只向前）

- `workflow_run`：
  - `state` 检查约束加入 `queued`；
  - 新增 `queued_at`、`answered_at`、`continuation_at`；
  - 加部分唯一索引 `(instance_id) WHERE state = 'running'`；
  - 加 `(instance_id, state, queued_at)` 索引支撑候选查询。
- `run_node`：新增 `pending_answer jsonb`。
- `task`：新增 `run_id uuid`、`answered_at`、`continuation_at`，并加 `(run_id, node_id, created_at)` 索引。
- 回填 `task.run_id`：先按 `run_node.task_id` 锚点回填，再按 `task.task_space_path = workflow_run.task_space_path` 回填；匹配不到的历史手工任务保持 `NULL`。
- 迁移不改执行面协议；旧任务的 `run_id` 为空时不进入任何 run 的提示词历史。开发库曾先应用 0004；按只追加迁移纪律，旧活跃 run 索引 `workflow_run_active_instance_key` 的删除放在 `0005`，不修改已应用的 0004。

## 8 并发、热路径与失败

- 选择按 `instance_id` 在进程内串行；数据库部分唯一索引兜底多进程/并发写入。选择只读取该实例的 queued run，不做扫描全表。
- 调度器 poll 仍为每 client 单飞；新增按实例的门禁与排序在内存完成，不增加同步外部依赖。保留容量、重发与取消时延语义。
- 结果接受与 run 推进保持现有顺序：先接受结果，再结算/推进/触发选择；调度器释放容量后，run 侧的选择负责该工作区的下一任务。取消交接由调度器的 run 任务串行门禁兜底。
- 选中 run 的派发若因领域错误失败，将该 run 置 `failed(advance_failed)` 并继续为该工作区选择下一条候选；基础设施错误向上传播，不把失败误记到其他 run。
- 结果推进异常仍按既有语义收敛为当前 run 的 `failed(advance_failed)`；不因调度另一个 run 失败而把错误归到当前 run。
- 工作区级任务失败沿用现有任务结算语义；未选中的 queued run 不自动失败，后续被选中时仍按自己的节点执行。

## 9 验证计划

| 层级 | 用例 |
|---|---|
| run 组件 | 同工作区第二个 run 返回 `queued`；首 run 继续/结束/人工等待时第二 run 被选中；已答复按时间优先、多个答复排序；无答复当前 run 继续；`waiting_resume` 释放与恢复；取消排队/运行 run 的隔离；重叠 run 的提示词隔离；恢复扫描 |
| 调度器组件 | 已答复 > continuation（新→旧）> ready 的派发顺序；同 client 不同实例不同 digest 可并发；同实例 digest 门禁保持；run 任务按实例串行、手工任务并发不受影响；`cancelTasks` 只影响目标；按 run 提示词读与回填索引 |
| HTTP/场景 | 新 `SCN-0312` 的 3 正 1 反；更新 `SCN-0301`（启动不再 409、可返回 queued）、`SCN-0201`（跨实例 digest 并发与任务优先级）、`SCN-0303`（取消只影响目标 run）、`SCN-0309`（重叠 run 提示词隔离） |
| 门禁 | `bun run typecheck`、`bun test --max-concurrency=1`、`bun run docs:check`、`bun run quality:report` |

实际落盘测试：新场景主用例 `TC-RUN-041`～`TC-RUN-044`，补充 `TC-RUN-045`～`TC-RUN-049`；调度器补充 `TC-EXD-011`～`TC-EXD-013`、`TC-EXC-006`、`TC-EXR-008`。

## 10 发布、回滚与风险

- 迁移为只向前新增列/索引与状态约束；先部署迁移，再部署代码。旧版本代码不认识 `queued` 状态；回滚前需停止新启动、等待或取消未结束 run，并确保每个 `instance_id` 最多只剩一个活跃 run；`0005` 已删除旧 `workflow_run_active_instance_key`，若回退到依赖该索引的旧版本，需先重建该部分唯一索引；`0004`/`0005` 保留不影响新版本继续运行。
- 风险：run 与 scheduler 两侧的优先级事实必须同步写入；以 `CMP-run-orchestrator` 为唯一写入方，scheduler 只存冻结的任务优先级，不重新推导。
- 风险：任务级取消仍依赖 client 的实例级 `cancelInstances` 电平；run 任务按实例串行保证不会误伤其他 run，手工任务与 run 任务不并发于此实例。
- 风险：历史任务回填依赖 `task_space_path` 或 `run_node.task_id`；匹配不到的历史任务不进入 run 提示词历史，属迁移取舍。

## 11 定级与确认

**P1**。2026-12-21 用户确认：采用方案 A，按本文件实现；组件 `CMP-run` 更名为 `CMP-run-orchestrator`（规格目录 `docs/design/components/run-orchestrator`），代码目录与公开标识符不变，历史归档不改写。设计要点：

1. 调度归属：`CMP-run-orchestrator` 拥有工作区 run 队列与选择；`CMP-scheduler` 保留任务派发、容量与跨工作区优先级，不依赖 `CMP-run-orchestrator`。
2. `queued` 语义：等待工作区执行位；已获得执行位但任务还在等 client 容量/前一任务结算时为 `running`。
3. 选择/派发优先级：已答复（按答复时间升序）> 当前 run 连续（按节点结算时间降序）> 就绪 FIFO；节点一旦选中不中途让出。
4. run 任务在同一实例与任何其他任务互斥；手工任务无 `runId` 时保持同 digest 并发能力。
5. 取消改为任务级 `cancelTasks`；client 协议不变。提示词历史按 `task.run_id`；迁移按 anchor / task-space 回填。
6. 删除 `run_conflict` 启动错误。

确认后按任务表推进迁移、scheduler、run、gateway、场景与验证；确认记录已写入本工序与 P1 评审文件。
