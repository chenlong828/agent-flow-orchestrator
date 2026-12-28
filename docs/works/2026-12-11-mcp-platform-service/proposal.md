---
layer: works
module: global
status: active
updated: 2026-12-26
procedure: 2026-12-11-mcp-platform-service
level: P1
---

# 提案：AgentFlow 能力开放为 MCP 服务

> 状态：**P1 调研/设计，未冻结**。本文不写实现代码，不改 REST/UI/契约；确认后再建 REQ/SCN 与实现工序。
> 结论先说：**MCP server 放在编排层，新增 `CMP-mcp-gateway`，与 `CMP-http-gateway` 并列；UI 不承载 MCP，只做展示、人工确认和可选的连接/审计管理。**
> 评审：见 [`review.md`](review.md)。**通过（内部受控环境）**；无鉴权为已接受项，不作为 v1 阻塞；`run_decide` 用契约级人工门禁 + 审计。`D-01`～`D-05` 冻结后进入实现。
> **2026-12-26 复核**：其他模块已更新（工作区、运行队列、触发器/预定义任务）；见 [`reassessment.md`](reassessment.md)。原提案的数字/运行状态/工作区发现/idempotency 口径按该文修订。
> **编排层内置 agent 评估**：见 [`agent-embedding.md`](agent-embedding.md)；结论是 operator 可作独立 MCP client，执行节点仍走 executor-http-v3，不塞进 orchestrator 进程。
> **工具拆分与发现**：见 [`tool-modularization.md`](tool-modularization.md)；协议内核 + tool pack + server profile；v1 建接缝，v2 只加 pack。
> v1 建议：本地可信模式、MCP `2026-07-28`、Streamable HTTP `/mcp`、13 个工具（只读 + 启动/观察/取消/续跑 + 工作流/专家/Skill 写入 + `run_decide` 人工门禁）；鉴权按用户 2026-12-11 选择为「暂不做鉴权、仅 localhost」，以 `Origin`/`Host` 校验、只绑 `127.0.0.1`、workspace allowlist 作为补偿；OAuth、Tasks/Events/Skills 扩展后置。

## 0. 决策速览

| 问题 | 建议 | 理由摘要 |
|---|---|---|
| 落点 | 编排层新增 `CMP-mcp-gateway` | 领域能力、数据所有权、鉴权与审计都在编排层；UI 是独立消费方 |
| 是否改 UI 为 MCP server | 否 | UI/BFF 无业务逻辑、无鉴权/TLS；会把平台能力绑到 UI 发布与可用性 |
| 协议版本 | 先只做 `2026-07-28` | 无会话、按请求携带版本/能力，适合无状态部署；旧版兼容另立适配 |
| 传输 | Streamable HTTP `/mcp` | 一个 POST 端点；stdio 只做代理桥，避免第二个实现 |
| 鉴权 | v1 无鉴权、仅 localhost（用户选择，内部受控已接受） | 单租户、仅本机；`Origin`/`Host` 与 workspace allowlist 是卫生措施；OAuth 2.1 是远程化前置 |
| 工具面 | 13 个：只读 + 运行 + 工作流/专家/Skill 写入 + `run_decide`（用户 2026-12-11 选择） | 不照搬 93 个端点；控制上下文、提高选择准确率 |
| 长任务 | `run_start` 立即返回 `runId`，`run_get` 轮询 | MCP 无会话；`runId` 是显式 handle；避免长连接超时 |
| 人工确认 | v1 开放 `run_decide`，但加 scope、仅限本 token 发起的 run、强制 comment、审计；UI 仍可决定 | 人工门禁靠客户端宿主 + 契约 + 审计，服务端无法证明「真人」 |
| 数据 | 复用 `workflow_run.created_by`；新增 MCP 技术表 | 不复制业务数据；幂等/审计是网关自己的技术数据 |

### 0.1 2026-12-11 用户确认记录

- 落点：**编排层新增 `CMP-mcp-gateway`**。
- 鉴权：**v1 暂不做鉴权，仅 localhost**；按**团队内部、单机/内网、单租户、可信使用者**前提接受。保留「只绑 `127.0.0.1`、校验 `Origin`/`Host`、workspace allowlist、禁止反向代理/公网」作为防误连/防 DNS rebinding 的基本卫生，不当作身份认证。远程化或多用户前必须补 OAuth 2.1。
- v1 工具范围：**只读 + 启动/观察/取消/续跑 + 工作流/专家/Skill 写入 + `run_decide`（人工门禁）**。用户 2026-12-11 选择；范围解释见 §5.2，人工决策解释见 §6.5。管理面（Harness/工具/Key/工作区、删除、启停、整体包导入导出）仍不放 v1。

## 1. 现状与约束

### 1.1 编排层

- 一个 Bun 进程、一个 PostgreSQL、18 个组件；对外只有 REST `/api/v1` + `/healthz`，Swagger UI 仅作开发者文档。见 [`architecture.md`](../../design/architecture.md)。
- 93 个产品业务端点 + 7 个执行面端点；运行编排已有 `run_start` / `run_get` / `run_list` / `run_cancel` / `run_decide` / `run_resume` 等能力。见 [`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)。
- 服务无登录/鉴权，仅监听本机；`X-Actor` 只作显示用，权威 actor 来自配置或 token。见 [`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) §3.1。
- 运行是持久化长任务：`workflow_run` 状态为 `created/queued/running/waiting_confirm/waiting_resume/done`；同工作区多 run 排队，`run_conflict` 已移除；`waiting_confirm` 可能等待人工很久。见 [`run-orchestrator/spec.md`](../../design/components/run-orchestrator/spec.md) §4.1。
- `workflow_run.created_by` 已存在；`run_start`、`run_cancel`、`run_decide`、`run_resume` 都接受 actor。见 [`run/commands.ts`](../../../src/components/run/commands.ts)。

### 1.2 UI 层

- UI 是独立项目 `../agent-flow-ui`；本仓库不修改其代码，也不以 UI 为需求来源或验收前置。
- 同源 BFF `CMP-bff` 只透明转发 `/api/v1/*` 与 `/healthz`；明确不负责 DTO 映射、鉴权、TLS、缓存、重试或业务逻辑。见 [`CMP-bff`](../../../../agent-flow-ui/docs/design/components/bff/spec.md)。
- UI 已有运行列表/详情、`waiting_confirm` 卡片、`confirmation_request` 执行中确认点、会话日志与文件浏览；这些是人工确认与观测的现成界面，但都不是平台 API。

### 1.3 已有的任务级 MCP

- client 在节点执行时挂载 stdio MCP server（`src/mcp/signal-server.ts`），承载 `mcp__agentflow__signal` 与 `mcp__agentflow__confirm`；`serverInfo.name` 是 `agentflow-signal`，`mcpServers.name` 是 `agentflow`。见 [`review-verdict-mcp`](../2026-11-18-review-verdict-mcp/proposal.md)。
- 它是**按任务、按 attempt 启停**的本地 sidecar，信任边界是「当前节点的模型」；平台 MCP 是**长驻、带鉴权、可远程**的能力入口。两者不能合并，也不能共用 server 名称。
- 建议命名：现有任务级 server 保持 `agentflow` / `agentflow-signal`；新平台 server 用 `agentflow-platform`，工具名用 `workflow_*` / `run_*` 前缀。
- 消费者有两种：**外部宿主**（DSH、Claude Code 等）与 **AgentFlow 节点内的模型**。v1 先服务外部宿主；节点内模型已有 task-scoped signal MCP，若要让它调用平台工具，应挂载平台 MCP 的**按 task/run 受限 token**，不能给它平台管理 token，否则会形成「节点操作平台、平台再派发节点」的越权与递归风险。

**角色分离（写死，避免把平台 MCP 当成 client 的接口）**：

| 角色 | 与平台 MCP 的关系 | 使用的协议 |
|---|---|---|
| 外部 agent（DSH、Claude Code 等） | **MCP client**；通过平台 MCP 做工作调度 | MCP `2026-07-28` |
| `CMP-mcp-gateway` | **MCP server**；把工具调用翻译成领域契约 | MCP ↔ 内部服务 |
| `agent-flow-client` | **执行器，不接平台 MCP**；只接收编排下发的任务、回报结果 | `executor-http-v3` |
| AgentFlow 节点内的模型 | 任务级 signal MCP（client 挂载）；不是平台 MCP | 现有 stdio signal server |

- 平台 MCP **不面向 `agent-flow-client`**：client 不调用 `/mcp`，也不因为平台 MCP 改变执行协议；它仍然是执行面，走 `executor-http-v3`。
- 外部 agent 只负责「调度/决策/观测」；真正跑工作流节点的是 AgentFlow 的 client/harness。两者通过编排层解耦，外部 agent 不需要知道 client 的存在。
- 节点内模型若要调用平台工具，属于第二个消费者，需要按 task/run 限制的 token 与 scope，不在 v1。

### 1.4 「开放功能」不等于「把 93 个端点包成 93 个工具」

MCP 工具是给模型选择与调用的动作，不是 API 目录。直接 1:1 包装会导致：

- 工具定义占用大量上下文，模型选择准确率下降；
- 大量 CRUD 工具让模型在无关操作上消耗轮次；
- 破坏性管理操作（删除资产、绑定执行节点、改 Key）暴露给模型，风险与收益不匹配。

应围绕 agent 的高价值工作流设计工具：**发现可用工作流/执行节点 → 启动运行 → 观察状态 → 取消/续跑 → 在人工确认点交回 UI**。写资产与管理面后置。

## 2. MCP 协议基线（2026-07-28）

### 2.1 协议形态

MCP `2026-07-28` 是当前稳定修订，核心变化（见[变更记录](https://modelcontextprotocol.io/specification/2026-07-28/changelog)）：

- **无协议级会话**：移除 `initialize` 握手与 `Mcp-Session-Id`；每个请求在 `_meta` 携带 `io.modelcontextprotocol/protocolVersion`、`clientInfo`、`clientCapabilities`。
- **`server/discover` 必须实现**：返回支持的协议版本、能力、`serverInfo` 与 `instructions`。
- **列表接口不再按连接变化**；`tools/list` 可按授权裁剪，但不得按连接状态变化；返回顺序应稳定，带 `ttlMs` / `cacheScope`。
- **Streamable HTTP 只有一个 POST 端点**：请求可返回单个 JSON 或请求级 SSE；`MCP-Protocol-Version`、`Mcp-Method`、`Mcp-Name` 为必需头；`Origin` 必须校验；本地应只绑 `127.0.0.1`。
- **服务端到客户端的交互走 MRTR**：需要用户输入时返回 `InputRequiredResult`，客户端重试原请求并带 `inputResponses`；不再在 SSE 上发独立请求。
- **Tasks 移入官方扩展**（`io.modelcontextprotocol/tasks`）：长任务用 `CreateTaskResult` + `tasks/get` + `tasks/update` + `tasks/cancel`；不再是核心协议。
- **Skills / Events 也是扩展**：Skills 用 `skills/list`、`skills/get` + Resources；Events 提供 `events/list`、`events/poll`/`stream`/`subscribe`。

### 2.2 工具与资源契约

- 工具定义：`name`、`title`、`description`、`inputSchema`（JSON Schema 2020-12）、可选 `outputSchema`、可选 `annotations`/`icons`。工具名建议 1–128 字符，只含字母、数字、`_`、`-`、`.`。
- 结果：`content`（text/image/audio/resource link/embedded resource）、可选 `structuredContent`（须符合 `outputSchema`）、`isError`。
- 错误分两类：协议错误用 JSON-RPC error（未知工具、请求结构错误、服务端内部错误）；模型可修正的业务/参数错误用 `isError: true` 的 tool result。
- 无会话状态：跨调用状态必须用显式 handle（如 `runId`、`workflowId`）传递；这正是 AgentFlow 已有的模型。
- 资源：`resources/list`、`resources/read`、`resources/templates/list`；自定义 URI 必须合法；文件路径必须防目录穿越；二进制必须编码。
- 工具设计原则可参考 Anthropic 的 [Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)：少而好、命名空间、语义化返回、分页/截断、面向评估迭代。

### 2.3 鉴权

- HTTP 传输的鉴权是 OAuth 2.1 资源服务器模式（可选但远程必做）：MCP server 发布 `/.well-known/oauth-protected-resource`，用 `WWW-Authenticate` 指向元数据，校验 token 的 audience/issuer/scopes；不得透传其他 token。
- stdio 传输从环境取凭据，不走 OAuth。
- 本地模式可以用静态 Bearer token；但必须校验 `Origin`/`Host`、限制绑定地址、限流，并明确它不是多租户方案。

### 2.4 实现与验证工具

- 官方 TypeScript SDK v2（`@modelcontextprotocol/server` / `@modelcontextprotocol/client`，调研时为 `2.5.0`）实现 `2026-07-28`，支持 Node/Bun/Deno；旧版 `@modelcontextprotocol/sdk` v1 继续维护旧协议。
- 官方一致性测试套件 [`@modelcontextprotocol/conformance`](https://github.com/modelcontextprotocol/conformance) 可按 `--requirements 2026-07-28` 跑服务端场景；应接入 CI。
- MCP Inspector 可用于手工调用工具/资源；DSH 作为首要客户端做端到端联调。
- 本机 DSH 安装（2026-12-11 检索 `app.asar`）包含 `server/discover`、`MCP-Protocol-Version`、`subscriptions/listen` 等 2026-07-28 方法字符串；说明客户端具备 modern 协议实现，但仍需用实际 DSH 版本做挂载与工具调用验证，不能只凭字符串判定通过。

### 2.5 对 AgentFlow 的直接含义

| 协议事实 | 设计含义 |
|---|---|
| 无会话 | 不需要 `Mcp-Session-Id`、连接级状态或粘性路由；token 每请求携带 |
| 显式 handle | `runId`/`workflowId` 直接作为工具参数与返回值；不需要把 run 映射成 MCP task |
| 长任务 + 人工确认 | `run_start` 立即返回；`run_get` 轮询；确认点回 UI 或 `run_decide`（人工门禁），不阻塞工具调用 |
| 工具列表可缓存 | 工具定义稳定、顺序固定；按 scope 裁剪；`cacheScope: private` |
| 请求级 SSE 可取消 | 关闭流即取消该请求；但 run 已创建时不能靠断连回滚，需幂等键 |

## 3. 落点对比

| 方案 | 落点 | 优点 | 代价/风险 | 结论 |
|---|---|---|---|---|
| A. UI/BFF 承载 MCP | `agent-flow-ui` 的 Node server 增加 `/mcp` | 可复用 UI 的会话/页面上下文；部署看似少一个进程 | UI 无鉴权/TLS；BFF 契约禁止业务逻辑与 DTO 映射；MCP 可用性绑 UI；跨项目改动；工具仍要调编排层，等于多一跳 | **否决** |
| B. 编排层新增组件 | `agent-flow-orchaster` 新增 `CMP-mcp-gateway`，与 `http-gateway` 并列 | 领域能力/数据/鉴权/审计同处一层；复用领域服务；可独立测试；REST 不变 | 新增 P1 组件、公共契约、依赖与迁移；需要处理鉴权/幂等/长任务 | **推荐** |
| C. 独立 sidecar 调 REST | 独立进程 `agent-flow-mcp`，通过 `/api/v1` 调编排层 | 对编排层零侵入；可先用 SDK 快速验证工具设计；独立部署/扩缩 | 多一跳；重复 DTO 映射/错误映射；REST 无鉴权，sidecar 必须本地可信；幂等/审计难落在领域层 | **仅 Phase 0 验证** |
| D. client 承载平台 MCP | `agent-flow-client` 暴露平台工具 | 接近执行面 | client 是执行器，不是平台；信任边界、生命周期、数据所有权都不对 | **否决** |

### 3.1 为什么不是 UI 层

1. **职责错位**：MCP 是平台能力的公开入口，领域规则、数据所有权、引用保护、运行状态机都在编排层；UI 只是消费方。
2. **契约冲突**：BFF 的现行契约明确「只透明转发，不做 DTO 映射、鉴权、TLS、业务逻辑」。把 MCP 放进去必须打破这条边界，等于在 UI 里重建一个平台网关。
3. **可用性与发布耦合**：MCP 客户端会要求 `agentflow-platform` 长驻；UI 是独立项目、可独立停启/发布。把 MCP 绑到 UI，会让自动化依赖 UI 进程与 UI 发布节奏。
4. **安全边界**：UI 当前无鉴权、无 TLS、只监听本机；把 MCP 放这里要么继承这些缺陷，要么在 UI 里再做一套 OAuth/限流/审计，重复且更难守。
5. **跨项目成本**：本仓库明确不修改 UI；把 MCP 放 UI 需要跨项目改代码、契约与验收，违反项目边界。

UI 仍有不可替代的角色：**人工确认、运行观测、连接/令牌管理（可选）、审计展示（可选）**。这些是「人机界面」，不是 MCP server。

### 3.2 为什么 sidecar 只做 Phase 0

Sidecar 调 REST 可以在不改编排层的情况下快速验证：工具粒度、DSH 挂载、`run_start`/`run_get` 体验、错误文案。但它不适合长期：

- REST 无鉴权，sidecar 只能本地可信；远程化时 sidecar 还要自己做 OAuth，编排层仍不知道调用者。
- 启动 run 的幂等、审计、actor、scope 都落在 sidecar，编排层无法统一执行；多入口会漂移。
- 多一跳增加延迟与故障面；REST DTO 与 MCP DTO 的映射会重复。
- 一旦要写资产，sidecar 必须复制引用保护/校验逻辑，容易绕过领域规则。

因此：**Phase 0 可用 sidecar 做 spike；Phase 1 收敛到编排层组件。**

## 4. 目标架构

### 4.1 组件地图

```text
main.ts（组合根）
├── CMP-http-gateway         REST /api/v1、/healthz、/docs
├── CMP-mcp-gateway   ←新增  MCP /mcp、/.well-known/oauth-protected-resource（远程阶段）
│   ├── workflow / expert / skill / harness / run-orchestrator / client-workspace（公开读写契约）
│   ├── catalog（跨资产读组合）
│   └── platform / kernel
├── CMP-run-orchestrator / CMP-scheduler / CMP-instance / CMP-client-workspace ...
└── CMP-catalog / CMP-bundle ...
```

- 新组件 `CMP-mcp-gateway`，L2 整合层，类型是「协议入口适配器」，与 `CMP-http-gateway` 同层、并列，不互相依赖。
- 它只做：MCP 协议编解码、工具/资源注册表、访问策略/scope、参数校验、领域调用编排（由工具包执行）、MCP 视图映射、错误映射、审计/限流（幂等按 D-12）。
- **协议内核不直接依赖各领域组件**：工具按 domain pack 挂载（v1 `platform` 包；v2 `schedule` 包）；内核只依赖 registry 端口与 platform/kernel。详见 [`tool-modularization.md`](tool-modularization.md)。
- 它不拥有业务数据；不直接读写 `workflow`/`run`/`task` 表；不直接调用 `CMP-scheduler` 的写方法；不实现工作流/运行规则。
- `main.ts` 只增加组合与路由分派：`/mcp` 交给 MCP gateway，其余交给 HTTP gateway。

### 4.2 组件卡（草案）

| 项 | 内容 |
|---|---|
| 状态 | planned |
| 单元/层 | 组件 / L2 整合 |
| 业务价值 | 让外部 AI 代理以标准 MCP 协议发现并操作 AgentFlow；没有它，平台只有人机 UI 与 REST 两个入口 |
| 负责 | MCP 协议、工具/资源定义、访问策略/scope（无鉴权时退化为全局开关）、调用领域契约、MCP DTO、错误映射、审计/限流（幂等按 D-12） |
| 不负责 | 工作流/运行规则、任务派发、数据所有权、UI 渲染、OAuth 授权服务器实现、跨租户隔离 |
| 拥有的数据 | `mcp_audit`（v1 必需）；`mcp_idempotency`（D-12 待决）；`mcp_token`（仅加鉴权时）；无业务数据 |
| 依赖 | 协议内核：registry 端口、`platform`、`kernel`；v1 `platform` pack：`workflow`、`expert`、`skill`、`harness`、`run-orchestrator`、`client-workspace`、`catalog` 的公开契约 |
| 禁止依赖 | `http-gateway`（不得回环 HTTP）、任何 `store`、`scheduler` 写方法、`main` |
| 公开契约 | MCP `/mcp`（JSON-RPC）、`/.well-known/oauth-protected-resource`（远程阶段）、MCP 工具/资源 schema |
| 冷热 | 热入口；工具调用同步、短耗时；run 本身是异步长任务，不占 MCP 连接 |
| 单独运行 | 组合根内挂载；测试可用内存 DB + 假领域服务；MCP 一致性测试用真实 HTTP |

### 4.3 复用方式：领域契约，不回环 REST

- MCP gateway 直接调用与 `http-gateway` 相同的领域服务/读契约，**不**通过 `http://127.0.0.1:3101/api/v1` 回环。
- 这样鉴权、actor、幂等、审计都在同一进程内完成；避免 REST 无鉴权被 sidecar 绕过。
- 代价是少量「写后回读」编排重复（例如 create workflow 后 catalog 回读）。v1 工具面小，重复可控；若后续两个入口的编排显著分叉，再抽 L2 用例层，不在本轮预置。
- MCP DTO 与 REST DTO 分开定义：REST DTO 是传输形状，MCP 视图是模型消费形状；不把 HTTP DTO 直接序列化给模型。

### 4.4 端点与部署

| 项 | 建议 |
|---|---|
| 路径 | `POST /mcp`（单端点，JSON-RPC） |
| 进程 | 与 HTTP 同一 Bun 进程、同一端口；`main.ts` 按路径分派 |
| 绑定 | **v1 强制 `127.0.0.1`**；非 loopback 直接拒绝启动；远程需反向代理 + TLS + OAuth，另立工序 |
| 开关 | `MCP_ENABLED` 默认 `false`；`MCP_AUTH=none`（v1）或 `token`（后续可选）；启用但绑定非 loopback 时 fail closed |
| 配置 | `MCP_AUTH`、`MCP_TOKEN?`、`MCP_ACTOR`、`MCP_SCOPES`（全局开关）、`MCP_ENABLED_TOOLS`、`MCP_ALLOWED_ORIGINS`、`MCP_MAX_BODY_BYTES`、`MCP_RATE_LIMIT_*`、`PUBLIC_UI_BASE_URL`、`MCP_ALLOWED_WORKSPACE_ROOTS`（v1 要求非空） |
| 健康 | 复用 `/healthz`；MCP 不新增健康端点 |
| 文档 | MCP 契约单独成文，不写入 OpenAPI；README 增加「REST + MCP」两种入口 |

## 5. 工具面

### 5.1 设计原则

1. **任务导向，不按端点切**：一个工具完成一个 agent 可理解的动作，内部可组合多个领域调用。
2. **少而好**：v1 共 13 个；工具定义总预算目标 < 8K token；不把 93 个端点逐一包装。
3. **读优先，但用户已选择写入**：v1 含工作流/专家/Skill 写入；所有写工具必须带 `expectedRevision`、显式 actor、审计，且不提供删除/启停/管理面。
4. **返回语义化**：ID + 名称 + 状态 + 下一步动作；不返回裸 UUID 列表。
5. **大内容走资源/链接**：工具结果默认 ≤ 64 KiB；日志、图、包走资源或 HTTP 链接。
6. **错误可行动**：`isError` 带稳定 `code`、`message`、`details`、`nextAction`。
7. **幂等按现状**：`run.start` 当前无幂等键（`R-008` 已接受）；MCP v1 不默认新增；重试前先 `run_list` 查重。是否加 MCP 网关幂等表见 `D-12`。
8. **人工门禁显式**：`run_decide` 单独 scope、仅限本 actor 发起的 run、强制 comment、审计；服务端不能证明「真人」，按内部受控环境接受，见 [`review.md`](review.md) §3。

### 5.2 v1 工具（13 个，按用户 2026-12-11 选择）

| 工具 | 用途 | 关键输入 | 输出（摘要） | scope |
|---|---|---|---|---|
| `workflow_list` | 列出工作流 | `query?`、`limit`、`cursor?` | 工作流摘要 + revision + `nextCursor` | `agentflow.read` |
| `workflow_get` | 读工作流详情 | `workflowId`、`includeGraph?` | 摘要、revision、图/DSL 链接、专家摘要 | `agentflow.read` |
| `workflow_validate` | 校验图或 DSL，不写入 | `workflowId` 或 `dsl` | 合法/问题列表/warnings | `agentflow.read` |
| `workflow_save` | 创建工作流或更新元数据/图 | `workflowId?`、`expectedRevision?`、`name?`、`kind?`、`description?`、`graph?` 或 `dsl?` | `id`、`revision`、`warnings` | `agentflow.workflow.write` |
| `expert_save` | 创建/更新专家与技能装配 | `expertId?`、`expectedRevision?`、`name`、`color`、`role`、`duty?`、`persona?`、`skillIds` | `id`、`revision` | `agentflow.asset.write` |
| `skill_save` | 创建/更新 Skill 的 `SKILL.md` 与文本附件 | `skillId?`、`expectedRevision?`、`name`、`slug`、`categoryCode`、`description`、`skillMd`、`files?` | `id`、`revision` | `agentflow.asset.write` |
| `harness_list` | 列出执行节点与已登记工作区 | 无 | Harness、在线状态、`clientId`、`workspaces[]`（`workspaceId`/`name`/`path`） | `agentflow.read` |
| `run_start` | 异步启动运行 | `workflowId`、`harnessId`、`workspaceId`（或 `workspacePath`）、`intentMarkdown` | `runId`、state（通常 `queued`/`running`）、`links.ui`、`pollAfterMs` | `agentflow.run.start` |
| `run_get` | 读运行状态/节点/确认点 | `runId` | 状态、节点摘要、`pendingConfirmation`、`nextAction`、`links.ui` | `agentflow.read` |
| `run_list` | 列出运行 | `workflowId?`、`states?`、`clientId?`、`workspacePath?`、`sort?`、`limit`、`cursor?` | 运行摘要（含 `intentPreview`）+ `nextCursor` | `agentflow.read` |
| `run_cancel` | 取消运行（幂等） | `runId` | 最终/当前状态 | `agentflow.run.control` |
| `run_resume` | 超时节点续跑 | `runId`、`nodeId` | 更新后的运行摘要 | `agentflow.run.control` |
| `run_decide` | 人工确认（`pass`/`reject`） | `runId`、`nodeId`、`decision`、`comment`（必填） | 更新后的运行摘要 | `agentflow.run.decide` |

**范围解释**：

- 「工作流/资产写入」只含 **workflow / expert / skill** 的创建与更新；不含 Harness、工具、Key、工作区、删除、启停、复制、整体包导入导出、`clientToken` 绑定。
- `run_decide` 是用户选择的 v1 能力，但按「人工门禁」设计，默认只对 **本 actor 发起的 run** 生效；见 §6.5。
- `skill_save` v1 只接受文本文件；二进制附件、zip 原包导入、草稿文件上传不在 v1。

**不放进 v1**：

- 管理面：绑定执行节点、写 `clientToken`、Harness/工具/Key/工作区管理。
- 资产删除、启停、复制、整体包导入导出；Skill 二进制附件与草稿文件管理。
- 任意文件读取（`API-48`/`API-49`、`API-66`–`API-70`）、归档下载（`API-47`/`API-53`）作为工具；只通过资源/HTTP 链接暴露受控内容。
- 触发器/预定义任务/绑定/执行记录（`API-71`–`API-87`）不在 v1；Phase 2 另建 `agentflow-schedule` server（先只读+手动执行，写入后置）。
- 节点提示词历史（`API-62`）不在 v1；Phase 2 作为资源再评估。
- `autoConfirm=true`；如确需，必须单独 scope 且默认拒绝。
- Prompts、MCP Apps、Tasks/Events/Skills 扩展；Phase 3 再评估。

### 5.3 工具细节

#### `run_start`

```json
{
  "workflowId": "uuid",
  "harnessId": "uuid",
  "workspaceId": "registered-workspace-id",
  "intentMarkdown": "用户诉求原文",
  "inputIds": ["optional-staged-image-id"]
}
```

- `workspaceId` 优先：来自 `harness_list` 返回的已登记 `client-workspace`；解析出的 client 必须与 `harnessId` 一致。`workspacePath` 仅作兼容 fallback，且必须通过 `MCP_ALLOWED_WORKSPACE_ROOTS`（v1 非空才允许 fallback）。不再从 `instance` 反查路径。
- `inputIds` v1 可选，受现有 0–8 张图片与暂存规则限制；通过 MCP 上传图片不在 v1（HTTP multipart 不适合工具参数）。
- 返回 `{runId, state, links:{ui}, pollAfterMs}`；不等待运行结束。`state` 通常是 `queued` 或 `running`。
- **无幂等键（当前 `run.start` 口径，`R-008`）**：重试可能新建第二个 run；工具描述提示先 `run_list` 查重。是否加 MCP 网关幂等表见 `D-12`。
- 同工作区已有 run 时不再 `run_conflict`：新 run 进入 `queued`，`run_get` 返回 `nextAction: "wait"`；不返回队列位置或预计等待时间。

#### `run_get`

输出面向模型，避免直接返回 `RunDetail` 全量：

```json
{
  "runId": "uuid",
  "workflowName": "...",
  "state": "waiting_confirm",
  "outcome": null,
  "currentNode": { "nodeId": "n2", "nodeType": "agent", "visit": 1, "state": "waiting_confirm" },
  "nodes": [
    { "nodeId": "n1", "nodeType": "start", "state": "succeeded", "visit": 1 },
    { "nodeId": "n2", "nodeType": "agent", "state": "waiting_confirm", "visit": 1 }
  ],
  "pendingConfirmation": {
    "question": "是否允许修改契约？",
    "context": "...",
    "options": ["允许", "拒绝"],
    "allowFreeText": true
  },
  "nextAction": "human_confirm",
  "links": { "ui": "http://127.0.0.1:3001/pages/instance-detail.html?id=..." },
  "pollAfterMs": 5000
}
```

- `pendingConfirmation` 只来自执行中 `confirmation_request`；`confirm` 节点的等待用 `node.state=waiting_confirm` 与 `node.message` 表达，不强行塞进同一结构。
- `nextAction` 闭集：`wait` / `human_confirm` / `resume` / `cancel` / `done` / `failed`。`state=queued` 时 `nextAction=wait`，不返回队列位置/预计等待时间。
- `waiting_confirm` 时提示把 `pendingConfirmation` 与 `links.ui` 交给人工；若调用方具备 `agentflow.run.decide` scope，可调用 `run_decide`，但工具描述要求先取得人工明确批准。
- `queued` 时只提示 `nextAction=wait`；`waiting_resume` 时提示 `run_resume`（返回后可能进入 `queued`）；`running` 时提示按 `pollAfterMs` 再查；`done` 返回 `finalMessage` 摘要（截断）。
- 不返回完整 `graph`、`workspacePath`、`taskSpacePath`；需要图时用 `workflow_get` 或资源。

#### `harness_list`

- 返回 `id`、`name`、`enabled`、`health`（`online/offline/overloaded/unknown`）、`clientId`、`workspaces[]`（`workspaceId`、`name`、`path`）。
- `workspaces` 来自 `CMP-client-workspace.list(clientId)`（已登记工作区，含 `workspaceId`/`name`/`path`）；不再从 `instance` 反推，不读 UI localStorage。
- 永不返回 `clientToken`。

#### `workflow_get` / `workflow_list` / `workflow_validate`

- 默认只返回摘要、revision、节点/专家摘要、DSL 资源链接。
- `includeGraph=true` 时才返回图；图超过阈值（如 64 KiB）改为资源链接，避免撑爆上下文。
- `workflow_validate` 接受 `workflowId` 或 DSL；只读，不写。

#### `workflow_save`

- `workflowId` 缺省 = 创建；存在 = 更新元数据/图，必须带 `expectedRevision`；`graph` 与 `dsl` 二选一，先走现有 `validate` / `importDsl` 规则。
- 返回 `{id, revision, warnings}`；名称冲突、revision 冲突、图非法按现有领域错误映射为 `isError`。
- 不提供删除、复制、启停；不改变工作流所有权规则。
- 更新成功后 `workflow_get` 返回新 revision；调用方必须重新读取再写，不能沿用旧 revision。

#### `expert_save`

- `expertId` 缺省 = 创建；存在 = 更新，必须带 `expectedRevision`；`skillIds` 顺序即装配顺序；同一专家内 slug 重复由现有 `SkillSlugReader` 拒绝。
- 更新一次事务内写专家根 + 装配；不提供工具装配（如后续有 toolIds，另立契约）。
- 不提供删除/启停；引用保护沿用现有 `ReferenceGuard`。

#### `skill_save`

- `skillId` 缺省 = 创建；存在 = 更新，必须带 `expectedRevision`；v1 只写 `SKILL.md` 与文本附件，二进制附件/zip 导入不在 v1。
- 复用现有草稿/保存流程：创建草稿 → 写文本 → 保存；`SKILL.md` 上限 16384 字节、slug 唯一、分类必须存在。
- 返回 `{id, revision}`；不提供删除/启停/下载；整包读取走资源/HTTP 链接。

#### `run_decide`

- 仅 `waiting_confirm` 接受；`decision` 为 `pass`/`reject`，`comment` 必填（记录人工意见/理由）。
- 只允许 **本 actor 发起的 run**：`run.created_by` 必须等于 token actor（无鉴权时等于 `MCP_ACTOR`）；否则 `isError forbidden`。这防止代理审批别人的运行。
- `run_decide` 成功后节点/运行可能进入 `queued`（等待工作区执行位），不保证立即派发；返回 `nextAction=wait`。
- 工具描述必须写清：**调用前必须取得人类明确批准；服务端只能记录，不能证明是人类操作**。
- 服务端记录 actor、decision、comment、requestId；`mcp_audit` 必填。UI 侧展示「MCP 代理决策」来源（见 §7）。
- 不提供 `autoConfirm`；不提供批量决策；不提供绕过 `waiting_confirm` 的直接状态写入。

### 5.4 资源（可选，但建议）

| URI | 内容 | 备注 |
|---|---|---|
| `agentflow://workflows/{id}` | 工作流详情/DSL | 受 `agentflow.read` 保护 |
| `agentflow://workflows/{id}/dsl` | JSON/YAML DSL | 适合 agent 读取后修改 |
| `agentflow://runs/{id}` | 运行详情摘要 | 与 `run_get` 同源 |
| `agentflow://runs/{id}/nodes/{nodeId}/session-log` | 会话日志文本（截断） | 只返回文本摘要，不返回 gzip 二进制；大小上限 |
| `agentflow://runs/{id}/nodes/{nodeId}/prompts` | 节点历次提示词（API-62） | Phase 2 再评估；先不默认开放 |
| `agentflow://skills/{id}/document` | `SKILL.md` 原文 | Skill 文档已有 16 KiB 上限 |
| `agentflow://schemas/workflow-dsl` | 工作流 DSL schema | 供 agent 生成合法图 |

- 资源是 application-driven，客户端未必展示给模型；**核心信息仍放在工具结果**，资源只是补充与大内容出口。
- 不提供 `file://` 或任意客户端路径；不把 `clientToken`、内部路径、SQL 放进资源。
- 资源读取按 token scope 校验；未知资源返回 `-32602`。

### 5.5 Prompts / 扩展（后置）

- Prompts：`design_workflow`、`triage_failed_run` 可作为后续「用户主动选择」的引导；v1 不做。
- Tasks 扩展：v1 不用；`runId` 已是显式 handle。若客户端明确要求 MCP 原生 task，Phase 3 再做 `CreateTaskResult`/`tasks/get` 映射，并新增 `mcp_task` 映射表。
- Events 扩展：Phase 3 可把 `run.completed`/`run.waiting_confirm` 暴露为事件，供 ambient agent 订阅；v1 用 `run_get` 轮询。
- Skills 扩展：AgentFlow 的 Skill 包与 MCP Skills 扩展语义相近，但现有 Skill 是给 AgentFlow 节点用的，直接外露可能让外部 agent 误用；Phase 3 评估，不默认开启。
- MCP Apps：可在 MCP 客户端内嵌运行卡片；UI 已有完整页面，v1 不做。

### 5.6 工具发现与渐进式披露

**结论：v1 不做自定义 Query 工具，也不隐藏真实工具。** 13 个工具的一次性定义约 4–6K token，属于可接受范围；DSH 这类宿主已有 `ToolSearch`/延迟加载能力，渐进式披露应优先由宿主完成，而不是在 MCP server 里再包一层。

| 方案 | 做法 | 适用 | 取舍 |
|---|---|---|---|
| A. 扁平 13 工具（v1） | 全部在 `tools/list` 中，名称/描述稳定，`instructions` 给「先 workflow_list → harness_list → run_start」 | 工具数 ≤ 15，宿主支持工具搜索 | 最简单；上下文可控；模型可直接调用 |
| B. 按域拆 MCP server | `agentflow-run`（读+运行+决策）与 `agentflow-authoring`（写+校验），各自 <10 工具 | 工具数 20+，或运行/配置职责需要分开授权 | 每个连接上下文更小；代价是多一份客户端配置 |
| C. 服务端 Query 元工具 | `tool_search(query)` / `tool_describe(name)` + 通用 `tool_call` | 宿主没有工具搜索，且工具数很大 | 省初始上下文，但多两次往返、弱化 schema、模型更易错；不默认 |

- **MCP 协议没有工具查询接口**：`tools/list` 只有分页、缓存（`ttlMs`/`cacheScope`）和稳定顺序，没有 `query` 参数；服务端 Query 工具是自定义扩展，不是协议能力。
- 服务端 Query 工具只有在「隐藏真实工具 + 通用调用」时才真正省上下文；如果真实工具仍在 `tools/list`，Query 只是多一层说明，不减少工具定义。
- 真正需要渐进式披露的通常是**参数和结果**，不是工具名：`workflow_get(includeGraph)`、`run_get` 的摘要视图、`nextAction`、错误 `details`、资源里的 DSL schema，比 Query 工具更有效。
- 域对象查询仍然需要：`workflow_list(query)`、`run_list(filters)` 是「查哪个工作流/运行」，与「查该调哪个工具」是两件事，不要混。
- 触发拆分或 Query 的条件：工具数 >20、单个工具 schema 过大、或目标宿主确认不支持工具搜索。届时优先 B（拆 server），C 只作为兼容层。

## 6. 契约细节

### 6.1 协议与请求

- 目标版本：`2026-07-28`；`server/discover` 返回 `supportedVersions: ["2026-07-28"]`、`capabilities.tools`、`capabilities.resources`（如实现）、`serverInfo: {name:"agentflow-platform", version:"1.0.0"}`、`instructions`。
- 每个 POST 校验 `MCP-Protocol-Version` 与 body `_meta` 一致；`Mcp-Method`/`Mcp-Name` 与 body 一致；不匹配返回 400 + `HeaderMismatch`（`-32020`，若自行实现）。
- 只接受 `Content-Type: application/json`；`Accept` 至少包含 `application/json` 与 `text/event-stream`；v1 可只返回 JSON（不实现 SSE 进度）。
- `Origin` 校验：缺失或命中 allowlist 通过；非法 403。绑定 `127.0.0.1`；`Host` 只接受配置值，防 DNS rebinding。
- 请求体上限默认 1 MiB；超过 413（或 JSON-RPC error），不进入工具处理。

### 6.2 工具结果与错误

| 情况 | 返回 |
|---|---|
| 未知工具 | JSON-RPC `-32601` |
| 请求结构/参数 schema 错误 | JSON-RPC `-32602`（SDK 可先行拦截） |
| 领域校验/业务错误（400/404/409/428） | tool result `isError: true`，`content` 带 `{code,message,details,nextAction}` |
| 数据库不可用/未分类内部错误 | JSON-RPC `-32603`，data `{code:"service_unavailable"|"internal"}` |
| 无 token / token 无效 | HTTP 401；不返回 JSON-RPC 业务结果 |
| scope 不足 | HTTP 403 + `WWW-Authenticate: Bearer error="insufficient_scope", scope="..."` |
| 限流 | HTTP 429 或 tool result `isError` `rate_limited` + `retryAfterMs` |

- 领域错误码沿用现有 `validation_error` / `not_found` / `invalid_state` / `revision_conflict` / `referenced` 等；`run_conflict` 已在当前版本移除。
- `message` 可保留中文；`code` 稳定英文；`details` 不放 SQL/堆栈/凭据。
- 每个错误尽量带 `nextAction`，把模型从「猜」引导到「重读状态/换工作区/等待人工」。

### 6.3 幂等

- **当前产品口径：`run.start` 无幂等键**（`R-008` 已接受；2026-12-26 复核确认）。MCP v1 默认不强制 `idempotencyKey`，不建 `mcp_idempotency`；工具描述提示重试前 `run_list` 查重。
- 若要关闭 MCP 调用重试的重复启动窗口，可在 MCP 网关加 `mcp_idempotency`（不改 `run.start`）；这是待决 `D-12`，不默认纳入 v1。
- `run_cancel`、`run_decide` 沿用现有幂等语义；`run_resume` 重复调用返回当前详情。
- `workflow_validate` 只读；`workflow_save`（v1）用 `expectedRevision` 做乐观并发，不用幂等键。

### 6.4 长任务、取消与进度

- `run_start` 只做校验/登记/入队/推进首节点，立即返回；不等待运行结束。
- `run_get` 快速返回；模型按 `pollAfterMs` 轮询。v1 不提供阻塞式 `wait`，避免客户端/代理超时。
- 关闭 SSE 流只取消当前 MCP 请求，不取消已创建的 run；取消 run 必须显式 `run_cancel`。
- Phase 2 可加 `run_wait`（最长 30s，SSE 进度通知）；仍不替代 `run_get`。
- 不使用 MCP Tasks 扩展；`runId` 就是持久 handle。

### 6.5 人工确认

**什么是「人工决策」**：运行编排里有 `waiting_confirm` 状态。流程走到 `confirm` 节点，或 `agent` 节点执行中调用 `mcp__agentflow__confirm` 发出 `confirmation_request` 后，run 会停下，等待人用 `pass`/`reject` + `comment` 回答；UI 上就是现有的确认卡。把 `POST /runs/{id}/nodes/{nodeId}/decision` 包装成 MCP 工具 `run_decide`，就是让外部 AI 代理代替人提交这个决定。

用户 2026-12-11 选择 v1 开放 `run_decide`，但要求「人工门禁」。本提案的门禁由四层组成：

| 层 | 措施 | 能证明什么 |
|---|---|---|
| 权限 | 单独 scope `agentflow.run.decide`；默认关闭 | 只有被授予该能力的调用方能调用 |
| 范围 | 只允许 `run.created_by == token actor` 的 run | 代理不能审批别人的运行 |
| 契约 | 工具描述要求客户端宿主先取得人类明确批准；`comment` 必填 | 记录意图与理由，不能证明真人 |
| 审计 | `mcp_audit` 记录 actor、decision、comment、requestId；UI 显示「MCP 代理决策」 | 可追溯，不能阻止误用 |

**必须明确的能力边界**：服务端无法证明调用者背后有人。v1 按**内部受控环境**接受「契约级门禁 + 审计 + UI 标识」，不引入 approvalToken；若以后要求强保证，再加 UI 一次性 approvalToken 或 MCP MRTR/elicitation。

其他规则：

- 只接受 `waiting_confirm`；`decision` 闭集 `pass`/`reject`；`comment` 必填。
- 不提供 `autoConfirm`；不提供批量决策；不提供绕过状态机的直接写入。
- `confirm` 节点与 `confirmation_request` 都适用；review 的 `pass/fail` 不走 `run_decide`（review 由节点自己结算）。
- UI 仍可调用现有 `decision` 端点；UI 与 MCP 的决策都记录来源，后到者按现有幂等/状态校验处理。

### 6.6 鉴权与 scope

| 模式 | 适用 | 做法 |
|---|---|---|
| 本地无鉴权（v1 选择） | 仅本机原型 | 只绑 `127.0.0.1`；校验 `Origin`/`Host`；`MCP_ALLOWED_WORKSPACE_ROOTS`；禁止反向代理/公网；无调用者身份 |
| 本地静态 token | 需要区分调用者/写操作时 | `MCP_TOKEN` 只存 `.env`；请求 `Authorization: Bearer`；常量时间比较；`MCP_ACTOR`/`MCP_SCOPES` 配置；无 token 不启动 MCP |
| 多 token | 小团队/多代理 | `mcp_token` 表（hash、name、actor、scopes、enabled、last_used_at）；UI 管理页可选；仍然单租户 |
| OAuth 2.1 | 远程/多用户 | 资源服务器；`/.well-known/oauth-protected-resource`；JWT/JWKS；audience/issuer/scopes；401/403；不实现授权服务器 |
| 多租户 | 公网 SaaS | **不在本设计**；需要资产/运行归属、行级隔离、租户配额，另立 P0/P1 |

- scope 建议：`agentflow.read`、`agentflow.run.start`、`agentflow.run.control`、`agentflow.run.decide`、`agentflow.workflow.write`、`agentflow.asset.write`、`agentflow.admin`。
- `tools/list` 按 scope 裁剪；同一 token 的工具集稳定；`cacheScope: private`。
- 不复用执行面 `clientToken`；MCP token 与 client token 是两种凭据。

**内部受控环境下的无鉴权口径**：

- 没有 token 就没有调用者身份，`MCP_SCOPES` 只能退化为**全局功能开关**，不能按调用者隔离；任何本机进程都能调用已开启的工具。
- 这在**团队内部、单机/单租户、可信使用者**前提下接受；不作为 v1 阻塞。保留 `127.0.0.1`、`Origin`/`Host`、workspace allowlist、审计作为误操作/误连的基本控制。
- 残余风险：本机其他进程可写/决策；审计只能记 `MCP_ACTOR`，不能区分具体人。若对外网/多租户开放，必须另立 OAuth + 多租户设计。

### 6.7 审计、限流与观测

- 日志：`requestId`、`tool`、`actor`（无鉴权时为 `MCP_ACTOR`）、`runId`、`outcome`、`durationMs`；不记录完整 `intentMarkdown`/`comment`/token。
- `mcp_audit` 在 v1 **必需**（因为含写资产与 `run_decide`）：`id`、`actor`、`tool`、`runId?`、`targetId?`、`decision?`、`outcome`、`requestId`、`createdAt`；保留 30 天；不存完整 comment/意图，只存哈希或摘要。
- 限流：单进程令牌桶；无鉴权时按全局限流；`MCP_RATE_LIMIT_PER_MINUTE` 默认 60；并发 run 数按 actor 限制（无鉴权时全局，默认 3）。
- 观测：工具调用计数/错误率/延迟；run 状态仍由运行编排与现有观测面负责，不在 MCP 层重复。
- 错误日志带 `requestId`，便于与 MCP 客户端日志对齐。

### 6.8 大内容与分页

- 工具结果硬上限 256 KiB；默认目标 ≤ 64 KiB；超出截断并标 `truncated`，给资源/HTTP 链接。
- 列表工具 `limit` 默认 20、上限 50；用 `cursor`（内部 offset 的 opaque 编码）返回 `nextCursor`，避免模型猜 offset。
- `workflow_get(includeGraph=true)` 的图超过 64 KiB 时改为 `resource_link`，不内联。
- 会话日志/归档/图片/整包不内联；通过受控资源或 HTTP 下载链接，且需 scope。

## 7. UI 层改造

### 7.1 结论

**UI 不做 MCP server，也不改 BFF 的转发契约。** UI 的改造只在「让人能看见/处理 MCP 发起的运行」：

| 改造 | 必要性 | 内容 |
|---|---|---|
| 运行来源/创建者展示 | 建议 | `RunSummary`/`RunDetail` 增加 `createdBy`（复用 `workflow_run.created_by`），运行列表/详情显示「来源：MCP / actor」；是否加 `origin` 列由 UI 筛选需求决定 |
| 确认点来源 | 建议 | `waiting_confirm` 卡片显示「MCP 发起」；仍用现有 `decision` 端点，不加新端点 |
| MCP 代理决策标识 | 建议 | `run_decide` 成功后，节点/运行详情显示「由 MCP 代理决定」+ actor；数据来源 `mcp_audit` 或 `run_node.verdict` 的附加字段；不把「代理决策」显示成「人工确认」 |
| 深链 | 建议 | MCP 工具返回 `links.ui`；UI 现有 `instance-detail.html?id=`、`workflow-editor.html?id=` 直接可用 |
| MCP 连接/令牌管理 | 可选/Phase 2 | 多 token 时增加列表、创建、吊销、last used；单 token 用 `.env` 即可 |
| MCP 审计页 | 可选/Phase 3 | 按 token/tool/run 查看调用；先日志，后表 |
| 运行列表筛选 | 可选 | 如加 `origin`，UI 增加「MCP/UI」筛选；不加则显示 createdBy 文本 |

### 7.2 不需要的 UI 改造

- 不需要新增 `decision`/`resume`/`cancel` 端点；现有 API-45/46/54 已够用。
- 不需要为 MCP 新建运行状态或节点状态；`waiting_confirm` / `waiting_resume` 已覆盖。
- 不需要在 UI 里实现 MCP 协议、工具注册或 JSON-RPC。
- 不需要把 MCP token 暴露给浏览器；token 只给 MCP 客户端。
- 不需要改 BFF 的 DTO/缓存/鉴权；UI 仍按 REST 契约消费。

### 7.3 handoff 边界

- 本仓库只输出 UI handoff（字段、深链、筛选、确认卡文案）；UI 是否实现、何时实现由 `agent-flow-ui` 项目决定。
- 如果 v1 不暴露 `createdBy`，UI 仍可正常工作；MCP 运行会像普通运行一样出现，只是没有来源标识。
- 若后续加 `origin` 列，属于运行表 schema 变更（P2），需要迁移与 UI 配合；不要用 `created_by` 字符串前缀做隐式协议。

## 8. 数据与迁移

| 数据 | 所有者 | 建议 | 说明 |
|---|---|---|---|
| `workflow_run.created_by` | `CMP-run-orchestrator` | 复用 | `run_start` 传 `actor = token actor`；无需新列 |
| `RunSummary.createdBy` | `CMP-run-orchestrator` | 可选加法 | 暴露给 UI；需要读模型加字段（P2） |
| `workflow_run.origin` | `CMP-run-orchestrator` | 可选 | 若 UI 要按来源筛选再加；默认 `ui`/`mcp`/`api`；不靠字符串前缀 |
| `mcp_idempotency` | `CMP-mcp-gateway` | **待决 D-12** | 仅当决定加 MCP 网关幂等时建；`(actor, tool, key)` 唯一；24h TTL |
| `mcp_token` | `CMP-mcp-gateway` | 仅加鉴权时 | 多 token 时使用；只存 hash；单 token 用环境变量 |
| `mcp_audit` | `CMP-mcp-gateway` | v1 必需 | 写资产/`run_decide` 的调用审计；不存完整意图/评论 |
| `mcp_task` | `CMP-mcp-gateway` | Phase 3 | 仅 Tasks 扩展；v1 不用 |

- 迁移文件建议 **`0007_mcp_gateway.sql`**（当前最新 0006，仅向前）；v1 至少建 `mcp_audit`；`mcp_idempotency` 仅 D-12 决定加时建；`mcp_token` 仅在加本地 token 时建。
- 现有业务表不改；不复制 workflow/run 数据到 MCP 表。
- `mcp_idempotency` 若建，清理：写入时顺手删过期行，或启动时清理；不做后台任务。

## 9. 分期

| 阶段 | 内容 | 出口 |
|---|---|---|
| Phase 0（spike） | 独立 sidecar 调 REST，只做 `workflow_list/get`、`harness_list`、`run_start/get/cancel`；DSH 挂载；验证工具粒度与长任务体验 | 可丢弃的 spike；不进入主线；记录工具选择/错误文案问题 |
| Phase 1a | 编排层 `CMP-mcp-gateway`；Streamable HTTP `/mcp`；13 个工具中的只读+运行部分；队列/工作区语义；conformance；UI createdBy 展示 | `D-01`～`D-05`、`D-12`～`D-15` 冻结；REST/UI 不回归 |
| Phase 1b | 写资产（workflow/expert/skill）+ `run_decide` 人工门禁；审计表 | `D-01`～`D-05` 冻结；写操作 revision/审计/回滚测试通过 |
| Phase 2 | `agentflow-schedule`（触发器/预定义任务只读+手动执行）；多 token + `mcp_token` + UI 连接管理；`origin` 列与筛选；审计页；`run_wait`/进度 | 本地多代理可用；仍单租户；调度自动化可控 |
| Phase 3 | OAuth 2.1 资源服务器；Tasks/Events/Skills 扩展；MCP Apps；多租户评估 | 远程化/平台化另立 P0/P1 |

## 10. 验证计划

### 10.1 协议一致性

- `npx @modelcontextprotocol/conformance server --url http://127.0.0.1:3101/mcp --requirements 2026-07-28`：覆盖 `server/discover`、`tools/list`、`tools/call`、`_meta`/headers、错误、缓存字段；可选资源/任务场景按实现裁剪。
- MCP Inspector：手工列工具、调用、错误、资源读取。
- 双客户端验证：DSH + Inspector；确认工具名/描述/结果对模型友好。

### 10.2 契约测试

| 面 | 用例 |
|---|---|
| `server/discover` | 版本、capabilities、serverInfo、instructions |
| `tools/list` | 稳定顺序、按 scope 裁剪、`ttlMs`/`cacheScope`、工具 schema 合法 |
| `tools/call` | 成功、未知工具、参数错误、领域错误 `isError`、内部错误 JSON-RPC |
| 长任务 | `run_start` 立即返回；`run_get` 状态推进；`run_cancel` 幂等；`run_resume` 仅 `waiting_resume` |
| 队列/幂等 | `queued` 状态/`sort=queue`；无幂等键时记录重复启动风险；若 D-12 加键，再测同键幂等 |
| 鉴权/边界 | v1 无鉴权：`Origin`/`Host`/非 loopback 拒绝；若加 token：无 token 401、坏 token 401、scope 不足 403 |
| 写资产 | `workflow_save`/`expert_save`/`skill_save` 创建/更新；revision 冲突、名称冲突、slug 重复、图非法、`SKILL.md` 超限 |
| `run_decide` | `waiting_confirm` pass/reject；非 `waiting_confirm` 拒绝；非本 actor 的 run 拒绝；comment 必填；审计落库 |
| 资源 | 读工作流/DSL/Skill 文档；未知资源 `-32602`；路径/ID 校验 |
| 大内容 | 截断、`truncated`、资源链接；不超 256 KiB |
| 回归 | REST 67 端点、运行编排、UI 现有确认流不回归 |

### 10.3 端到端

- DSH 配置 `agentflow-platform`（HTTP 或 stdio 桥），列出工具；用一条真实工作流：
  1. `workflow_list` → `workflow_get`；
  2. `harness_list` 选工作区；
  3. `run_start`（workspaceId；无幂等键，重试前查重）→ `run_get` 轮询；
  4. 运行到 `waiting_confirm` → `run_get` 返回确认点 + UI 链接 → 人在 UI `pass/reject`；
  5. `run_get` 看到继续/完成；`run_cancel`/`run_resume` 按场景验证。
- 写路径：`workflow_save` 创建/更新 → `workflow_get` 校验 revision；`expert_save`/`skill_save` 创建并装配；重复写触发 revision 冲突。
- 决策路径：`run_get` 到 `waiting_confirm`；模拟人工批准后 `run_decide`；UI 显示「MCP 代理决策」；非本 actor 的 run 拒绝。
- 失败路径：无工作流、Harness 离线、同实例冲突、路径不在 allowlist、revision 冲突、数据库不可用；如加 token，补 token/scope 失败。
- UI 回归：现有 `confirm` 节点与 `confirmation_request` 卡片、运行列表/详情、历史轮次不变。

### 10.4 安全测试

- DNS rebinding：错误 `Origin`/`Host` 403；只绑 `127.0.0.1`；非 loopback 启动失败。
- 内部受控假设：验证只绑 loopback、错误 `Origin`/`Host` 拒绝、workspace allowlist 生效；记录「本机任意进程可调用」为已接受残余风险。
- 代理决策：非本 actor 的 run 拒绝；`comment` 必填；审计可查；UI 标识不与人工确认混淆。
- 路径：`workspacePath` 绝对路径、allowlist、NUL/控制字符拒绝；资源 ID 不做路径拼接。
- 注入：run 消息/文件内容按不可信数据返回；不渲染 HTML；工具结果不执行内容。
- DoS：body 上限、结果上限、限流、并发 run 上限、DB 超时。
- 审计：日志不含 token/intent/comment 全文；requestId 可关联。

## 11. 风险与待拍板

### 11.1 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| 当前无鉴权/单租户 | 远程化即数据暴露 | 按用户选择 v1 无鉴权仅 localhost；限制工具/路径；远程前 OAuth + 多租户另立 P0/P1 |
| 工具面过大 | 模型选错/上下文膨胀 | 13 个工具封顶；按评估迭代；不包 67 端点 |
| 长任务/人工确认 | 客户端超时、代理阻塞 | `run_start` 立即返回；`run_get` 轮询；确认回 UI 或 `run_decide` 人工门禁 |
| 重复启动 | 同一工作区多个 run/重复计费 | 当前无幂等键（`R-008` 接受）；重试前 `run_list` 查重；D-12 决定是否加 MCP 网关幂等表 |
| 工作区路径 | agent 在任意目录执行 | 优先使用已登记 `workspaceId`；path fallback 受 `MCP_ALLOWED_WORKSPACE_ROOTS` 限制；审计 |
| 协议演进 | 2026-07-28 生态覆盖不足 | 先验证 DSH；旧客户端另做 legacy adapter；conformance CI |
| SDK 依赖 | 与项目「少依赖」冲突 | spike 对比 SDK v2 vs 手写；SDK 隔离在 MCP 组件内 |
| UI 耦合 | 跨项目交付慢 | UI 只做展示/handoff；协议不依赖 UI |
| 现有 signal MCP 混淆 | 工具名/信任边界冲突 | 平台 server 命名 `agentflow-platform`；不复用 `agentflow` |
| actor 传播 | 写资产/决策无法记录 MCP 调用者 | 现有写服务多已支持可选 `actor`；MCP 必须显式传，禁止静默落 `config.actor`；无鉴权时只能记 `MCP_ACTOR` |

### 11.2 待拍板

| ID | 决策 | 选项 | 建议 |
|---|---|---|---|
| D1 | 落点 | UI / 编排层新组件 / sidecar / client | **已选：编排层新增 `CMP-mcp-gateway`**；sidecar 仅 Phase 0 |
| D2 | 协议版本 | 2026-07-28 / 兼容 2025-11-25 | 先 2026-07-28；旧版后置 |
| D3 | 鉴权 | 本地无鉴权 / 本地 token / OAuth / 多租户 | **已选：v1 无鉴权、仅 localhost**；OAuth 后置；多租户另立 |
| D4 | v1 工具范围 | 只读+run / 含写资产 / 含管理 | **已选：只读+run+工作流/专家/Skill 写入+`run_decide`**；管理面后置 |
| D5 | 人工决策 | MCP `run_decide` / 仅 UI | **已选：v1 开放 `run_decide`，按 §6.5 契约级人工门禁 + 审计 + UI 标识** |
| D6 | 传输 | HTTP / stdio / 两者 | HTTP 为主；stdio 代理桥按需 |
| D7 | 依赖 | SDK v2 / 手写 | spike 验证 SDK v2；不通过再手写 |
| D8 | UI 来源字段 | `createdBy` / `origin` 列 | 先 `createdBy`；有筛选需求再加 `origin` |
| D9 | 无鉴权 + 写/决策 | 加本地 token / 去掉写+决策 / 风险接受 | **已接受：内部受控环境，无鉴权 + 写/决策**；残余风险见 review §3 |
| D10 | 工作区 allowlist | 非空才启动 / 允许空 | **建议非空才启动**；`run_start` 遇到空配置直接失败 |
| D11 | 审计表 | v1 建 `mcp_audit` / 只日志 | **建议 v1 建表**；写资产与 `run_decide` 必须有可查询审计 |
| D12 | 2026-12-26 复核：`run_start` 幂等键 | 对齐现状（无键） / MCP 网关幂等表 / 加 run.start 键 | **建议对齐现状**；若加键只做 MCP 网关 `mcp_idempotency`，不改 `run.start`；见 `reassessment.md` D-12 |

## 12. 参考

- MCP `2026-07-28` 规范：[总览](https://modelcontextprotocol.io/specification/2026-07-28)、[变更记录](https://modelcontextprotocol.io/specification/2026-07-28/changelog)、[工具](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)、[资源](https://modelcontextprotocol.io/specification/2026-07-28/server/resources)、[Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)、[鉴权](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)、[发现](https://modelcontextprotocol.io/specification/2026-07-28/server/discover)。
- 扩展：[Tasks](https://modelcontextprotocol.io/extensions/tasks/overview)、[Skills](https://modelcontextprotocol.io/extensions/skills/overview)、[Events](https://modelcontextprotocol.io/extensions/events/overview)。
- 一致性测试：[modelcontextprotocol/conformance](https://github.com/modelcontextprotocol/conformance)。
- TypeScript SDK v2：[modelcontextprotocol/typescript-sdk](https://github.com/modelcontextprotocol/typescript-sdk)。
- 工具设计：[Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)。
- 本仓库：[`architecture.md`](../../design/architecture.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)、[`run-orchestrator/spec.md`](../../design/components/run-orchestrator/spec.md)、[`instance/spec.md`](../../design/components/instance/spec.md)、[`executor-http-v3.md`](../../design/contracts/executor-http-v3.md)。
- 既有任务级 MCP：[`review-verdict-mcp`](../2026-11-18-review-verdict-mcp/proposal.md)。
