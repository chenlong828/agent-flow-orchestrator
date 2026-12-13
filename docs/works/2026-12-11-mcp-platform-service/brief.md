---
layer: works
module: global
status: active
updated: 2026-12-11
procedure: 2026-12-11-mcp-platform-service
level: P1
---

# 工序：AgentFlow 能力开放为 MCP 服务（调研与设计）

## 1 背景

用户 2026-12-11 提出：希望把 AgentFlow 的功能开放成 MCP 接口服务，并讨论改造应落在 UI 层还是编排层。

注意角色：平台 MCP 面向 **DSH 等外部 agent**，用于工作调度；`agent-flow-client` 仍是执行面，不接平台 MCP，只走 `executor-http-v3`。两者不要混。

当前事实：

- 本仓库只提供 REST API `/api/v1` 与 `/healthz`，15 个组件、67 个产品业务端点、7 个执行面端点；服务无登录/鉴权，只监听本机。见 [`architecture.md`](../../design/architecture.md) 与 [`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)。
- UI 是独立项目 `../agent-flow-ui`；同源 BFF 只透明转发 `/api/v1/*` 与 `/healthz`，不做 DTO 映射、鉴权、TLS 或业务逻辑。见 [`CMP-bff`](../../../../agent-flow-ui/docs/design/components/bff/spec.md)。
- 已有一个 **任务级** MCP：client 在节点执行时挂载 stdio `signal` server，承载 `review_verdict` / `confirmation_request` 信号。它由 client 实现、按任务启停，不是平台能力入口。见 [`2026-11-18-review-verdict-mcp`](../2026-11-18-review-verdict-mcp/proposal.md)。
- 本工序要讨论的是 **平台级 MCP**：外部 AI 代理（如 DSH）通过 MCP 发现并操作 AgentFlow 的工作流、专家、技能、执行节点与运行。两者必须区分，避免命名和信任边界混淆。

## 2 本工序范围

| 做 | 不做 |
|---|---|
| 调研 MCP 2026-07-28 协议、传输、鉴权、工具/资源、长任务与扩展 | 写实现代码；新增组件、迁移、路由或依赖 |
| 对比 UI 层、编排层、独立 sidecar、client 层四种落点 | 改 UI 代码；改 BFF；改 REST 契约 |
| 给出目标组件、依赖、数据、工具面、鉴权、幂等与验收方案 | 实现 OAuth、任务扩展、事件扩展、MCP Apps |
| 给出 UI 侧最小改造清单与 handoff 边界 | 远程多租户、公网部署、生产鉴权 |
| 形成 P1 提案，等待人工确认后再拆实现工序 | 在确认前建 REQ/场景或冻结契约 |

## 3 定级与门禁

**P1**：新增对外入口组件、公共工具契约、鉴权边界与可能的运行字段/技术表；触碰组件切分、分层依赖与外部形态。按 `arch-design-spec`，P1 未确认不写实现代码。本工序只产出调研与提案，确认后再建 REQ、场景与实现任务。

## 4 验收标准

1. `proposal.md` 说清现状、MCP 协议基线、四种落点对比与否决理由。
2. 给出推荐落点与 `CMP-mcp-gateway` 的职责、依赖、数据所有权、不负责项。
3. 给出 v1 工具面（数量、名称、输入/输出、权限、错误与长任务语义），并明确不照搬 67 个 REST 端点。
4. 给出 UI 层需要与不需要的改造，明确本仓库不改 UI。
5. 给出鉴权、幂等、限流、审计、工作区路径与人工确认的安全边界。
6. 给出分期、验证计划、风险与待拍板项；P1 人工确认后再进入实现。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-MCP-01` | design | global | 现状盘点、MCP 协议调研、四种落点对比 | 完成（2026-12-11） |
| `T-MCP-02` | design | global | 目标架构、工具面、鉴权与数据边界 | 完成（2026-12-11） |
| `T-MCP-03` | design | global | 提案、UI handoff 边界、风险与分期 | 完成（2026-12-11） |
| `T-MCP-04` | review | global | 设计自审与四档裁决（见 `review.md`） | 完成（2026-12-11，自审） |
| `T-MCP-05` | review | global | P1 人工确认：内部受控前提、协议版本、v1 工具范围、`D-01`～`D-05` 默认口径 | 待确认 |
| `T-MCP-06` | design | global | 确认后建 REQ/SCN，拆实现工序（组件、迁移、测试） | 未开始 |

## 6 装载清单

- 本工序提案：[`proposal.md`](proposal.md)
- 设计评审：[`review.md`](review.md)
- 现状：[`architecture.md`](../../design/architecture.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)、[`run/spec.md`](../../design/components/run/spec.md)、[`scheduler/spec.md`](../../design/components/scheduler/spec.md)、[`instance/spec.md`](../../design/components/instance/spec.md)、[`executor-http-v3.md`](../../design/contracts/executor-http-v3.md)
- UI 边界：[`agent-flow-ui` 架构](../../../../agent-flow-ui/docs/design/architecture.md)、[`CMP-bff`](../../../../agent-flow-ui/docs/design/components/bff/spec.md)
- 既有 MCP：[`review-verdict-mcp` 提案](../2026-11-18-review-verdict-mcp/proposal.md)、[`ui-integration-proposal.md`](../2026-11-18-review-verdict-mcp/ui-integration-proposal.md)
- 入口代码：[`main.ts`](../../../src/main.ts)、[`http-gateway/app.ts`](../../../src/components/http-gateway/app.ts)、[`run/commands.ts`](../../../src/components/run/commands.ts)、[`run/types.ts`](../../../src/components/run/types.ts)
- MCP 规范：`https://modelcontextprotocol.io/specification/2026-07-28`（工具、传输、鉴权、任务扩展、Skills/Events 扩展）

## 7 关联

- 开放问题：[`OQ-44`](../../plan/open-questions.md)。
- 既有 MCP 信号：`SCN-0302`、`docs/works/2026-11-18-review-verdict-mcp/`。
- UI 项目：`../agent-flow-ui`（跨项目只按 REST 契约交互；本仓库不修改其代码）。

## 8 确认记录与待拍板

2026-12-11 用户确认：

| 决策 | 结论 |
|---|---|
| 落点 | 编排层新增 `CMP-mcp-gateway` |
| 鉴权 | v1 暂不做鉴权，仅 localhost；**团队内部、单机/内网、单租户、可信使用者**前提接受；卫生措施见 proposal §0.1/§6.6 |
| v1 工具范围 | 只读 + 启动/观察/取消/续跑 + 工作流/专家/Skill 写入 + `run_decide`（人工门禁）；管理面后置 |
| 人工门禁 | `run_decide` 采用契约级门禁 + 审计 + UI 标识；v1 不引入 approvalToken；强保证后置 |
| 工具发现 | v1 扁平 13 工具，不做服务端 Query；渐进式披露交给宿主 ToolSearch；工具数 >20 再按域拆 server |

仍待拍板：

| 决策 | 选项 | 建议 |
|---|---|---|
| 协议版本 | 2026-07-28 单版本、兼容 2025-11-25 | 先 2026-07-28；旧客户端后置 |
| 传输 | Streamable HTTP、stdio、两者 | HTTP 为主；stdio 只做代理桥 |
| 依赖 | 官方 SDK v2、手写最小实现 | 先 spike 验证 SDK v2；不通过再手写 |
| 工作区 allowlist | 非空才启动 / 允许空 | 非空才启动 |