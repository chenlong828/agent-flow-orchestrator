---
layer: design
module: global
status: current
updated: 2027-01-01
---

# 系统架构

本文是编排服务的现行系统视图：运行形态、组件边界、依赖方向、数据所有权与契约规则。组件契约细节见 [`components/`](components/)，产品 API 见 [`components/http-gateway/spec.md`](components/http-gateway/spec.md)，与执行端的协议见 [`contracts/executor-http-v3.md`](contracts/executor-http-v3.md)。

## 1 系统形态

- **运行形态**：一个 Bun 进程 + 一个 PostgreSQL 数据库的模块化单体；18 个组件、**28** 张表、**11** 个迁移（`0001_baseline.sql` 为基线，其后只追加；`0007_task_usage.sql` 新增 `task_usage`；`0008_run_input_media_types.sql` 将 `run_input.media_type` 约束放宽为 7 类初始资料媒体类型并保留历史图片数据；`0009_harness_proxy.sql` 为 `harness` 加法式新增 5 个可选代理列与 check 约束，默认 NULL 兼容既有数据；`0010_external_interrupt_resume_and_pause.sql` 为 `run_node` 加法新增 `interrupt_kind`/`resume_count`/`resume_prompt`、`task` 新增 `resume_prompt`/`pause_requested_at`、`task_attempt` 新增 `resume_prompt` 及 check 约束，仅回填既有 `waiting_resume` 节点 `interrupt_kind=timeout`，不改历史终态；`0011_remove_node_visit_limit.sql` 去掉 `run_node`/`run_artifact` 的 `visit <= 100` 上限、保留 `visit >= 1`，既有行不动）。
- **对外契约**：产品 API 以 `/api/v1` 为基础路径，另有 `/healthz`；执行面端点位于 `/api/v1/executor/*`（7 个）；开发者文档为 `/docs`（Swagger UI）与 `/openapi.yaml`。本仓库不提供 CLI、SDK/库或产品 UI。
- **协作项目**：`agent-flow-ui` 消费产品 API；`agent-flow-client` 通过执行面协议执行节点任务并回传结果、会话日志与归档。两者都是独立项目，只按 REST 契约交互。
- **安全边界**：产品 API 无登录/鉴权，默认只监听 `127.0.0.1`，`X-Actor` 只用于显示、不是身份。执行面使用 Bearer 凭据；`EXECUTOR_AUTH=off` 的开发期身份旁路仅限本机开发，对外暴露前必须开启。

### 1.1 能力链与主流程

1. **能力资产**：登记 Harness（执行节点目录）、工具、Skill（zip 包、草稿发布与单文件导入）与专家（人设 + 有序 Skill 装配）。
2. **工作流定义**：保存并校验图（阶段、节点、边、布局与视口）；可导出/导入 DSL，或以整体包迁移工作流、专家与 Skill 原包。
3. **启动运行**：以工作流、Harness、client 工作区绝对路径、启动诉求与可选初始资料（图片与通用附件）创建 run，启动时冻结图快照；按工作区登记/复用实例并进入运行队列。
4. **节点推进**：run 取得工作区执行位后，把当前节点交给调度器；执行端通过 `P-01` 轮询取任务，在 client 工作区执行，经 `P-04` 上传会话日志后再经 `P-02` 交结果。
5. **结果语义**：`review` 判定失败或 `confirm` 驳回时，沿回退边重跑祖先节点；`confirm` 等待外部决策；超时与明确外部原因可续跑失败（外部模型网关认证失效/上游不可用/网络异常，清单可扩展且默认终止）带 `sessionId` 时由节点/run 进入 `waiting_resume`，人工可带/不带可选续跑提示词继续同一 task/session；停止时人可选“暂停等待恢复”（`cancel {mode:"pause"}` 保留任务/会话进入 `waiting_resume(manual_pause)`）或“彻底终止”（既有终态）；终态 run 下发归档指令，执行端经 `P-05` 上传 task-space 归档。
6. **定时执行**：触发器按周期产生触发事实，预定义任务按触发器内的绑定启动运行，并记录启动执行结果。
7. **观测与统计**：可读取运行详情、节点提示词记录、会话日志、session 事件/SSE 与运行文件；client 工作区可单独浏览、读取文本与创建目录；`GET /api/v1/stats/dashboard`（`API-90`）对运行、节点、任务、耗时、token 与资产/调度快照做只读聚合（固定批量查询、统一 `now`、无 N+1），数据权威为 PostgreSQL，token 原始采集来自 `af-client` 的结果上报。

### 1.2 关键规则

- 同一工作区（`instance_id`）同一时刻最多一个 `running` run，其余处于 `queued` / `waiting_confirm` / `waiting_resume`；不同工作区可并行。排队顺序为已答复（`answered_at` 升序）→ 续跑（`continuation_at` 降序）→ 就绪（`queued_at` 升序）。`waiting_resume` 区分 `interruptKind`：`timeout`/`external`/`manual_pause`（旧/缺失按 `timeout` 归一）；仅超时/清单外部可续跑结果（均带 session）、人主动暂停与续跑排队窗口撤回可进入，无 session/未命中清单/内部失败/未提及特殊情况仍既有终态；暂停仅来自人主动 `cancel {mode:"pause"}`，彻底终止保持既有 `cancelled` 终态并清暂停意图。
- 同一个 run 同一时刻最多一个活动节点，节点串行推进；回退重跑使 `visit` 加一，历史节点行保留。
- 启动后图快照与名称不再改变；run 进入终态时清空活跃引用，历史读取 `*_ref_id` / `*_name` / `graph_snapshot`。
- 执行面采用 at-least-once 语义：只有“未回报”的任务会重派；执行端上报的失败、超时与技能包摘要不匹配直接结算，不自动重派。
- `CMP-scheduler` 拥有 `task` / `task_attempt` / `task_usage`（结果被接受时幂等写入 token 用量；重开资格、续跑提示词、暂停标记与 `resume-policy` 共享清单的唯一来源）；`CMP-run-orchestrator` 拥有 `workflow_run` / `run_node` / `run_artifact` / `run_input`。二者不直接写对方的表；`CMP-run-orchestrator` 的耗时派生与 Dashboard 统计聚合（§4.13/§4.14）可按只读方式批量查询 `task`/`task_attempt`/`task_usage` 与资产快照表。
- Skill 包、运行日志、归档与初始资料（图片与通用附件）的字节经 `FileStore` 存取；其他组件不直接读写存储根。

## 2 契约边界原则

| 层级 | 契约面 | 禁止 |
|---|---|---|
| 函数 / 类 | 公开方法签名、输入输出类型、错误 | 调用方依赖私有字段、内部辅助函数 |
| 组件 | `spec.md` 中的服务/读契约、数据所有权 | 跨组件导入 `store`、直接访问对方表、共享可变状态 |
| 模块 | 门面能力与事件 | 跨模块直接改数据、绕过门面 |
| 进程 / 项目 | REST API `/api/v1` | 跨项目改代码、跨项目共享源码/类型/数据库 |

### 2.1 跨项目边界

- `agent-flow-orchaster`、`agent-flow-ui` 与 `agent-flow-client` 是三个独立项目；**互不进入对方仓库改代码**。
- 唯一耦合是 REST 契约：方法、路径、请求/响应字段、错误码、状态码、并发语义。
- 产品 API 的契约权威是本项目 [`components/http-gateway/spec.md`](components/http-gateway/spec.md)；执行面协议的契约权威是 [`contracts/executor-http-v3.md`](contracts/executor-http-v3.md)（client 仓库保留同构副本，冲突时以本仓库为准）。
- 消费方是否接入、如何适配由对应项目自行决定；本项目不读取消费方源码，也不以其数据结构作为契约来源；消费方同样不依赖本项目的内部模块。
- 契约变更先改规格，再改实现，再通知已接入的消费方；不允许先改代码后补契约。

### 2.2 项目内部组件

- 每个组件只有一个主目标；组件之间只通过公开契约交互，领域组件不互相调用写服务，不互相读表。
- 跨聚合读通过 `catalog` 的只读契约组合；跨聚合删除保护通过 `kernel` 的 `ReferenceGuard` 端口：定义侧引用由 `catalog` 实现，未终态 run 引用由 `CMP-run-orchestrator` 的 `RunReferenceReader` 实现，预定义任务引用由 `CMP-predefined-task` 的 `PredefinedTaskReferenceReader` 实现，组合根合成。
- `http-gateway` 只做协议翻译与错误映射，不承载业务规则；业务规则在领域组件。
- 数据只有一个写入口；其他组件只能读，不得写别人的表。读模型只通过公开读契约组合。
- 每个组件规格页只写自己的公共契约、数据所有权、依赖与验证；不写另一个组件的内部实现，不复制另一份契约。组件规格页之间只通过 `component` ID 和契约名引用。
- `kernel` 只定义共享契约词汇与端口，`config` 只负责启动配置合并/校验，`platform` 只提供运行时基础设施；三者不合并成一个“core 组件”，避免一个组件同时承担多类变化轴。

## 3 组件地图

| 组件 | 一句话主目标 | 拥有的数据 | 依赖 |
|---|---|---|---|
| `CMP-kernel` | 定义共享错误、分页、引用检查端口、时钟/ID 端口、文件存储端口与技能系统标识只读端口 | 无 | 无 |
| `CMP-config` | 合并 TOML 与进程环境，校验并产出启动 `Config`（含存储根/TTL） | 无 | Bun TOML、文件系统 |
| `CMP-platform` | 提供数据库连接/事务、迁移、ID/时钟实现、健康检查、测试库与文件存储适配 | `schema_migrations`；存储根适配（无业务语义） | `kernel`、Bun、PostgreSQL |
| `CMP-harness` | 维护 Harness 聚合的生命周期、标签、可选代理配置与不变量；作为执行节点目录（`client_id` 绑定、`client_token` 凭据、`NodeDirectory` 与 `ExecutorAuthenticator` 端口实现，并提供 `clientProxy(clientId)` 供观测面按 Harness 取代理） | `harness`（含 `client_id`/`client_token` 与可选 `proxy_*` 列）、`harness_tag` | `platform`、`kernel` |
| `CMP-tool` | 维护工具聚合、参数与 Harness 归属 | `tool`、`tool_param` | `platform`、`kernel` |
| `CMP-skill` | 维护 Skill brief、包指针、草稿生命周期、`SKILL.md` 与整包读取，并提供单文件 `SKILL.md` 导入 `importMarkdown`（`SKP-16`）；实现 `SkillPackageSource` 与 `SkillSlugReader` 端口 | `skill_category`（只读种子）、`skill`、`skill_tag`、`skill_draft`；`packages/`、`drafts/` | `platform`、`kernel` |
| `CMP-expert` | 维护专家聚合、职责范围、人设与有序 Skill 装配 | `expert`、`expert_persona`、`expert_skill` | `platform`、`kernel`（`SkillSlugReader` 端口） |
| `CMP-workflow` | 维护工作流聚合、唯一当前定义、图校验与专家引用投影 | `workflow`、`workflow_definition`、`workflow_expert_ref` | `platform`、`kernel` |
| `CMP-bundle` | 把工作流图、节点绑定专家与专家装配的 Skill 原包打成整体包，并按包重建资产 | 无 | `workflow`、`expert`、`skill`、`kernel`、`fflate` |
| `CMP-catalog` | 组合跨资产的列表/详情/文档/整包/引用只读投影，并实现 `ReferenceGuard` 的定义侧；Harness 节点状态按调度器 presence 派生 | 无 | 四类资产与工作流的公开读契约、`scheduler` 的 presence 读、`kernel` |
| `CMP-scheduler` | 维护执行面任务列表（`queued`/`dispatched`/`done`）、派发裁决、重派与结果接受（含外部可续跑码/人工暂停后的重开资格、续跑提示词下发与 `pauseTasks`/`cancelTasks` 暂停语义），并在结果被接受时幂等持久化 `task_usage` | `task`、`task_attempt`、`task_usage` | `instance`（读）、`kernel`（`SkillPackageSource` 端口）、`platform` |
| `CMP-instance` | 维护执行实例：工作区路径、client 绑定与可用性状态 | `instance` | `platform`、`kernel` |
| `CMP-client-workspace` | 维护客户端工作区登记（名称 + 路径），并通过 client 文件端口提供目录浏览、文本读取与一级建目录用例 | `workspace` | `platform`、`kernel`、`harness`（读）、`scheduler`（presence 读） |
| `CMP-trigger` | 维护定时触发器、结构化周期、下一次触发时间与持久触发事实；定时循环按到期产生事实 | `trigger_definition`、`trigger_occurrence` | `platform`、`kernel`（`PredefinedTaskReferenceReader` 端口） |
| `CMP-predefined-task` | 维护可复用预定义任务、触发器任务绑定、触发执行记录与运行启动；提供预定义任务引用读取 | `predefined_task`、`trigger_task`、`trigger_execution` | `platform`、`kernel`、`trigger`、`run`、`workflow`（读）、`harness`（读） |
| `CMP-run-orchestrator` | 维护工作区运行队列与单次运行的编排：启动快照、节点推进、判定与回退、人工确认、可续跑中断（超时/外部/人工暂停）与续跑提示词、停止（暂停等待恢复/彻底终止）、初始资料、制品登记与归档指令、运行文件/session 产品读，以及 Dashboard 只读统计聚合（`API-90`，§4.14） | `workflow_run`、`run_node`、`run_input`、`run_artifact`；`archive.root` 下的初始资料、归档与日志；统计聚合对 `task`/`task_attempt`/`task_usage` 与资产快照表只读 | `workflow`（读）、`expert`（读）、`harness`（读）、`instance`、`scheduler`、`kernel`（`ClientRunFiles`/`ClientSessionObservability` 端口）、`platform` |
| `CMP-observability-client` | client 入站 HTTP 面的适配器（观测面 + 工作区文件面）：URL/token/SSRF/超时/流式与 DTO 映射；按请求解析 Harness 可选代理（SOCKS5/HTTP，未配置直连、失败不回退）并映射 `ClientObservabilityProxyError` | 无 | `kernel`（端口）、`platform`（内存地址目录与 `proxy-fetch`）、`harness`（client token 与 `clientProxy` 读）、fetch |
| `CMP-http-gateway` | 把 HTTP 请求翻译为用例调用、映射 DTO/错误，处理 multipart/下载，并托管开发者 API 文档；含执行面 `executor` 路由、Dashboard 统计端点 `API-90` 与 Skill 单文件导入端点 `SKP-16` | 无 | `catalog`、四类资产与工作流写服务、`run`（含统计聚合）、`scheduler`、`client-workspace`、`trigger`、`predefined-task`、`kernel`（`SkillPackageSource` 端口）、`platform`（健康检查）、Bun HTTP/流 API |

组件 ID 与目录：`CMP-*` 对应 `docs/design/components/<short-name>/spec.md`；任务表可用去掉 `CMP-` 的简称。`kernel`、`config`、`platform` 是三个独立组件，物理目录在 `src/core/{kernel,config,platform}`，`core` 只是容器，不是组件。组件文档状态见各自 `spec.md` 的 frontmatter；HTTP 端点的传输落点统一在 `CMP-http-gateway`，端点 → 组件方法的映射见 [`http-gateway/spec.md`](components/http-gateway/spec.md) §5.7。

## 4 依赖规则

```
main / scripts
  ├── config                    （启动 Config）
  └── platform                  （Db、迁移、健康检查、FileStore）

http-gateway
  ├── catalog                   （读）
  ├── harness / tool / skill / expert / workflow（写）
  ├── bundle                    （整体包导出/导入）
  ├── scheduler                 （执行面 poll / 结果接受）
  ├── trigger / predefined-task （预定义任务与触发器端点）
  ├── platform                  （健康检查）
  └── kernel                    （错误类型、SkillPackageSource 端口）

scheduler
  ├── instance                  （读：get / isDispatchable / listDispatchable）
  ├── platform                  （Db、Clock、ID 实现）
  └── kernel                    （SkillPackageSource / NodeDirectory / ExecutorAuthenticator 端口、错误类型）

run
  ├── workflow                  （读：get 当前定义与图）
  ├── expert                    （读：get 取 skillIds 与 enabled）
  ├── harness                   （读：get 取 clientId 与 enabled）
  ├── instance                  （getByBinding / enroll / get）
  ├── scheduler                 （enqueue / resumeTask / pauseTasks / cancelTasks / inspect / notifyClient；resume-policy 共享清单/判定函数）
  ├── platform                  （Db、Clock、ID 实现）
  └── kernel                    （FileStore 端口、错误类型、分页）

instance
  ├── platform                  （Db、Clock、ID 实现）
  └── kernel                    （错误类型）

trigger
  ├── platform                  （Db、Clock、ID 实现）
  └── kernel                    （错误、分页、PredefinedTaskReferenceReader 端口）

predefined-task
  ├── trigger                   （读配置、列待消费事实、标记已消费）
  ├── run                       （start）
  ├── workflow                  （读：创建任务时校验）
  ├── harness                   （读：创建任务时校验）
  ├── platform                  （Db、Clock、ID 实现）
  └── kernel                    （错误、分页、PredefinedTaskReferenceReader 实现）

client-workspace
  ├── harness                   （读：getByClientId）
  ├── scheduler                 （读：presence 能力）
  ├── platform                  （Db、Clock、ID 实现）
  └── kernel                    （ClientWorkspaceFiles 端口、错误类型）

bundle
  ├── workflow                  （exportDsl / validate / importDsl）
  ├── expert                    （get / create）
  ├── skill                     （getSummary / getPackage / listCategories / inspectPackage / importPackage）
  ├── kernel                    （错误类型、ValidationIssue）
  └── fflate                    （zip 读写）

catalog
  ├── harness / tool / skill / expert / workflow（公开读）
  ├── scheduler                 （读：presence，用于 Harness 派生节点状态）
  └── kernel                    （Reference、错误、分页）

harness / tool / expert / workflow
  ├── platform                  （Db、Clock、ID 实现）
  └── kernel                    （ReferenceGuard 端口、错误、分页；expert 另有 SkillSlugReader 端口）

skill
  ├── platform                  （Db、FileStore 实现）
  └── kernel                    （ReferenceGuard、FileStore、SkillSlugReader 端口、错误、分页）

platform
  └── kernel                    （共享契约类型）

kernel
  └── 无外部依赖

config
  └── 无外部依赖（Bun TOML/文件 API）
```

- 依赖方向只能向下；允许的跨组件依赖以本节图示与规则为准：`http-gateway` → `catalog`/领域写服务/`bundle`/`run`/`scheduler`/`client-workspace`/`trigger`/`predefined-task`/`platform`（健康检查）/`kernel`；`bundle` → `workflow`/`expert`/`skill`/`kernel`；`run` → `workflow`/`expert`/`harness`（读）/`instance`/`scheduler`/`platform`/`kernel`；`scheduler` → `instance`（读契约）/`platform`/`kernel`；`run` 可经 `scheduler` 公开入口使用 `resume-policy` 共享清单/判定函数；`instance` → `platform`/`kernel`；`client-workspace` → `harness`（读）/`scheduler`（presence 读）/`platform`/`kernel`；`predefined-task` → `trigger`/`run`/`workflow`（读）/`harness`（读）/`platform`/`kernel`；`trigger` → `platform`/`kernel`；`catalog` → 领域读契约/`scheduler`（presence 读）/`kernel`；领域 → `platform`/`kernel`；`platform` → `kernel`；`main`/脚本 → `config`/`platform`；`config`/`kernel` → 无外部依赖。
- 禁止：领域组件互相导入写服务或 store；`http-gateway` 直接导入 store 或 `FileStore`；`catalog` 直接写表；循环依赖；同层横向写调用；`scheduler`/`instance` 互相写对方表；`instance` 导入 `scheduler`；`scheduler` 依赖 `workflow`/`run`；`run` 写 `task`/`task_attempt`/`task_usage` 表（§4.13/§4.14 只读统计/耗时派生查询 `task`/`task_attempt`/`task_usage` 与资产快照表除外，不修改写入语义）；`trigger` 依赖 `workflow`/`run`/`predefined-task`；`predefined-task` 直接读写 `trigger_definition`/`trigger_occurrence` 或其他组件的表。
- `scheduler` 只在读侧依赖 `instance`：取 `workspacePath`、判定可派发、实例失败时 `block`；`instance` 不知道任务与派发。
- `run-orchestrator` 是编排层：只通过 `workflow`/`expert`/`harness` 的读契约取快照与装配，通过 `scheduler` 的公开方法入队/重开/取消/对账；它拥有工作区 run 队列与执行位，但不拥有 `task`/`task_attempt`/`task_usage` 表（仅 §4.13 耗时派生与 §4.14 统计聚合只读查询），也不被 `scheduler` 感知（`scheduler → run-orchestrator` 是禁止边）。
- `ReferenceGuard` 端口定义在 `kernel`：`catalog` 实现定义侧引用，`CMP-run-orchestrator` 的 `RunReferenceReader` 实现未终态 run 引用，`CMP-predefined-task` 的 `PredefinedTaskReferenceReader` 实现预定义任务引用；组合根合成后注入领域删除服务。领域服务只依赖端口，不依赖 `catalog`/`run`/`predefined-task` 类型；触发器不是资产 `ReferenceOwner`，其删除由 `CMP-trigger` 直接使用同一引用读取器。
- `CMP-trigger` 与 `CMP-predefined-task` 通过触发事实契约交接：触发器只产出持久事实，预定义任务组件消费事实、渲染 intent 并调用 `run.start`；触发器类型/配置是扩展点，预定义任务与绑定不含 timer 专用字段；两个组件不共享表读写，运行状态与结果仍归 `CMP-run-orchestrator`。
- `NodeDirectory` 与 `ExecutorAuthenticator` 端口定义在 `kernel`，`harness` 实现；`scheduler` 派发前与执行端鉴权只依赖端口。`catalog` 通过 `scheduler` 的 presence 读派生 Harness 在线状态，`harness` 不感知 `scheduler`。
- Harness 的 `client_id` 是执行节点绑定（可空、唯一），是节点目录的唯一写入口（`bindClient`/`unbindClient`）；`health`/`last_heartbeat_at` 列保留但不再作为权威。
- `FileStore` 端口定义在 `kernel`，`platform` 实现；`skill` 与 `run` 只依赖端口，不直接使用 Bun 文件 API；组合根把存储根与适配器注入两者。
- `ClientWorkspaceFiles` 端口定义在 `kernel`，`CMP-observability-client` 实现，组合根注入 `CMP-client-workspace`；工作区组件不直接使用 Bun 文件 API，也不直接调用 `fetch`，目录/文本/建目录全部经 client HTTP 面。`client-workspace` 只额外读 `harness`（client 注册）与 `scheduler`（presence 能力），不依赖 `run`/`instance`。
- `SkillSlugReader` 端口定义在 `kernel`，`skill` 实现；`expert` 装配入口只依赖端口校验同一专家内 `slug` 唯一，不读 `skill` 表。
- `catalog` 不拥有表，不执行写操作；只通过领域公开读契约读数据。
- `http-gateway` 不执行 SQL，不实现业务规则；只校验传输层形状、调用契约、映射错误；multipart 只解析传输，不解释包结构；文档子模块只读本地静态资源，不新增依赖边。
- `main.ts` 只做组合根：调用 `config` 取 `Config`、创建 `platform`/领域/`catalog`/`http-gateway`，注入 `ReferenceGuard` 与 `FileStore`；不承载业务规则，不计为组件。

## 5 数据所有权

| 组件 | 表 | 写入口 |
|---|---|---|
| `CMP-kernel` | 无 | 无，只定义类型与端口 |
| `CMP-config` | 无 | 无，只持有启动配置 |
| `CMP-platform` | `schema_migrations`；文件存储适配（无业务语义） | 迁移执行器；存储适配器 |
| `CMP-harness` | `harness`（含节点绑定 `client_id` 与可选 `proxy_*` 代理列）、`harness_tag` | Harness 服务（含 `bindClient`/`unbindClient` 与代理字段读写） |
| `CMP-tool` | `tool`、`tool_param` | 工具服务 |
| `CMP-skill` | `skill_category`（只读种子）、`skill`、`skill_tag`、`skill_draft`；`packages/`、`drafts/` | Skill 服务 |
| `CMP-expert` | `expert`、`expert_persona`、`expert_skill` | 专家服务 |
| `CMP-workflow` | `workflow`、`workflow_definition`、`workflow_expert_ref` | 工作流服务 |
| `CMP-bundle` | 无 | 无，只做包格式与导入编排 |
| `CMP-catalog` | 无 | 无，只读组合 |
| `CMP-scheduler` | `task`、`task_attempt`、`task_usage` | 调度器服务（含结果接受时 `task_usage` 幂等写入） |
| `CMP-instance` | `instance` | 实例服务 |
| `CMP-client-workspace` | `workspace` | 客户端工作区服务（登记、解除；目录内容不落库） |
| `CMP-trigger` | `trigger_definition`、`trigger_occurrence` | 触发器服务与定时循环 |
| `CMP-predefined-task` | `predefined_task`、`trigger_task`、`trigger_execution` | 预定义任务、触发器任务绑定、触发消费/启动循环 |
| `CMP-run-orchestrator` | `workflow_run`、`run_node`、`run_input`、`run_artifact`；`archive.root` 下的初始资料、日志与归档字节（经 `FileStore`） | 运行编排服务 |
| `CMP-http-gateway` | 无 | 无，只做协议翻译与 OpenAPI / Swagger UI 托管 |
| `CMP-observability-client` | 无 | 无，client 入站 HTTP 面（观测 + 工作区文件）适配器 |

- 引用计数与 `refCount` 不落可写列；专家的 `refCount` 由 `catalog` 组合 `workflow_expert_ref` 得出；工具没有专家装配关系，`usedByCount` 恒为 0。
- `packages/`、`drafts/` 的字节由 `CMP-skill` 拥有业务语义，`CMP-platform` 只提供 `FileStore` 适配；其他组件不得直接读写。
- 列级约束、外键与索引见 `db/migrations/`；删除规则与不变量见各组件规格的「拥有的数据」章节。
- 跨聚合引用检查：`ReferenceGuard.check(owner, id)` 返回引用方列表；领域删除服务在删除前调用，非空则抛 `ReferencedError`。终态 run 不进入引用列表：run 在 `finishRun` 已把活跃外键置空，历史展示读 run 的 `*_ref_id`/`*_name`/`graph_snapshot`。预定义任务引用由 `PredefinedTaskReferenceReader` 并入，停用绑定也算引用；触发器删除直接使用该读取器，预定义任务删除另查绑定它的触发器（引用类型 `trigger`）。

## 6 外部 REST 契约

- 基础路径：`/api/v1`；健康检查：`/healthz`（不在 `/api/v1` 下）。
- 97 个产品业务端点（`x-api-count=97`）：分类与明细见 [`components/http-gateway/spec.md`](components/http-gateway/spec.md) §4（含 Dashboard 只读统计 `API-90` 与 Skill 单文件导入 `SKP-16`）；OpenAPI 当前 98 个 operation、72 个 path（含 `/healthz`）、174 个 schema、版本 `0.6.14`。
- 执行面 7 个端点（`EXE-01`–`EXE-07`）不计入产品业务端点，契约见 [`contracts/executor-http-v3.md`](contracts/executor-http-v3.md)。
- 开发者文档：Swagger UI `/docs`、静态资源 `/docs/*`、OpenAPI `/openapi.yaml`；由 `CMP-http-gateway` 直接提供，不在 `docs/` 维护副本，不计入业务端点。
- 通用约定：JSON 请求/响应；UUIDv7；ISO-8601 UTC 时间；列表响应 `{items,total,limit,offset}`；按资源 `revision` 的 `If-Match` 并发控制（缺失 428、旧版本 409）。没有登录鉴权与 CORS，只应监听本机或受控网络。

## 7 内部契约

- 领域组件对外暴露服务契约与只读契约；类型用领域词汇，不暴露 SQL、`Bun.sql` 或 HTTP 类型。
- 方法定义在各组件 `spec.md`；`http-gateway` 的 DTO 只是传输形状，不是领域方法或领域类型的定义来源。
- `catalog` 对外暴露读模型契约，不暴露领域内部类型；`http-gateway` 对外暴露 REST DTO，不把领域实体直接序列化。
- 错误按层映射：领域错误 → HTTP 错误码；`http-gateway` 不解析数据库错误文本。
- 契约中只出现稳定概念；数据库列名、索引名、迁移文件名不进 REST DTO。

## 8 契约变更流程

1. 先改对应 `spec.md`（组件契约或 REST API）。
2. 评估是否破坏兼容：删除/重命名字段、改变语义、新增必填字段都算破坏性变更，需要版本策略或明确的迁移窗口。
3. 同步实现与测试；跨项目契约变更需通知 `agent-flow-ui` 与 `agent-flow-client` 按新契约适配，本项目不改对方代码。
4. 结构性决策写入 `docs/history/decisions/`，局部变更写入工序 `brief`/`result`。

## 9 验证

- **架构约束测试**：组件依赖白名单、跨组件 store 导入检查、`Bun.sql` 只在 `platform/db`、Bun 文件 API 只在允许的位置、端口依赖方向、无循环依赖、`catalog` 无写操作、`kernel` 不导入运行时组件；并含“合成违规导入必须被抓到”的自测。
- **字段白名单测试**：`http-gateway` 的请求字段白名单与 `openapi.yaml` 的请求体 schema 逐项对齐。
- **组件测试**：每个组件能只加载自身源码 + 规格 + 测试运行验证。
- **契约测试**：HTTP 端点按 `http-gateway/spec.md` 的正例与反例验证；覆盖错误码、字段、分页、`If-Match`、引用列表、multipart、下载头与文档端点。
- **项目边界检查**：仓库内不出现 `agent-flow-ui` 的源码导入与跨项目相对路径依赖。
- **预算**：单组件源码 + 规格 + 测试 ≤120k token；单任务装载 ≤250k。vendor 的 Swagger UI 静态资源单独计量。
- **入口**：`bun run check`（typecheck + 全量测试 + 文档检查）；`bun run docs:check` 校验场景索引与引用；`bun run quality:report` 输出代码健康报告。
