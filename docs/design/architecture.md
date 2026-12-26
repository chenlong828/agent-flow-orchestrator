---
layer: design
module: global
status: current
updated: 2026-12-26
---

# B1+B3 架构与契约边界

> 范围：B1 资产注册中心（Harness、工具、Skill、专家）、B3 工作流定义与 B4 运行编排。
> 本文冻结组件边界、依赖方向、数据所有权与契约规则；列级数据库设计已落入 [`db/migrations/`](../../db/migrations/)。REST API 明细见 [`components/http-gateway/spec.md`](components/http-gateway/spec.md)，实施结果见 [`result.md`](../history/works/2026-10-24-db-backend-infra/result.md)（归档件，仅作追溯）。

## 1 结论

1. 一个 Bun 进程、一个 PostgreSQL 数据库、18 个组件：共享契约、启动配置、运行时平台、四类资产、工作流定义、整体包编排、只读目录、HTTP 网关、客户端工作区、定时触发器、预定义任务，以及执行面的运行编排、调度器、实例登记与 client 观测适配器（运行编排、调度器、实例、整体包编排、客户端工作区、触发器与预定义任务均 `active`，见 §3）。
2. 外部契约只有 **REST API `/api/v1`**；本仓库不提供 CLI、库或产品 UI。UI 是独立项目，若接入只按契约调用；双方互不进入对方项目改代码。Swagger UI 仅作为开发者文档，不是产品界面。
3. 内部契约按同一原则逐层收窄：函数/类 → 组件 → 模块 → 进程/项目；每层只通过公开契约交互，不越过边界读写对方内部。
4. 每个组件只有一个主目标；数据只有一个写入口；读模型通过公开读契约组合。
5. 37 个 B1 业务端点 + 10 个 B3 工作流端点 + 19 个运行编排端点 + 2 个工作流整体包端点 + 6 个客户端工作区端点 + 2 个文件图片原始读取端点 + 17 个预定义任务与触发器绑定端点 = 93 个已实现产品业务端点。执行面另有 7 个已实现端点（`/api/v1/executor/*`），不计入产品端点；另有 `/healthz` 与开发者文档端点 `/docs`、`/docs/*`、`/openapi.yaml`，不计入业务端点。

## 2 契约边界原则

| 层级 | 契约面 | 禁止 |
|---|---|---|
| 函数 / 类 | 公开方法签名、输入输出类型、错误 | 调用方依赖私有字段、内部辅助函数 |
| 组件 | `spec.md` 中的服务/读契约、数据所有权 | 跨组件导入 `store`、直接访问对方表、共享可变状态 |
| 模块 | 门面能力与事件 | 跨模块直接改数据、绕过门面 |
| 进程 / 项目 | REST API `/api/v1` | 跨项目改代码、跨项目共享源码/类型/数据库 |

### 2.1 两个独立项目

- `agent-flow-ui` 与 `agent-flow-orchaster` 是两个独立项目；**互不进入对方仓库改代码**。
- 唯一耦合是 REST API 契约：方法、路径、请求/响应字段、错误码、状态码、并发语义。
- 契约的权威版本在本项目 `components/http-gateway/spec.md`；外部 UI 是否接入、如何适配由该项目自行决定。
- 本项目不读取 UI 源码、不依赖 UI 的 `MOCK` 结构；UI 也不依赖本项目的内部模块。
- 契约变更先改规格，再改实现，再通知已接入的消费方；不允许先改代码后补契约。

### 2.2 项目内部组件

- 组件之间只通过公开契约交互；领域组件不互相调用写服务，不互相读表。
- 跨聚合读通过 `catalog` 的只读契约组合；跨聚合删除保护通过 `kernel` 的 `ReferenceGuard` 端口：定义侧引用由 `catalog` 实现，未终态 run 引用由 `CMP-run-orchestrator` 的 `RunReferenceReader` 实现，组合根合成。
- `http-gateway` 只做协议翻译与错误映射，不承载业务规则；业务规则在领域组件。
- 数据只有一个写入口；其他组件只能读，不得写别人的表。
- 每个组件规格页只写自己的公共契约、数据所有权、依赖与验证；不写另一个组件的内部实现，不复制另一份契约。组件规格页之间只通过 `component` ID 和契约名引用。
- `kernel` 只定义共享契约词汇与端口，`config` 只负责启动配置合并/校验，`platform` 只提供运行时基础设施；三者不合并成一个“core 组件”，避免一个组件同时承担多类变化轴。

## 3 组件地图

| 组件 | 一句话主目标 | 拥有的数据 | 依赖 |
|---|---|---|---|
| `CMP-kernel` | 定义共享错误、分页、引用检查端口、时钟/ID 端口、文件存储端口与技能系统标识只读端口 | 无 | 无 |
| `CMP-config` | 合并 TOML 与进程环境，校验并产出启动 `Config`（含存储根/TTL） | 无 | Bun TOML、文件系统 |
| `CMP-platform` | 提供数据库连接/事务、迁移、ID/时钟实现、健康检查、测试库与文件存储适配 | `schema_migrations`；存储根适配（无业务语义） | `kernel`、Bun、PostgreSQL |
| `CMP-harness` | 维护 Harness 聚合的生命周期、标签与不变量；作为执行节点目录（`client_id` 绑定、`client_token` 凭据、`NodeDirectory` 与 `ExecutorAuthenticator` 端口实现） | `harness`、`harness_tag` | `platform`、`kernel` |
| `CMP-tool` | 维护工具聚合、参数与 Harness 归属 | `tool`、`tool_param` | `platform`、`kernel` |
| `CMP-skill` | 维护 Skill brief、包指针、草稿生命周期、`SKILL.md` 与整包读取；实现 `SkillPackageSource` 与 `SkillSlugReader` 端口 | `skill_category`（只读种子）、`skill`、`skill_tag`、`skill_draft`；`packages/`、`drafts/` | `platform`、`kernel` |
| `CMP-expert` | 维护专家聚合、职责范围、人设与有序 Skill 装配 | `expert`、`expert_persona`、`expert_skill` | `platform`、`kernel`（`SkillSlugReader` 端口） |
| `CMP-workflow` | 维护工作流聚合、唯一当前定义、图校验与专家引用投影 | `workflow`、`workflow_definition`、`workflow_expert_ref` | `platform`、`kernel` |
| `CMP-bundle` | 把工作流图、节点绑定专家与专家装配的 Skill 原包打成整体包，并按包重建资产 | 无 | `workflow`（读/写）、`expert`（读/写）、`skill`（读/写）、`kernel`、`fflate` |
| `CMP-catalog` | 组合跨资产的列表/详情/文档/整包/引用只读投影，并实现 `ReferenceGuard` 的定义侧；Harness 节点状态按调度器 presence 派生 | 无 | 四类资产与工作流的公开读契约、`scheduler` 的 presence 读、`kernel` |
| `CMP-scheduler` | 维护执行面任务列表（`queued`/`dispatched`/`done`）、派发裁决、重派与结果接受 | `task`、`task_attempt` | `instance`（读）、`kernel`（`SkillPackageSource` 端口）、`platform` |
| `CMP-instance` | 维护执行实例：工作区路径、client 绑定与可用性状态 | `instance` | `platform`、`kernel` |
| `CMP-client-workspace` | 维护客户端工作区登记（名称 + 路径），并通过 client 文件端口提供目录浏览、文本读取与一级建目录用例 | `workspace` | `platform`、`kernel`、`harness`（读）、`scheduler`（presence 读） |
| `CMP-trigger` | 维护定时触发器、结构化周期、下一次触发时间与持久触发事实；定时循环按到期产生事实 | `trigger_definition`、`trigger_occurrence` | `platform`、`kernel`（`PredefinedTaskReferenceReader` 端口） |
| `CMP-predefined-task` | 维护可复用预定义任务、触发器任务绑定、触发执行记录与运行启动；提供预定义任务引用读取 | `predefined_task`、`trigger_task`、`trigger_execution` | `platform`、`kernel`、`trigger`、`run`、`workflow`（读）、`harness`（读） |
| `CMP-run-orchestrator` | 维护工作区运行队列与单次运行的编排：启动快照、节点推进、判定与回退、人工确认、取消、初始资料、制品登记与归档指令，以及运行文件/session 产品读 | `workflow_run`、`run_node`、`run_input`、`run_artifact`；`archive.root` 下的初始资料、归档与日志 | `workflow`（读）、`expert`（读）、`harness`（读）、`instance`、`scheduler`、`kernel`（`ClientRunFiles`/`ClientSessionObservability` 端口）、`platform` |
| `CMP-observability-client` | client 入站 HTTP 面的适配器（观测面 + 工作区文件面）：URL/token/SSRF/超时/流式与 DTO 映射 | 无 | `kernel`（端口）、`platform`（内存地址目录）、`harness`（client token 读）、fetch |
| `CMP-http-gateway` | 把 HTTP 请求翻译为用例调用、映射 DTO/错误，处理 multipart/下载，并托管开发者 API 文档；含执行面 `executor` 路由 | 无 | `catalog`、四类资产与工作流写服务、`run`、`scheduler`、`client-workspace`、`trigger`、`predefined-task`、`kernel`（`SkillPackageSource` 端口）、`platform`（健康检查）、Bun HTTP/流 API |

- `CMP-scheduler`、`CMP-instance`、`CMP-run-orchestrator`、`CMP-bundle`、`CMP-client-workspace`、`CMP-trigger` 与 `CMP-predefined-task` 是 `active` 组件（前两者 2026-11-11、运行编排 2026-11-12、整体包 2026-12-08、客户端工作区 2026-12-19、触发器与预定义任务 2026-12-24 实现、2026-12-26 修订）；其余 11 个组件状态 `current`。
- 执行面端点 `EXE-01`–`EXE-07` 由 `CMP-http-gateway` 承载，运行编排端点 `API-42`–`API-58` 由 `CMP-run-orchestrator` 承载，客户端工作区端点 `API-63`–`API-68` 由 `CMP-client-workspace` 承载，预定义任务与触发器任务绑定端点 `API-71`–`API-87` 由 `CMP-trigger` / `CMP-predefined-task` 承载；契约权威分别是 [`contracts/executor-http-v3.md`](contracts/executor-http-v3.md) 与 [`components/http-gateway/spec.md`](components/http-gateway/spec.md) §4.1.1、§4.1.2、§4.1.3。组件落点见 [`components/scheduler/spec.md`](components/scheduler/spec.md)、[`components/instance/spec.md`](components/instance/spec.md)、[`components/run-orchestrator/spec.md`](components/run-orchestrator/spec.md)、[`components/client-workspace/spec.md`](components/client-workspace/spec.md)、[`components/trigger/spec.md`](components/trigger/spec.md) 与 [`components/predefined-task/spec.md`](components/predefined-task/spec.md)。
- 节点目录（Harness 绑定 `clientId`、`NodeDirectory` 端口、Harness 派生在线状态）见 [`components/harness/spec.md`](components/harness/spec.md) §3.3、[`components/catalog/spec.md`](components/catalog/spec.md) §4。

组件 ID 与目录：`CMP-*` 对应 `docs/design/components/<short-name>/spec.md`；任务表可用去掉 `CMP-` 的简称。`kernel`、`config`、`platform` 是三个独立组件；物理目录可用 `src/core/{kernel,config,platform}` 收口，但 `core` 只是容器，不是组件。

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
  ├── scheduler                 （enqueue / resumeTask / cancelTasks / inspect / notifyClient）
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

- 依赖方向只能向下：`http-gateway` → `catalog`/领域写服务/`bundle`/`run`/`scheduler`/`client-workspace`/`trigger`/`predefined-task`/`platform`（健康检查）/`kernel`；`bundle` → `workflow`/`expert`/`skill`（读/写）/`kernel`；`run` → `workflow`/`expert`/`harness`（读）/`instance`/`scheduler`/`platform`/`kernel`；`scheduler` → `instance`（读契约）/`platform`/`kernel`；`instance` → `platform`/`kernel`；`client-workspace` → `harness`（读）/`scheduler`（presence 读）/`platform`/`kernel`；`predefined-task` → `trigger`/`run`/`workflow`（读）/`harness`（读）/`platform`/`kernel`；`trigger` → `platform`/`kernel`；`catalog` → 领域读契约/`scheduler`（presence 读）/`kernel`；领域 → `platform`/`kernel`；`platform` → `kernel`；`main`/脚本 → `config`/`platform`；`config`/`kernel` → 无外部依赖。
- 禁止：领域组件互相导入写服务或 store；`http-gateway` 直接导入 store 或 `FileStore`；`catalog` 直接写表；循环依赖；同层横向写调用；`scheduler`/`instance` 互相写对方表；`instance` 导入 `scheduler`；`scheduler` 依赖 `workflow`/`run`；`run` 直接读写 `task` 表；`trigger` 依赖 `workflow`/`run`/`predefined-task`；`predefined-task` 直接读写 `trigger_definition`/`trigger_occurrence` 或其他组件的表。
- `scheduler` 只在读侧依赖 `instance`：取 `workspacePath`、判定可派发、实例失败时 `block`；`instance` 不知道任务与派发。
- `run-orchestrator` 是编排层：只通过 `workflow`/`expert`/`harness` 的读契约取快照与装配，通过 `scheduler` 的公开方法入队/重开/取消/对账；它拥有工作区 run 队列与执行位，但不拥有 `task` 表，也不被 `scheduler` 感知（`scheduler → run-orchestrator` 是禁止边）。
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
| `CMP-harness` | `harness`（含节点绑定 `client_id`）、`harness_tag` | Harness 服务（含 `bindClient`/`unbindClient`） |
| `CMP-tool` | `tool`、`tool_param` | 工具服务 |
| `CMP-skill` | `skill_category`（种子只读）、`skill`、`skill_tag`、`skill_draft`；`packages/`、`drafts/` | Skill 服务 |
| `CMP-expert` | `expert`、`expert_persona`、`expert_skill` | 专家服务 |
| `CMP-workflow` | `workflow`、`workflow_definition`、`workflow_expert_ref` | 工作流服务 |
| `CMP-bundle` | 无 | 无，只做包格式与导入编排 |
| `CMP-catalog` | 无 | 无，只读组合 |
| `CMP-scheduler` | `task`、`task_attempt` | 调度器服务 |
| `CMP-instance` | `instance` | 实例服务 |
| `CMP-client-workspace` | `workspace` | 客户端工作区服务（登记、解除；目录内容不落库） |
| `CMP-trigger` | `trigger_definition`、`trigger_occurrence` | 触发器服务与定时循环 |
| `CMP-predefined-task` | `predefined_task`、`trigger_task`、`trigger_execution` | 预定义任务、触发器任务绑定、触发消费/启动循环 |
| `CMP-run-orchestrator` | `workflow_run`、`run_node`、`run_input`、`run_artifact`；`archive.root` 下的初始资料、日志与归档字节（经 `FileStore`） | 运行编排服务 |
| `CMP-http-gateway` | 无 | 无，只做协议翻译与 OpenAPI / Swagger UI 托管 |
| `CMP-observability-client` | 无 | 无，client 入站 HTTP 面（观测 + 工作区文件）适配器 |

- 引用计数、`refCount` 不落可写列；工作流的 `refCount` 由 `catalog` 组合 `workflow_expert_ref` 得出；工具的 `usedByCount` 在专家工具装配下线后恒为 0。
- `packages/`、`drafts/` 的字节由 `CMP-skill` 拥有业务语义，`CMP-platform` 只提供 `FileStore` 适配；其他组件不得直接读写。
- 删除规则与不变量见各组件规格的「拥有的数据」章节；列级外键与索引在实现任务补。
- 跨聚合引用检查：`ReferenceGuard.check(owner, id)` 返回引用方列表；领域删除服务在删除前调用，非空则抛 `ReferencedError`。终态 run 不进入引用列表：run 在 `finishRun` 已把活跃外键置空，历史展示读 run 的 `*_ref_id`/`*_name`/`graph_snapshot`。预定义任务引用由 `PredefinedTaskReferenceReader` 并入，停用绑定也算引用；触发器删除直接使用该读取器，预定义任务删除另查绑定它的触发器（引用类型 `trigger`）。

## 6 外部 REST 契约

- 基础路径：`/api/v1`；健康检查：`/healthz`（不在 `/api/v1` 下）。
- 93 个已实现的产品业务端点：B1 37 个（Harness 8、工具 6、Skill 15、专家 8）+ B3 工作流 10 个 + 运行编排 19 个（`API-42`–`API-58`、`API-61`、`API-62`）+ 工作流整体包 2 个（`API-59`–`API-60`）+ 客户端工作区 6 个（`API-63`–`API-68`）+ 运行/工作区图片原始读取 2 个（`API-69`–`API-70`）+ 预定义任务与触发器任务绑定 17 个（`API-71`–`API-87`）。执行面另有 7 个已实现端点（`EXE-01`–`EXE-07`），不计入产品端点；语义权威为 [`contracts/executor-http-v3.md`](contracts/executor-http-v3.md)。
- 开发者文档：Swagger UI `/docs`、静态资源 `/docs/*`、OpenAPI `/openapi.yaml`；OpenAPI 资产由 `CMP-http-gateway` 直接提供，不在 `docs/` 维护设计副本；不计入业务端点，不写入 OpenAPI `paths`。
- 契约明细：方法、路径、查询参数、请求/响应 DTO、错误码、并发头、删除引用列表，全部在 [`components/http-gateway/spec.md`](components/http-gateway/spec.md)。
- 外部 UI 页面映射（参考）：Harness 页、工具页、Skill 页、专家页、工作流页；客户端工作区由 UI 独立项目接入 `API-63`–`API-68`；预定义任务/触发器页接入 `API-71`–`API-87`；本仓库无 Key/看板端点。
- 契约验证：本项目用 HTTP 契约测试与用例旅程验证契约；外部 UI 若接入，由该项目按端点表与 DTO 表自行适配。
- Skill 包形态是 `/api/v1` 的破坏性变更：移除 `POST /skills`、`PUT /skills/{id}`，新增草稿/下载；不提供 `/api/v2`，按本项目与 UI 独立项目约定直接切到新契约。

## 7 内部契约

- 领域组件对外暴露服务契约与只读契约；类型用领域词汇，不暴露 SQL、`Bun.sql`、HTTP 类型。
- 方法定义在各组件 `spec.md`；`http-gateway` 的 DTO 只是传输形状，不是领域方法或领域类型的定义来源。
- `catalog` 对外暴露读模型契约；不暴露领域内部类型。
- `http-gateway` 对外暴露 REST DTO；不把领域实体直接序列化，避免内部字段泄漏。
- 错误按层映射：领域错误（`ValidationError`、`NotFoundError`、`NameConflictError`、`RevisionConflictError`、`ReferencedError`、`BindingConflictError`、`WorkspaceConflictError`、`FileConflictError`、`DraftExpiredError`、`PayloadTooLargeError`、`UnsupportedMediaTypeError`、`UnsupportedFileError`、`PreviewImageTooLargeError`、`SkillMdTooLargeError`、`PreconditionRequiredError`、`PackageUnavailableError`、`RunNotFoundError`、`SessionLogMissingError`、`InvalidStateError`、`InvalidArchiveError`、`UnsupportedNodeTypeError`、`DatabaseUnavailableError`）→ HTTP 错误码；`http-gateway` 不解析数据库错误文本。
- 契约中只出现稳定概念；数据库列名、索引名、迁移文件名不进 REST DTO。

## 8 契约变更流程

1. 先改对应 `spec.md`（组件契约或 REST API）。
2. 评估是否破坏兼容：删除/重命名字段、改变语义、新增必填字段 = 破坏性变更，一般需 `/api/v2` 或明确迁移窗口。**本次 Skill 包形态是例外**：无生产使用、当前数据均为演示数据，按 2026-10-28 决策直接切 `/api/v1`，不建 `/api/v2`，重建开发库。
3. 实现与测试按新规格更新；执行面 v3 是开发期版本替换，不保留双版本并行期，旧版本归档到 `history/`。
4. 外部 UI 若接入，由该项目按新规格适配；本项目不提供产品 UI，也不改 UI 代码。
5. 变更记录写入 `docs/history/decisions/`（结构性变更）或工序 `brief/result`（局部变更）。

## 9 验证

- **架构测试**：领域组件只依赖 `kernel`/`platform`，互调检查先把相对导入解析成绝对路径再判归属，并含“合成违规导入必须被抓到”的自测；`scheduler` 对 `instance` 的读依赖、`client-workspace` 对 `harness`/`scheduler`（presence 读）的依赖、`http-gateway` 对 `scheduler`/`run`/`bundle`/`client-workspace`/`trigger`/`predefined-task` 的依赖、`predefined-task` 对 `trigger`/`run`/`workflow`/`harness` 的依赖、`run` 对 `workflow`/`expert`/`harness`（读）/`instance`/`scheduler` 的依赖、`bundle` 对 `workflow`/`expert`/`skill` 的依赖在实现工序加入白名单；`trigger` 只依赖 `kernel`/`platform`；无跨组件 store 导入；`Bun.sql` 只在 `platform/db`；Bun 文件 API 只出现在 `config`（读 TOML）、`http-gateway`（读文档静态资源）与 `platform`（存储适配器）；`FileStore` 只由 `skill` 与 `run` 依赖、由 `platform` 实现；无循环依赖；`http-gateway` 不碰 store、不碰 `FileStore`；`catalog` 无写操作；`kernel` 不导入运行时组件；`config` 只被入口/脚本/测试引用。
- **字段白名单测试**：`http-gateway` 的请求字段白名单与 `openapi.yaml` 的请求体 schema 逐项对齐，避免网关 DTO 与契约漂移。
- **组件测试**：每个组件能只加载自身源码 + 规格 + 测试运行验证命令。
- **契约测试**：HTTP 端点按 `http-gateway/spec.md` 的 3 正 1 反验证；错误码、字段、分页、`If-Match`、引用列表、multipart、下载头；文档端点验证 HTML、静态资源与 OpenAPI 结构。
- **项目边界检查**：仓库内不出现 `agent-flow-ui` 的源码导入；不出现跨项目相对路径依赖；外部 UI 只通过 HTTP 契约交互。
- **预算**：单组件源码 + 规格 + 测试 ≤120k token；单任务装载 ≤250k。vendor 的 Swagger UI 静态资源单独计量，不计入组件源码预算。

## 10 实施状态

- 当前 18 个已实现组件、27 张表、6 个迁移（含基线）；REST 93 个已实现产品业务端点 + `/healthz`；执行面 7 个已实现端点。
- B1 资产注册中心与 B3 工作流定义已实现并通过验证；节点目录（`API-41` + `client_id`/`client_token` + `NodeDirectory`/`ExecutorAuthenticator` + 派生 `health`/`lastHeartbeatAt`）、执行面调度层（`P-01`–`P-03` + `S-01`–`S-08`）、B4 运行编排（`API-42`–`API-53`、`P-04`/`P-05`、DSL 7 类节点）、client 观测面代理（文件 + session）与客户端工作区（`workspace` 表 + `API-63`–`API-68` + `workspace-files` 能力）已实现；B2 的 Key 管理、看板与 ACP 执行模型未实现。
- Skill 包形态 v2 已落地：草稿/保存/下载与 `GET /skills/{id}/document`；不再提供 `POST /skills`、`PUT /skills/{id}`。
- `ReferenceGuard` 按端口方案实现：端口在 `kernel`，定义侧由 `catalog` 实现、未终态 run 由 `CMP-run-orchestrator` 实现，组合根合成后注入领域删除服务。
- 组件状态：11 个 `current` + `CMP-scheduler`/`CMP-instance`/`CMP-run-orchestrator`/`CMP-bundle`/`CMP-client-workspace`/`CMP-trigger`/`CMP-predefined-task` 七个 `active`；历史实现见 [`result.md`](../history/works/2026-10-24-db-backend-infra/result.md)（归档件，仅作追溯）。
- 2026-12-24：新增 `CMP-trigger` 与 `CMP-schedule-task`；2026-12-26 按用户模型纠正将其修订为 `CMP-predefined-task`，预定义任务可跨触发器复用，触发器内维护任务绑定；落地 `API-71`–`API-87`（`REQ-0013`，迁移 `0006`）；见 [`scheduled-tasks/result.md`](../works/2026-12-23-scheduled-tasks/result.md)。
- 2026-12-19：新增 `CMP-client-workspace` 与 `workspace` 表（迁移 `0003`），落地 `API-63`–`API-68`、`workspace-files` 能力消费与 client 工作区文件端口；客户端接口与 UI 入口分别由 client、UI 仓库按交接件实现。
- 2026-12-21：`CMP-run` 更名为 `CMP-run-orchestrator`；同工作区多 run 排队、人工等待释放执行位、答复优先与跨工作区并发（迁移 `0004`、`REQ-0011`）。
- 2026-12-08：新增 `CMP-bundle`，实现工作流整体包导出/导入；Skill zip 编解码改为 `fflate` 并新增包导入契约；见 [`workflow-bundle/result.md`](../works/2026-12-08-workflow-bundle/result.md)。
- 2026-10-29：`CMP-workflow` P1 冻结，10 个端点与三张表已实现；B4 运行不在本批。
- 2026-11-11：节点类型收敛为 7 类（删 `fanin`），运行编排与执行面 v3 设计冻结；见 [`decisions/2026-11-11-workflow-run-orchestration.md`](../history/decisions/2026-11-11-workflow-run-orchestration.md)。
- 2026-11-12：运行编排服务与 6 个产品端点、执行面 `P-04`/`P-05` 落地；`workflow_run` 表由 `0005` 收敛到 20 列（`final_message`/`error` 合入 `result`，去掉冗余的 `started_at`/`updated_by`）。
- 2026-11-18：`0013` 让终态 run 脱钩：新增 `workflow_ref_id`/`harness_ref_id`/`*_name` 与 `run_node.expert_name`，`finishRun` 在同一事务清空活跃外键；删除工作流/Harness/专家不再被历史 run 阻止。
- 2026-10-29：`http-gateway` 协议件与按资源路由分离，`app.ts` 只保留入口、健康检查与分派；REST 契约不变。
- `CMP-config` 已从 `CMP-platform` 拆出；启动配置历史见 [`core-config/result.md`](../history/works/2026-10-25-core-config/result.md)（归档件，仅作追溯）。
