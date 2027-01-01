---
layer: design
module: scheduler
status: active
component: CMP-scheduler
updated: 2027-01-01
---

# `CMP-scheduler` 组件规格

> 范围：执行面任务列表与派发裁决，即 [`executor-http-v3`](../../contracts/executor-http-v3.md) 的 `S-01`–`S-08` 在调度器侧的落点。
> 不包含：任务来源与 prompt 组成（[`CMP-run-orchestrator`](../run-orchestrator/spec.md) 负责）、HTTP 传输（`CMP-http-gateway`）、实例登记与可用性（`CMP-instance`）、技能包字节与摘要计算（`CMP-skill`）。
> 状态：`active`，2026-11-11 实现并通过测试（`tests/components/scheduler`、执行面场景测试）；2026-12-21 增加任务调度优先级、按实例 run 串行、按实例 digest 与任务级取消（`REQ-0011`）；2026-12-29 增加结果 token 用量持久化 `task_usage`（`REQ-0104` / `dashboard-stats-v1` §5/§8，迁移 `0007_task_usage.sql`）；2027-01-01 增加外部可续跑中断重开资格、续跑提示词、人工暂停/彻底终止任务语义与迁移 `0010_external_interrupt_resume_and_pause.sql`（`REQ-0115`，见 §2/§4.10）。

## 1 主目标

维护一张任务列表，回答两件事：**这条任务现在该发给谁**、**这条任务是否已经结算**，并在多个工作区的任务竞争 client 容量时按调度优先级排序；同时在结果被接受时把该任务的 token 用量按 `(task_id, attempt)` 幂等持久化，供只读统计聚合。它是任务列表与 `task_usage` 的唯一写入口，也是 `S-01`–`S-08` 判定的唯一落点。

**不负责**：

- 不组装 prompt、不规划 fan-out 任务清单、不决定任务从哪里来（上游编排接缝，见 §3.2 `enqueue`）；
- 不理解工作流图与 run 状态；run 级队列由 `CMP-run-orchestrator` 选择，本组件只接收带 `runId` 的任务并按调度事实派发；
- 不创建、不校验工作区目录（`CMP-instance` 登记路径，client 校验存在与可写）；
- 不读取、不计算技能包内容与 sha256（`CMP-skill` 提供 `SkillPackageSource`，见 [`CMP-kernel` §3.4](../kernel/spec.md)）；
- 不解析 HTTP、不校验 `X-Executor-Protocol`、不做 Bearer 鉴权（`CMP-http-gateway`）；
- 不管理实例状态迁移（`CMP-instance`），只按实例归属决定派发与摘除；
- 不重跑、不执行任务（client 侧）；不读工作区产物。

## 2 拥有的数据

实体级设计；列、索引与迁移在实现工序落成，归本组件唯一写入口。

| 实体 | 说明 |
|---|---|
| `Task` | 任务列表条目：`taskId`、`instanceId`、`runId`（可空，opaque）、`nodeId`、`attempt`、`state`、不可变快照（`prompt`/`workspacePath`/`taskSpacePath`/`timeoutMs`/`skillSet`/`resultSignal`/`confirmation`）、`resumeSessionId`、调度事实 `answeredAt`/`continuationAt`、`outcome`、`error`、`notBefore`、`dispatchedAt`、`cancelRequestedAt`、`finishedAt`、审计字段 |
| `TaskAttempt` | 每次下发与结算的事实流水（追加写）：`taskId`、`attempt`、`clientId`、`dispatchedAt`、`settledAt`、`result` 摘要。用于对账、排障与「未确认重发」判定，不作为第二真相 |
| `TaskUsage`（表 `task_usage`，迁移 `0007_task_usage.sql`） | 被接受任务结果的 token 用量：主键/唯一键 `(task_id, attempt)`；`input_tokens`/`output_tokens`/`cache_read_tokens`/`cache_write_tokens`/`total_tokens`（`bigint`，非负、缺失规范化 0）；`created_at`/`updated_at`；外键 `(task_id, attempt) → task_attempt ON DELETE CASCADE`；不冗余存 `run`/`node`，归属经 `task`/`run_node` 关联；不回溯存量，无记录表示未采集 |
| `ClientPresence` | 判活与电平控制：`clientId`、`lastPollAt`、`free`、`running`、`capabilities`（最近 poll 头声明）、`stopRequested`、`cancelRequestedAt`（按实例去重）。进程内状态可重建，落库仅为重启后对账 |

不变量：

- `taskId` 由本组件生成（UUIDv7），全生命周期唯一；同一 `taskId` 的不可变快照写入后不再改变（`S-05`）。
- `Task.state` 三值闭集 `queued` / `dispatched` / `done`（`S-01`）；`outcome` 只在 `done` 时存在，取 `succeeded` / `failed` / `cancelled` / `timeout`。`done` 默认终态；只有 `resumeTask` 能按 §4.10 资格把 `done` 任务重开为下一 attempt（超时类、清单内三外部码（`class=runtime`）或人工暂停 `cancelled`+`pause_requested_at`）。
- 同一 `taskId` 同一时刻最多一条 `dispatched` 事实；结果只接受一次（`S-08`）。
- `cancelRequestedAt` 是取消请求的标记，不是第四个状态：置位后任务仍按 `dispatched → done` 收敛，由 `poll` 的 `cancelInstances` 与 client 的 `cancelled` 结果兑现。
- 任务归属的 `clientId` 来自实例绑定，任务表不单独存「可改派给谁」的字段；跨 client 改派不是本组件的隐式行为（见 §4.7）。
- v3 起 `task` 增加 `task_space_path`：由上游编排在入队时传入并冻结，重派不变（`S-05`）；入队必填、非空绝对路径，历史行可能仍为空串。
- `task.result_signal` 为 opaque JSON（由 `CMP-run-orchestrator` 定义 schema，本组件只持久化与透传），存 `{ resultSignal?, confirmation? }` 复合对象，两者一起冻结并纳入 `S-05` 稳定内容；单契约上限 8 KiB。
- `task.resume_session_id` 为可选 session 标识；存在时 client 续跑该 session，只透传，不解释。
- 技能集 digest 由本组件在入队时计算并冻结；规范见 §4.4。
- `task.run_id` 为可选 opaque 关联，不建外键；手工任务没有 `runId`。带 `runId` 的任务视为 run 节点任务。
- 调度优先级事实：`answeredAt`（人工答复时间）与 `continuationAt`（当前 run 连续执行时间）互斥，只用于排队排序，不下发 client。派发顺序：已答复（按答复时间升序）→ 连续执行（按时间降序）→ 就绪 FIFO。
- 同一实例的 run 节点任务互斥：有任一下发中的任务时不下发新的 `runId` 任务；`runId` 任务下发后，该实例在其结算前不接收其他任务。无 `runId` 的手工任务保持同 digest 并发，但与 run 节点任务不重叠。
- `S-06` 的 digest 校验按 `instanceId`，不同实例互不影响；不再按 client 全局 digest 串行。
- `cancelTasks` 只取消列出的任务；`queued` 直接 `done(cancelled)`，`dispatched` 只置取消标记。`cancelInstances` 仍用于实例级回收。
- `task_usage` 写入语义：仅在 `acceptResult` 接受结果（既有归属/attempt 校验通过，`accepted=true`，含 `succeeded`/`failed`/`cancelled`/`timeout`）且 `normalizeTaskUsage(result.usage)` 非空时写入；按 `(task_id, attempt)` 做 `insert ... on conflict do update`（键取自被接受结果的 `attempt`，并发/重入不产生重复行）；先经既有事务 `settle` 结算 `task`/`task_attempt`，再在独立事务写 `task_usage`，写入包在 `try/catch` 中失败吞掉（不影响 `accepted` 返回、任务结算、run/node 推进与错误语义）；重复/迟到结果在既有校验返回 `accepted=false`，不改写已有行。
- `TaskUsage` 规范化（`normalizeTaskUsage`）：只读取 `inputTokens`/`outputTokens`/`cacheReadTokens`/`cacheWriteTokens`/`totalTokens`，值必须为有限非负安全整数（`Number.isSafeInteger && >= 0`，负数/小数/字符串/NaN/Infinity 忽略）；未知字段忽略；缺失/非法分量按 0 落库；`totalTokens` 有效则用其值，缺失/非法则由四分量求和补齐；`usage=null`/非对象/空对象/没有任何有效 token 字段 → 不写行（未采集）。
- `TaskUsage` 类型（`src/components/scheduler/types.ts` 导出，`TaskResult.usage: TaskUsage | null`）：`{inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; totalTokens?: number}`；旧 `inputTokens`/`outputTokens`/`null` 语义不变。网关执行面 `ExecutorTaskUsage` 同步可选字段并原样透传（非法字段不返回 400）。

## 3 公共契约

### 3.1 类型

```ts
type TaskState = "queued" | "dispatched" | "done";
type TaskOutcome = "succeeded" | "failed" | "cancelled" | "timeout";

type TaskDraft = {
  instanceId: string;      // 必须已在 CMP-instance 登记
  runId?: string;          // 所属 workflow run；手工任务可缺。opaque，不建外键
  nodeId: string;          // 工作流节点 ID，仅透传
  prompt: string;          // ≤ maxPromptBytes
  timeoutMs: number;       // > 0
  skillIds: string[];      // 由上游给出；解析为不可变 skillSet
  taskSpacePath: string;   // v3：run 的 task-space 绝对路径；入队必填、非空
  resultSignal?: ResultSignalContract; // v3 加法：opaque JSON；≤ 8 KiB
  confirmation?: ResultSignalContract; // v3 加法：review 额外确认工具；kind=confirmation_request、required=false
  resumeSessionId?: string;            // v3 加法：确认点续跑 session
  answeredAt?: Date;                   // 人工答复后的调度时间；与 continuationAt 互斥
  continuationAt?: Date;               // 当前 run 连续执行的调度时间；与 answeredAt 互斥
};

type ResultSignalContract = {
  version: number;
  kind: "review_verdict" | "confirmation_request";
  required: boolean;
  schema: Record<string, unknown>;
};

type EnqueueInput = { tasks: TaskDraft[]; actor?: string };

type EnqueueResult = {
  taskIds: string[];
  // 每个实例一份冻结技能集：同实例共用同一 digest，不同实例可不同（S-06）
  skillSets: { instanceId: string; skillSet: SkillSet }[];
};

type ClientReport = {
  free: number;                       // ≥ 0
  running: {
    taskId: string;
    instanceId: string;
    startedAt: string;
    lastEventAt?: string;
  }[];
  finished: { taskId: string; attempt: number; finishedAt: string }[];
};

type PollOptions = { holdMs: number };  // 契约 pollHoldMs=30000，由网关传入

type TaskEnvelope = {
  taskId: string;
  instanceId: string;
  nodeId: string;
  attempt: number;
  prompt: string;
  workspacePath: string;
  taskSpacePath: string;
  timeoutMs: number;
  skillSet: SkillSet;
  resultSignal?: ResultSignalContract;
  confirmation?: ResultSignalContract;
  resumeSessionId?: string;
  resumePrompt?: string;               // 加法（REQ-0115）：仅在 task.resume_prompt 非 NULL 时出现，trim 后非空 ≤16384 字节
};

type DispatchDecision = {
  tasks: TaskEnvelope[];      // ≤ min(free, maxTasksPerPoll)
  stop: boolean;
  cancelInstances: string[];
  nextPollAfterMs: number;    // 0 = 立即再拉
};

/** 结果 token 用量（`dashboard-stats-v1` §2.1 加法可选字段）；旧 client 可只带 input/output。 */
type TaskUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
};

type TaskResult = {
  taskId: string;
  attempt: number;
  status: "succeeded" | "failed" | "cancelled" | "timeout";
  sessionId?: string;
  message: string;
  truncated: boolean;
  stopReason: string | null;
  usage: TaskUsage | null;
  error: TaskError | null;
  signals?: TaskSignal[];
  startedAt?: string;
  finishedAt?: string;
};

type TaskError = {
  class: "workspace" | "asset" | "runtime" | "protocol"
       | "cancelled" | "timeout" | "scheduler" | "internal";
  code: string;
  message: string;
};

type ResultAck = { taskId: string; accepted: boolean };

type ClientPresenceView = {
  clientId: string;
  lastPollAt: string | null;   // 最近一次 poll；从未 poll 为 null
  free: number | null;         // 最近一次上报的可用槽位
  running: number;             // 当前在跑任务数（dispatched 未结算）
  capabilities: string[];      // 最近一次 poll 声明的能力；旧 client 为 []
};

type TaskSnapshot = {
  taskId: string;
  instanceId: string;
  nodeId: string;
  attempt: number;
  state: TaskState;
  outcome?: TaskOutcome;
  error?: TaskError;
  skillSetDigest: string;
  paused: boolean;             // 加法（REQ-0115）：pause_requested_at !== null；旧/普通任务 false
  createdAt: string;
  updatedAt: string;
};
```

```ts
type ResumeTaskOptions = {
  answeredAt?: Date;       // 人工答复时间；缺省为当前时钟
  runId?: string;          // 任务所属 run；已有 run_id 时保留
  resumePrompt?: string;   // 加法（REQ-0115）：续跑可选人工提示词；缺省/空白=默认继续，trim 后 ≤16384 UTF-8 字节
  tx?: Db;                 // 调用方事务；传入时不唤醒，由调用方提交后唤醒
};

type SchedulerService = {
  /** 上游接缝：冻结快照并入队；同批同实例必须同一技能集。 */
  enqueue(input: EnqueueInput, options?: EnqueueOptions): Promise<EnqueueResult>;

  /** 单客户端唤醒；缺省 enqueue 提交后自动调用，传入 `tx` 时由调用方在提交后调用。 */
  notifyClient(clientId: string): void;

  /** P-01：容量裁决 + 批量下发 + 对账 + 电平控制；可能挂起至多 holdMs。 */
  poll(clientId: string, report: ClientReport, options: PollOptions): Promise<DispatchDecision>;

  /** P-02：首份结果为准；未知任务 404。 */
  acceptResult(clientId: string, result: TaskResult): Promise<ResultAck>;

  /** 人工续跑：把满足重开资格（超时类/外部可续跑码/人工暂停）的同一 task 重开为下一 attempt，写入 resumeSessionId、可选 resumePrompt 与 answeredAt。 */
  resumeTask(
    clientId: string,
    taskId: string,
    resumeSessionId: string,
    options?: ResumeTaskOptions,
  ): Promise<TaskSnapshot>;

  /** 置位 `stop` 电平；不影响已下发任务。 */
  requestStop(clientId: string): Promise<void>;

  /** 对实例发起取消；任务在跑则进入取消请求态，未下发则直接取消。 */
  cancelInstances(instanceIds: string[]): Promise<{ requested: number }>;

  /** 只取消列出的任务；不同实例/其他任务不受影响；额外清空这些任务的暂停标记（彻底终止覆盖暂停意图）。 */
  cancelTasks(taskIds: string[]): Promise<{ requested: number }>;

  /** 人工暂停等待恢复（REQ-0115）：只对列出的任务打暂停/取消标记，不自行唤醒；`requested` 为实际命中的 queued+dispatched 行数。 */
  pauseTasks(taskIds: string[], options?: { tx?: Db }): Promise<{ requested: number }>;

  /** 排障与验收读口；不进入对外 REST 契约。 */
  inspect(taskId: string): Promise<TaskSnapshot>;
};

/** 节点存在性读契约；供 catalog 派生节点在线状态（harness §3.3）。 */
type SchedulerPresenceRead = {
  presence(clientIds: string[]): Promise<ClientPresenceView[]>;
};

/** 调试只读视图：一次实际下发的提示词；不含 session 与执行面内部字段。 */
type TaskPromptView = {
  taskId: string;
  attempt: number;
  state: TaskState;
  prompt: string;             // 原 task.prompt，不因续跑提示词改写
  resumePrompt: string | null; // 加法（REQ-0115）：当前任务行 task.resume_prompt
  createdAt: string;
  dispatchedAt: string | null;
  finishedAt: string | null;
};

/** 提示词历史读端口；只读投影，不改变任务状态机。 */
type SchedulerPromptRead = {
  /** 某 run 某节点的全部 task（含被确认点续跑替换的旧 task），按 created_at 升序。 */
  listTaskPrompts(input: {
    runId: string;
    nodeId: string;
  }): Promise<TaskPromptView[]>;
};
```

### 3.2 方法契约

| 方法 | 目的 | 输入 | 输出 | 错误 | 并发/事务 |
|---|---|---|---|---|---|
| `enqueue` | 冻结快照并入队 | `EnqueueInput`、可选 `EnqueueOptions.tx` | `EnqueueResult`（含 `clientIds`） | `ValidationError`、`PayloadTooLargeError`、`NotFoundError`（实例未登记）、`DatabaseUnavailableError` | 一批一个事务；同批同实例的 `skillIds` 投影不一致、或与该实例已下发未结算任务的 digest 不一致 → 整批拒绝。传 `tx` 时插入加入调用方事务且**不唤醒**，由调用方提交后 `notifyClient` |
| `notifyClient` | 唤醒指定 client 的长轮询 | `clientId` | `void` | `ValidationError`（clientId 非法） | 进程内唤醒，无持久化 |
| `poll` | 派发与对账 | `clientId`、`ClientReport`、`PollOptions`（含 `capabilities?`） | `DispatchDecision` | `ValidationError`、`DatabaseUnavailableError` | 同 `clientId` 串行（单飞）；派发预留与任务状态同事务；把能力头记入 presence |
| `acceptResult` | 接受结果并结算（含 `task_usage` 持久化） | `clientId`、`TaskResult` | `ResultAck` | `TaskNotFoundError`、`ValidationError`、`DatabaseUnavailableError` | 结算事务后经独立事务 upsert `task_usage`（异常吞掉、不影响接受/结算）；首份为准，后到只回 `accepted=false`；已结算 attempt 的迟到结果同样 `accepted=false` |
| `resumeTask` | 人工重开可续跑任务（超时类/外部清单码/人工暂停） | `clientId`、`taskId`、`resumeSessionId`、可选 `ResumeTaskOptions`（`answeredAt`/`runId`/`resumePrompt`/`tx`） | `TaskSnapshot` | `TaskNotFoundError`、`InvalidStateError`（`task_not_resumable`：非可重开 done/非本 client/暂停任务待结算）、`ValidationError`（sessionId 长度、`resumePrompt` 非字符串/超 16384 字节） | 单事务；校验提示词先于幂等/状态检查；提示词空/空白归一为缺省、重开写入 trim 后 `resume_prompt` 或 NULL 覆盖旧值；同一任务 `attempt+1`、`resume_session_id`、`answered_at` 写入、`continuation_at`/`pause_requested_at` 清空；幂等：已 queued/dispatched 且 session 相同直接返回（不改提示词/attempt）；传 `tx` 时不唤醒 |
| `requestStop` | 置位停止电平 | `clientId` | `void` | 无 | 幂等 |
| `cancelInstances` | 取消实例任务 | `instanceIds` | `{requested}` | `ValidationError` | 幂等；按实例去重 |
| `cancelTasks` | 只取消列出的任务 | `taskIds` | `{requested}` | `ValidationError`（非 UUID/空数组） | 幂等；`queued` 直接取消，`dispatched` 只置取消标记；不触碰其他任务 |
| `inspect` | 读任务快照 | `taskId` | `TaskSnapshot` | `TaskNotFoundError` | 只读 |
| `presence` | 读 client 观测 | `clientIds[]` | `ClientPresenceView[]` | `DatabaseUnavailableError` | 只读；未观测过的 client 返回 `lastPollAt=null`、`free=null`、`running=0`、`capabilities=[]` |
| `listTaskPrompts` | 读提示词历史 | `runId`、`nodeId` | `TaskPromptView[]` | `ValidationError`（`runId` 非 UUID / `nodeId` 为空或超 200） | 只读；按 `created_at`、`id` 升序；按 `task.run_id` 归属；不取锁、不改状态 |

- 错误类型定义在 [`CMP-kernel`](../kernel/spec.md)；`TaskNotFoundError` 对应 `404 task_not_found`，与「任务不存在」同义，用于 `P-02` 与未知 `taskId`。
- `enqueue` 与 `poll` 的入参使用领域类型，不出现 HTTP 头、协议版本或 DTO 字段名；`CMP-http-gateway` 负责映射。
- `poll` 的长轮询挂起在本组件：`enqueue`（缺省路径）与 `acceptResult` 唤醒同一 `clientId` 的等待者，`holdMs` 到期返回空批。挂起是进程内行为，调度器单进程部署；多实例部署不在本轮范围。
- 派发与关联数据必须同时可见：`CMP-run-orchestrator` 的派发把 `enqueue({ tx })` 与 `run_node.task_id` 放进同一事务，提交后调 `notifyClient`，避免 poll 在下发的任务里拿不到 `runId`。
- `poll` 不抛「无任务」错误：无任务返回空批，`nextPollAfterMs` 为 `0`（服务端已挂起一个周期）。

## 4 状态机与不变量

### 4.1 任务状态机

```
enqueue ──▶ queued ──dispatch──▶ dispatched ──settle──▶ done
                ▲                    │
                └──requeue（attempt+1）┘
done(timeout / 外部可续跑码 / 人工暂停 cancelled) ──resumeTask（可带 resumePrompt）──▶ queued（attempt+1，resumeSessionId）
```

- `queued`：可派发。`notBefore` 未到（退避中）或实例不可派发（retired / 未登记）时不派发。
- `dispatched`：已下发且未结算。满足 §4.3 的重派条件时回到 `queued`。
- `done`：默认终态；`outcome` 与 `error` 在结算时一次写入。仅 `resumeTask` 可按 §4.10 重开资格把 `done` 重开为 `queued`（`attempt+1`，清 `outcome`/`error`/`pause_requested_at`，写 `resume_prompt`）；`pauseTasks` 也可对 `queued` 任务直接结算 `done(cancelled)` 并打暂停标记。
- 未确认重发（`S-03`）不改变状态与 `attempt`：仍是 `dispatched`，下一次 poll 把同一 `taskId` 再放进 `tasks`。

### 4.2 契约职责落点

| 契约 | 本组件落点 |
|---|---|
| `S-01` | §4.1 状态机；任务表唯一写入口；同一 `taskId` 只 `dispatched` 给绑定的 client |
| `S-02` | §4.3 重派：`dispatchedAt + timeoutMs + resultGraceMs` 或 `lastPollAt + clientSilentMs` 超时且**未收到结果** → `queued`，`attempt + 1` |
| `S-08` 补充 | 已收到失败/超时结果的任务**不回队**（§4.5，2026-11-11 裁决）；只有未回报才按 `S-02` 回队 |
| `S-03` | §4.3 未确认重发：`dispatched` 且不在 `running[]`、不在 `finished[]`、无结果 → 下一跳原样重发 |
| `S-04` | `poll` 的批量上限 `min(free, maxTasksPerPoll)`；同 client 单飞，不超卖 |
| `S-05` | §4.4 快照冻结；重派只递增 `attempt` |
| `S-06` | §4.4 同实例 digest 一致：入队拒绝 + 派发复核 |
| `S-07` | §4.6 `stop` / `cancelInstances` 电平，持续到 client 的 `running[]` 不含对应任务 |
| `S-08` | §4.7 首份结果为准；未知 `taskId` 抛 `TaskNotFoundError` |

### 4.3 重派与未确认重发

判定顺序（每次 `poll` 与定时对账时执行）：

1. **未确认重发**：任务 `dispatched` 给 C，但本次 `report.running` 与 `report.finished` 都不含它、且没有已接受结果 → 本次 `tasks` 原样重发（同 `attempt`）。适用于「响应丢失」；`attempt` 不递增。重发同样计入 `S-04` 的容量（`tasks.length ≤ min(free, maxTasksPerPoll)`），超出容量的部分留到下一条 poll。
2. **静默回队**：`now - C.lastPollAt > clientSilentMs`（契约常量 120000）→ C 上的 `dispatched` 任务回到 `queued`，`attempt + 1`，`notBefore = now`。
3. **超时回队**（未收到结果）：`now > dispatchedAt + timeoutMs + resultGraceMs`（契约常量 `resultGraceMs=60000`）→ 回到 `queued`，`attempt + 1`，`notBefore = now + taskRetryDelayMs`。
4. **失败结果**：不回队，直接结算（§4.5）。
5. **取消超时结算**：`cancelRequestedAt` 非空且 `now - cancelRequestedAt > cancelSettleMs`（常量 60000）→ `done(cancelled)`，不依赖 client 回报；取消中的任务不再进入未确认重发，也不占 `S-04` 容量。阈值到点前仍保持 `dispatched`，继续下发 `cancelInstances`。

- 重派后 `tasks` 只回**同一 client**（实例粘性，见 §4.7）；`S-02` 允许重派，但本组件把「另一个 client」排除在外。
- 重派可能与旧副本重叠；旧副本结果先到则照常接受（`S-08`），新副本结果回 `accepted=false`。这是契约 §8 的既定代价。
- `running[].lastEventAt` 只作观测（记录最近事件时间供排障），不参与重派、判活或排序（`OQ-18` 的结论）。

### 4.4 快照冻结与技能集

- 入队时冻结 `prompt`、`taskSpacePath`、`workspacePath`、`timeoutMs`、`skillSet` 五要素；`workspacePath` 取自 `CMP-instance` 的实例登记，`taskSpacePath` 由上游编排传入（v3 起），二者不由任务改。
- 入队时按「实例」冻结技能集：同一批里指向同一实例的任务必须解析出同一 `skillIds` 投影；不同实例各自冻结，互不影响。
- `skillSet` 由 `skillIds` 解析为不可变包引用（经 `SkillPackageSource.currentForSkill`）：

```ts
type SkillPackageRef = {
  packageId: string;   // 不可变内容标识，由 CMP-skill 发放
  name: string;
  version: string;
  digest: string;      // sha256:<hex>，包字节摘要
  sizeBytes: number;
  etag: string;        // 与 P-03 的 ETag 一致
};
type SkillSet = { digest: string; packages: SkillPackageRef[] };
```

- `skillSet.digest` 的规范化口径（契约 `S-06` 要求「规范化由调度器定义」）：按 `packageId` 升序排列，对每项取 `[packageId, version, digest, sizeBytes]`，序列化为 UTF-8 JSON 数组后取 `sha256:<hex>`。空技能集为 `[]` 的摘要。
- 同一实例上已下发未结算任务（`dispatched`）的 `skillSet.digest` 必须相同：`enqueue` 时若实例已有已下发未结算任务且 digest 不同 → 该实例的任务整批拒绝；`poll` 派发前复核，不一致不派发（任务留在 `queued`）。
- 技能包在任务进行中被保存成新版本时，原 `packageId` 不再由 `CMP-skill` 提供（当前不保留历史包）→ `P-03` 返回 404，client 报 `failed(asset)`，本组件按 §4.5 处理；不在任务进行中改写快照。

### 4.5 结果结算

`acceptResult` 判定：

1. `taskId` 未知或不属于该 `clientId` 的实例 → `TaskNotFoundError`（`404 task_not_found`）。
2. 任务已 `done` → `accepted: false`。
3. 否则按 `(taskId, attempt)` 查 `task_attempt`：无该行或已 `settled_at` → `accepted=false`；否则接受，写 `done` 与 `outcome`/`error`。同一 attempt 只接受一次；未结算的旧副本结果仍算首份。

**失败或超时的结果直接结算，不自动重派**（用户 2026-11-11 裁决）：

| 结果 | 结算 |
|---|---|
| `succeeded` | `done(succeeded)` |
| `cancelled` | `done(cancelled)` |
| `timeout`（`idle_timeout` 或 `prompt_timeout`，含未知总超时码） | `done(failed)`，`error` 保留原 `code` |
| `failed` + `class=workspace` | `done(failed)`；同一 run 的其余 `queued`/`dispatched` 任务置 `done(failed)`；其他 run 的任务保留 |
| `failed` + 其他 class | `done(failed)`（`class=cancelled` 时记 `done(cancelled)`） |

- 失败原因仍按 `status`/`error.class`/`error.code` 写入任务，供上游展示与排障；只是不再自动回队。
- 需要重跑时由上游新建任务（新 `taskId`、重新入队），或等 `S-02` 的未回报重派；不在调度器内隐式重试。
- **未回报的重派不是失败重试**：`S-02` 的静默或 `timeoutMs + resultGraceMs` 过期（client 崩溃、响应丢失）仍会回队，否则任务会永久卡在 `dispatched`。回队次数上限 `taskMaxAttempts`（默认 3，可配置），用尽后 `done(failed)`。
- **人工续跑不是自动重派**：`resumeTask` 只由上游在 `waiting_resume` 时显式调用；按 §4.10 资格重开 `done`（超时类/外部清单码/人工暂停）为下一 attempt，写 `resume_session_id` 与可选 `resume_prompt`，不改快照的 prompt/taskSpace/workspace/timeout/skillSet（`task.prompt` 永不改写，人工提示词只在续跑 attempt 下发）。重开会递增 `attempt`，因此也会消耗 `taskMaxAttempts` 的未回报回队预算；client 正常回报的超时结果不受影响。
- 「调度器误判重派、被 client 拒绝」不计入尝试次数：`failed(scheduler)` 直接结算。
- 重派不改变快照；`attempt` 单调递增。
- **结果 token 用量持久化**：接受结果后（结算事务已提交）按 `normalizeTaskUsage(result.usage)` 写入 `task_usage`；至少一个有效 token 字段才写，否则不写行（未采集）；按 `(task_id, attempt)` upsert（同 task 多 attempt 各自成行，重复/并发不重复累计）；写入失败被吞掉、不改变 `accepted`/任务结算/推进语义（`REQ-0104` / `dashboard-stats-v1` §5/§8）。

### 4.6 停止与取消（`S-07`）

- `requestStop(clientId)`：该 client 的 `poll` 返回 `stop: true` 且 `tasks: []`，直到 client 退出。停止不迁移任务：该 client 的 `queued` 任务保持在队，等待该 client 恢复或运维改派（跨 client 改派见 §4.7）。
- `cancelInstances(instanceIds)`：对命中实例的在跑任务置 `cancelRequestedAt`，`poll` 继续回 `cancelInstances` 直到这些任务结算；未下发任务直接 `done(cancelled)`；`queued` 任务从队列移除。取消中的任务不再重发、不占容量；超过 `cancelSettleMs`（60000）仍未结算时，调度器自行 `done(cancelled)`，不依赖 client 回报。
- `cancelTasks(taskIds)`：只处理列出的任务；`queued` 直接 `done(cancelled)`，`dispatched` 只置 `cancelRequestedAt`，`done` 不变。`poll` 的 `cancelInstances` 仍由带取消标记的 dispatched 任务派生；因为 run 节点任务在实例上互斥，实例级电平不会同时取消同实例的其他 run 任务。
- 电平信号幂等：重复请求不重复计数；取消生效以任务结算为准，不以 client 回执为准。

### 4.7 实例粘性与排障读口

- 实例首次派发时绑定 `clientId`（以 `CMP-instance` 登记为准），之后该实例的任务只发给该 client；`S-02` 的重派不跨 client。跨 client 改派需要运维在 `CMP-instance` 显式改绑（另立管理面，当前不做）。
- `inspect` 只读任务快照，供排障、验收与后续只读面使用；**运行编排的启动恢复**也用它：`CMP-run-orchestrator.resumePending` 对 `dispatched` 的节点按 `taskId` 对账。契约 §12 的只读状态端点仍未定，不在本组件新增对外端点。
- `listTaskPrompts` 是 `task` 上 prompt 历史的**只读投影**：`task` 仍是唯一权威与唯一写入口，本方法不写、不外泄 session/attempt 内部 ID；按入队时冻结的 `task.run_id` 与 `nodeId` 过滤。`task` 存 `run_id`（nullable，无外键），仍不存 `visit`；`visit` 由 run 侧的 `run_node.task_id` 锚点归属。

### 4.8 节点可用性与派发门禁

派发新任务前依次判定：

1. 实例可用：`InstanceService.isDispatchable(instanceId, clientId)`（实例 `active` 且绑定该 client）。
2. 节点可用：`NodeDirectory.isDispatchable(clientId)`（`CMP-harness` 中已绑定该 `clientId` 且 `enabled`）。
3. 任一不满足 → 不派发，任务留在 `queued`；不报错、不消耗 `attempt`。

- **节点停用（`enabled=false`）**：不派发新任务；在跑任务继续跑完；不向 client 下发 `stop`（`stop` 只由 `requestStop` 触发）。实例侧只有 `retired` 会挡住派发；执行失败不再摘除实例（2026-11-12 删除 `blocked`）。
- **凭据解析**：执行端 Bearer token 经 `ExecutorAuthenticator.resolveClientId` 解析（由 `CMP-harness` 在 `harness.client_token` 上实现），不读配置、不做启动期交集校验。
  - 未知 token（含已解绑、已轮换的旧 token）：`401 unauthorized`（client 停止并退出，契约 §4.1）。
  - token 有效但节点停用：鉴权通过，但**不派发**（空批、不消耗 `attempt`），记一条 warning；不返回 `401`，避免管理动作把 client 踢下线。
  - token 有效但实例不可用：同样不派发，任务留在 `queued`。
  - 启动期不再比对「配置 token ∩ 节点目录」：凭据与节点在同一行，天然一致；`listClientIds` 只用于排障与启动日志。
- **presence 读**：`SchedulerPresenceRead.presence` 返回最近 poll 时间、最近上报 `free` 与在跑数；`catalog` 按 [`CMP-harness` §3.3](../harness/spec.md) 的口径派生在线状态。presence 是进程内观测，调度器重启后到首次 poll 前为 `null`（展示为 `unknown`）。

### 4.9 排队优先级与按实例门禁

- 排队任务的选取顺序：`answered_at` 非空（升序）→ `continuation_at` 非空（降序）→ `created_at` 升序；同键按 `id`。未确认重发仍排在新任务之前并占用容量。
- `S-06` 按实例校验：同一实例已有已下发任务时，只允许同 digest 的候选；不同实例可带不同 digest 并发（不再使用 client 级 `activeDigest` 过滤）。
- 带 `runId` 的任务按实例互斥：实例上存在任一下发中的任务（包括取消中的任务）时不下发新的 `runId` 任务；`runId` 任务下发后，在其结算前该实例不下发其他任务（含无 `runId` 的手工任务）。手工任务之间仍保持同 digest 并发。
- `resumeTask` 重开任务时写入 `answered_at`（人工答复优先），清空 `continuation_at`，并可由调用方事务参与重开；`cancelTasks` 只影响列出的任务。

### 4.10 外部可续跑重开资格、续跑提示词与人工暂停（`REQ-0115`，2027-01-01）

> 需求见根 [`REQ-0115`](../../../../../docs/requirements/REQ-0115-external-interruption-resume-and-human-pause-terminate.md)、跨项目验证用例 [`WS-TC-0129`](../../../../../docs/test_matrix/WS-TC-0129-external-interruption-resume-and-human-pause-terminate.md)；迁移 `0010_external_interrupt_resume_and_pause.sql` 为纯加法（`task` 增 `resume_prompt` 与 `pause_requested_at`，`task_attempt` 增 `resume_prompt`）。

- **共享策略唯一来源**：`src/components/scheduler/resume-policy.ts`（从 `scheduler/index.ts` 导出）定义 `MAX_RESUME_PROMPT_BYTES=16384`、`RESUMABLE_TIMEOUT_CODES=["timeout","prompt_timeout","idle_timeout"]`、`RESUMABLE_EXTERNAL_ERROR_CODES=["external_gateway_auth_failed","external_upstream_unavailable","external_network_failed"]`、`RUN_INTERRUPT_KINDS=["timeout","external","manual_pause"]`、`RunInterruptKind`、`isResumableTimeoutError`/`isResumableExternalError`/`isResumableTaskError`；运行编排与本组件均引用它，禁止第二套清单漂移。可扩展入口：新增 case 只扩展该清单并同步 client/UI/测试/文档，未命中默认拒绝重开/保持终态（`REQ-0115-OQ1`）。
- **结果/错误闭集不变**：`TaskResult.status`、`TaskError.class`、`TaskOutcome`、`TaskState` 不变；三个外部码为 `status=failed` + `class=runtime` 的开放 `error.code`，按既有 `acceptResult` 正常校验/结算为 `done(failed)`，不 400 丢结果；旧 client 不产出该码、旧 scheduler 将其按 `failed` 终态接受。
- **`resumeTask(clientId, taskId, resumeSessionId, options?)`**：校验顺序 `clientId` → `taskId` UUID → `resumeSessionId` 1–200 → `normalizeResumePrompt(options.resumePrompt)`；提示词校验先于幂等/状态检查：非 string（含 null/数字/布尔）→ `ValidationError("resumePrompt","必须是字符串")`；`trim()` 后空/空白归一为 `undefined`、不写值；trim 后 UTF-8 > 16384 → `ValidationError("resumePrompt","不能超过 16384 字节")`；否则写 trim 后字符串。幂等：任务 `queued`/`dispatched` 且 `resume_session_id === resumeSessionId` 直接返回当前快照（不改 `resume_prompt`/`attempt`，忽略新提示词），session 不同 → `InvalidStateError("task_not_resumable")`。
- **重开资格（`store.reopen`，默认拒绝）**：`state='done'` 且满足任一才重开，否则 `InvalidStateError("task_not_resumable")`：① `outcome='failed'` 且（`error->>'class'='timeout'` 或 `error->>'code' ∈ RESUMABLE_TIMEOUT_CODES` 或（`error->>'class'='runtime'` 且 `error->>'code' ∈ RESUMABLE_EXTERNAL_ERROR_CODES`））；② `outcome='cancelled'` 且 `pause_requested_at is not null`（人工暂停任务）。`dispatch_attempts_exhausted`、普通 `failed`、`succeeded`、无 session 的外部失败等均不满足；调度器不校验 result `sessionId`（由 run 层判定）。
- **重开写入**：`state='queued'`、`attempt=attempt+1`、`resume_session_id=$session`、`resume_prompt=$resumePrompt|null`（无提示词重开显式写 NULL 覆盖旧值）、`outcome=null`、`error=null`、`finished_at=null`、`dispatched_at=null`、`cancel_requested_at=null`、`pause_requested_at=null`、`answered_at=$answeredAt`、`continuation_at=null`、`run_id=coalesce(run_id,$runId)`、`not_before=$now`、`updated_at=$now`；`task.prompt` 永不改写；重开后旧 attempt 迟到结果仍按既有 `task_attempt.settled_at`/`attempt` 判定 `accepted=false`。
- **下发与 attempt 快照**：`mappers.envelope` 仅在 `resume_prompt` 非 NULL 时输出 `resumePrompt`（`resume_session_id` 非空照旧输出 `resumeSessionId`）；`store.markDispatched` 将当前 `task.resume_prompt` 写入/更新到 `task_attempt.resume_prompt`（新 attempt 快照；attempt 1 普通任务为 NULL）；`markResent` 同 attempt 重发不覆盖已有 `task_attempt.resume_prompt`。`mappers.snapshot` 输出 `paused = (pause_requested_at !== null)`；`service.promptView` 输出 `resumePrompt = row.resume_prompt`（`prompt` 仍为原 `task.prompt`）。
- **`pauseTasks(taskIds, {tx?})`（人工暂停等待恢复，仅由 run 层在 `cancel {mode:"pause"}` 时调用）**：入参同 `cancelTasks`（非空 UUID 数组、去重，非法 `ValidationError("taskIds","必须是非空 UUID 数组")`）；幂等写入：`state='queued'` → `state='done'`、`outcome='cancelled'`、`error='{"class":"cancelled","code":"manual_pause","message":"人工暂停"}'::jsonb`、`pause_requested_at=coalesce(...,now)`、`finished_at=coalesce(...,now)`（不置 `cancel_requested_at`）；`state='dispatched'` → `cancel_requested_at=coalesce(...,now)`、`pause_requested_at=coalesce(...,now)`（不结算，等待 client 回报或 `cancelSettleMs` 对账；`poll`/`cancelTargets` 继续下发 `cancelInstances` 且不重发/不占容量）；`state='done'` 不改。返回 `{requested}` 为本次命中的 queued+dispatched 行数；传 `tx` 时加入调用方事务且不自行唤醒（回滚不留标记、提交后由调用方 `notifyClient`），缺省自建事务后 `notifyAll()`。
- **`cancelTasks`（彻底终止）**：既有行为保持（`queued` 直接 `done(cancelled)`、`dispatched` 置/保留取消标记、`requested` 只统计 queued+dispatched），额外清空目标任务的 `pause_requested_at`（含已结算 `done` 但带暂停标记的行，使彻底终止覆盖暂停意图，之后不可因暂停标记重开；该清理不计入 `requested`）。
- **`acceptResult`/`reconcileUnreported`**：`acceptResult` 既有校验/首份结果/旧 attempt 拒绝不变；带 `pause_requested_at` 的任务收到 `status="cancelled"` → `done(cancelled)` 保留暂停标记（error 按 client 结果保存），收到其他 status 按既有结算但 reopen 资格不匹配（由 run 层按实际结果优先处理）。`reconcileUnreported`：`cancel_requested_at` 超 `cancelSettleMs` 自行结算 `done(cancelled)`，若 `pause_requested_at !== null` 写 `error={class:"cancelled",code:"manual_pause",message:"人工暂停，任务已停止"}`，否则保持既有 `error=null`；未回报重派耗尽仍 `done(failed)` + `scheduler/dispatch_attempts_exhausted` 且不可重开；普通静默/超时回队/重发/attempt 递增规则不变。`reopen`/`cancelTasks`/`resumeTask` 清空 `pause_requested_at`。
- **验证**：`tests/db/external-interrupt-resume-migration.test.ts`（0010 存量升级默认值/回填 `waiting_resume` 节点 `interrupt_kind='timeout'`/历史终态不动/check 约束拒绝非法 `interrupt_kind`、负 `resume_count`、空/超 16384 字节与多字节边界/重复幂等）、`tests/components/scheduler/service.test.ts`（提示词校验/trim/边界/attempt 快照与覆盖/重开资格三外部码+超时+暂停与拒绝矩阵/幂等/旧 attempt 拒绝/`pauseTasks` queued+dispatched+done+tx/`cancelTasks` 清标记/对账暂停结算与耗尽/`snapshot.paused`/`promptView.resumePrompt`）、`tests/components/scheduler/validate.test.ts`（`normalizeResumePrompt`、`TaskDraft` 不带 `resumePrompt`）。

## 5 依赖与边界

允许依赖：

- `CMP-instance` 的读契约（`get` / `isDispatchable` / 绑定信息）；
- `CMP-kernel` 的 `SkillPackageSource` 端口（冻结技能集时解析包引用）、`NodeDirectory` 端口（派发前校验节点可用）、`ExecutorAuthenticator` 端口（执行端鉴权）、`Clock`、`IdGenerator`、错误类型、分页类型；
- `CMP-platform` 的 `Db`（事务与查询）。

禁止依赖：

- `CMP-http-gateway`、`CMP-catalog`、写服务；在组件内拼 HTTP 响应或 DTO；
- 直接读写 `instance` 表、`harness` 表、`skill` 表或存储根；调用 client（调度器不发起任何执行面 HTTP 请求）；
- 编排/工作流组件；fan-out 规划与 prompt 组装。

数据所有权补充：`task_usage` 归本组件唯一写入（`acceptResult` 结果接受路径），`CMP-run-orchestrator` 的统计聚合只读；其他组件不写该表。`execute`/`run` 不直接读写 `task_usage`。

组合根注入：`SchedulerService` 由入口创建，注入 `Db`、`InstanceService`、`SkillPackageSource` 实现与 `Config` 的执行面参数；`http-gateway` 只调用公开方法。

## 6 验证计划

实现工序按以下矩阵落测试；场景卡 [`SCN-0201`–`SCN-0205`](../../scenarios/workflow-orchestration/execution-scheduling/) 给出 3 正 1 反的较低层断言。

| 覆盖 | 用例 |
|---|---|
| 状态机 | 入队 → 派发 → 结算；重派回到 `queued`；`done` 后不可写；`inspect` 不改变状态 |
| `S-04` | `free=0` 空批；`free=3` 返回 ≤3；`free > maxTasksPerPoll` 截断到 10；同 client 并发 poll 不超卖 |
| `S-03` | 不在 `running[]`/`finished[]`/无结果 → 原样重发，`attempt` 不变 |
| `S-02` | 静默超过 `clientSilentMs` 回队；`timeoutMs + resultGraceMs` 过期回队；回队后 `attempt + 1`、快照不变 |
| `S-06` | 同实例不同 digest 入队被拒；同实例已下发未结算任务同 digest 才派发；不同实例不同 digest 可按容量并发 |
| `S-08` | 首份 `accepted=true`、第二份 `accepted=false`；未知 `taskId` → `TaskNotFoundError`；旧副本先到结果被接受；已结算 attempt 的迟到结果被拒绝 |
| 人工续跑 | `done` 满足超时类/三外部码/人工暂停资格经 `resumeTask` 变 `queued`、`attempt+1`、`resumeSessionId` 与可选 `resumePrompt`；普通 failed/succeeded/耗尽/非本 client 不可重开；重复调用幂等；重开后旧 attempt 结果被拒绝 |
| 外部中断/提示词/暂停（`REQ-0115`） | 三个外部码（`class=runtime`）+人工暂停 `cancelled`（`pause_requested_at`）可重开，普通 failed/succeeded/耗尽/非本 client 拒绝；`resumePrompt` 校验/trim/空/非字符串/超 16384 字节、envelope 下发、`task.resume_prompt` 覆盖/无提示词写 NULL、`task_attempt.resume_prompt` 快照与 `markResent` 不覆盖、`prompt` 不变；`pauseTasks` queued 结算/`dispatched` 标记+取消下发/幂等/`tx` 回滚不唤醒；`cancelTasks` 清暂停标记（含已结算暂停行）；对账暂停结算写 `manual_pause` error、普通取消保持 `error=null`、耗尽仍 `dispatch_attempts_exhausted`；`snapshot.paused`；迁移 0010 兼容/约束/回填/重复 |
| 结算策略 | 上表每类 `status`/`class` 各一例，均直接 `done` 且不再派发；未回报回队用尽 `taskMaxAttempts` 后 `done(failed)`；退避期不派发 |
| 用量持久化 | 完整/旧格式/仅 total 的 `usage` 按 `(task_id, attempt)` 落库、缺 total 由分量求和；空值/缺失/非法/未知/部分合法安全；同 task 多 attempt 各自成行；失败/取消/超时带 usage 同样落库；重复上报不重复累计；写入失败不影响接受/结算/推进；断言见 `TC-EXU-001`–`004`、`TC-RUN-USAGE-001`–`005` |
| 控制 | `stop` 后 `tasks` 为空且 `stop=true`；取消后 `cancelInstances` 持续到结算；未回报的取消任务在 `cancelSettleMs` 前不重发、不占容量，超时后自行 `done(cancelled)`；重复请求幂等；`cancelTasks` 只取消目标任务 |
| 调度 | 已答复 > 当前 run 连续（新结算优先）> 就绪 FIFO；带 `runId` 的任务同实例串行；同实例不同 digest 被门禁；跨实例不同 digest 可并发；workspace 失败只结算同一 run 的其他任务 |
| 节点门禁 | 节点未绑定/停用 → 不派发且 `attempt` 不变；节点恢复后继续派发；在跑任务在停用后仍完成 |
| presence | 未 poll 过返回 `null`；poll 后返回时间、`free`、在跑数；重启后回到 `null` 直到首次 poll |
| 提示词读端口 | 按 `runId + nodeId` 过滤，按 `created_at` 升序返回，含同节点被替换的旧 task；别的 run/node 不返回；空结果 `[]`；非法 `runId`/`nodeId` 抛 `ValidationError` |
| 长轮询 | 无任务挂起到 `holdMs` 返回空；`enqueue` 唤醒等待者；`nextPollAfterMs=0` |
| 架构 | 只依赖 `instance` 读契约、`kernel`、`platform`；无 HTTP 类型；无跨组件 store 导入 |

## 7 预算与运行

- 预算上限：源码 + 规格 + 测试 ≤120k token；当前规格约 12 KB。
- 单独验证入口：`src/components/scheduler/service.ts` 的 `createScheduler`；命令 `bun test tests/components/scheduler`。
- 测试环境说明：本机系统 PostgreSQL 为 18，仓库 `.local/pg` 指向不存在的 PG16/`.local/pgdata` 为 PG16 数据目录（既有环境问题，不属本组件产品变更）；调度器/迁移测试在每次命令内用 `initdb` 启动临时隔离 PG18（`TEST_DATABASE_URL` 指向临时库，结束停库并清理），不触碰 54330/共享库/3100/demo。`tests/db/schema.test.ts` 的 `pg_constraint` 查询加 `contype <> 'n'` 兼容 PG18 新增的内部 NOT NULL 行（非空仍由列信息断言覆盖），仅测试兼容，不影响产品迁移。
- 当前状态：`active`。契约冻结在前（[`executor-http-v3`](../../contracts/executor-http-v3.md)）；实现在 [`2026-11-11-scheduler-layer-implementation`](../../../history/works/2026-11-11-scheduler-layer-implementation/result.md) 落盘，失败结果不自动重派按 2026-11-11 裁决；调度优先级、按实例 run 串行与任务级取消见 [`2026-12-21-workspace-run-scheduling`](../../../works/2026-12-21-workspace-run-scheduling/result.md)；结果 token 用量持久化 `task_usage` 于 2026-12-29 增加（`REQ-0104` / `dashboard-stats-v1`，迁移 `0007_task_usage.sql`）。

## 8 待定

- 任务列表规模上界（几十 vs 上千）与批量下发查询的索引策略，属实现取舍，不改契约。
- 失败不自动重派已定（2026-11-11）；若将来要按类别重试，需重开本节并给出 token 成本评估。
- `inspect` 是否升级为对外只读面（契约 §12 待定），待排障需求出现后定。
- 人工续跑与未回报回队共用 `attempt`，是否拆分两套计数（当前共用，人工续跑会计入 `taskMaxAttempts`）。
