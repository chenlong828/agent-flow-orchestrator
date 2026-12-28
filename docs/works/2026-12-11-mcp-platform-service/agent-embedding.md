---
layer: works
module: global
status: active
updated: 2026-12-26
procedure: 2026-12-11-mcp-platform-service
level: P1
---

# 评估：编排层内置 DSH agent（operator / executor）是否合适

> 问题：能否在 `agent-flow-orchaster` 这一层「类似 client」整合一个 DSH agent，把平台 MCP 直接导入给它，用来远程启动任务、准备额外工作区、完成交付与任务执行？
> 结论：**「编排层内置一个 operator agent」可行，但应作为独立进程/组件的 MCP client，不应塞进 orchestrator 的控制面进程，也不应把「执行节点」和「MCP 调度」混成同一个角色。** 如果 DSH 是来执行工作流节点的，它应当像 `agent-flow-client` 一样做执行面 client（走 executor-http-v3），而不是在 orchestrator 里用 MCP 启动任务。

## 1 先分清三种角色

| 角色 | 做什么 | 应该在哪 | 用什么协议 |
|---|---|---|---|
| **外部/内置 operator agent**（DSH） | 理解目标、选工作流、准备工作区、启动 run、观察、决策、读产物 | 独立进程/独立主机；可与 orchestrator 同机部署 | **MCP client** → `CMP-mcp-gateway` |
| **平台 MCP server** | 把 MCP 调用翻译为领域契约、审计/限流 | 编排层（已定的 `CMP-mcp-gateway`） | MCP server |
| **执行面 client**（`agent-flow-client`，内部用 DSH） | 领取节点任务、在 workspace 中跑 DSH/ACP、回传 session/结果/归档 | 独立 client 进程；注册 Harness 和 Instance | **executor-http-v3**，不是 MCP |
| **任务级 signal MCP**（现有） | 节点执行中回传 verdict/confirmation | client 挂载的 stdio sidecar | 现有 stdio MCP |

**关键区分**：operator agent 是「调度者」；client 是「执行者」。把 DSH 放进 orchestrator 当 operator，不能同时让它变成执行同一个 run 的 client，否则会出现「它启动 run → run 又派回给它 → 它再启动 run」的循环，权限和观测也无法分清。

## 2 建议的拓扑

```text
外部 DSH / 其他 agent（operator）
        │  MCP 2026-07-28
        ▼
CMP-mcp-gateway（编排层，控制面）
        │  领域契约
        ▼
CMP-run-orchestrator / CMP-scheduler
        │  executor-http-v3
        ▼
agent-flow-client（执行面，内部用 DSH + ACP）
        │  workspace / task-space / session
        ▼
  工作区与执行结果

可选：内置 operator DSH（独立进程/同机 sidecar，MCP client）
        └────────────── MCP ──────────────> CMP-mcp-gateway
```

- 「内置 operator agent」如果要做，应该是一个**独立进程**：可以有独立配置、`DSH_HOME`、模型凭据、日志、actor 身份、资源限制；不在 orchestrator 的 Bun 进程内。
- 它和外部 DSH **没有本质区别**，都是 `CMP-mcp-gateway` 的 MCP client；区别只是由谁托管、部署在哪里。这样平台 MCP 只有一个实现、一个契约、一套审计。
- 如果只是想让外部 DSH 能「远程启动任务」，不需要在 orchestrator 内置 agent：让 DSH 作为外部 MCP client 连接即可（但需要先解决远程访问的鉴权/TLS，见 §5）。
- 「类似 client」如果指的是**执行面**：应当在 `agent-flow-client` 方向做（或新增一个 DSH-based client），注册为 Harness，通过 `executor-http-v3` 领任务；不是放在 orchestrator 里。

## 3 为什么不要塞进 orchestrator 进程

| 原因 | 说明 |
|---|---|
| 控制面确定性 | orchestrator 现在是确定性的编排/队列/事务；LLM agent 的循环、超时、工具错误、模型漂移不应进入同一个进程。 |
| 故障隔离 | agent 崩溃、模型限流、工具循环、上下文爆炸不能拖垮 run 调度、HTTP/MCP 入口、队列与数据库事务。 |
| 凭据与 DSH 隔离 | DSH 需要模型端点/密钥、`DSH_HOME`、session 日志；client 已经为此做了独立进程与独立 home（见客户端的 `CMP-runtime`）。orchestrator 不应持有这些。 |
| 数据所有权 | agent 的会话、上下文、计划、临时文件不属于编排领域；由 operator 进程自己拥有。orchestrator 只记录它发起的 run 与 actor。 |
| 发布与版本 | DSH/模型/提示词变化不该要求 orchestrator 发版；operator 应独立升级、可降级、可关闭。 |
| 安全/审计 | 现行 MCP v1 是内部无鉴权、仅 localhost；如果 agent 在同一个服务里，等于给了一个隐式高权限内环。独立进程至少要显式配置 URL/actor/scope，审计更清楚。 |
| 递归与权限 | operator 启动 run，若同一 DSH 又作为 client 执行该 run，容易递归/重复启动；operator 与 executor 必须是不同身份、不同 clientId/instance、不同权限。 |
| 可测试性 | 外部 MCP client（DSH + Inspector）能直接验证平台协议；内置 agent 不是 MCP 一致性测试的必要部分。 |

**结论**：不是「在 orchestrator 里加一个 agent」，而是「在 orchestrator 旁边放一个 operator agent 进程（可选），它像 DSH 一样用 MCP」。如果目标是执行节点，那就加一个 client/harness，不是 MCP agent。

## 4 工作区准备与远程执行

- **远程启动 run**：MCP 是控制面；外部 DSH 能启动 run，前提是目标 Harness/client 在线、workspace 已登记、run 队列可用。MCP 不会把任务「直接跑在 orchestrator 机器上」；执行仍在 client/harness。
- **远程准备 workspace**：目前平台 MCP v1 只暴露已登记工作区（`harness_list` 的 `workspaces[]`），没有文件写工具；`API-66`–`API-68` 是 client 工作区文件面（列目录、读文本、建一级目录），有 capability 门禁且 client 端可以关闭，当前没有发布给 MCP。
  - 如果 operator 与目标 workspace 在同一台机器：它可以用自己的本地文件/shell 工具准备，这是 DSH 自身能力，不属于平台 MCP。
  - 如果 workspace 在远程 client 机器：必须走 `CMP-client-workspace` 的显式 API，设计成独立 MCP 工具或独立 workspace server，带 scope、allowlist、审计、只读优先；不能把 DSH 的本地文件能力当成远程能力。
  - 建目录/写文件是高爆炸半径操作（现有 `R-007` 已接受 client 任意路径面风险）；不要直接开放「任意 shell/任意路径」给 operator。建议后续先做 `workspace_list` / `workspace_create_directory`（若确需）并单独评审。
- **远程访问本身**：当前提案的 MCP v1 无鉴权、仅 `127.0.0.1`。如果 DSH 在另一台机器，必须先有 TLS/反向代理 + token/OAuth + 网络边界；这与「是否内置 agent」无关，不能靠内置解决。

## 5 如果要立项，怎么切

| 方案 | 定位 | 结论 |
|---|---|---|
| A. 内置 operator DSH（独立进程/同机 sidecar） | 复用 DSH 的规划/文件/工具能力，经 MCP 调平台 | **可考虑**；可作为独立组件/项目，不放进 `CMP-mcp-gateway` 或 orchestrator 进程；需要模型凭据、actor、日志、循环/预算/取消限制 |
| B. DSH 作为执行面 client | 在 workspace 中执行节点任务 | **应走现有 client / executor-http-v3**；注册 Harness，单独 `clientId`，不复用 operator 身份 |
| C. orchestrator 进程内直接嵌入 agent | 同一个 Bun 进程里跑 DSH | **不推荐**：控制面/执行面/运行时/凭据/故障域全混在一起 |
| D. 外部 DSH + 平台 MCP | 用户/团队自己的 DSH 连接 orchestrator | **当前推荐的主路径**；远程化时补鉴权/TLS |

如果 A 要做，建议新开工序（不是当前 MCP v1 的子任务）：
- `CMP-operator-agent`（或独立项目）作为 MCP client；不拥有平台业务数据；有自己的预算、超时、取消、日志、actor。
- 它调用 `agentflow-platform` 的 read/run 工具；是否需要 `run_decide` 要单独给 scope（默认不给）。
- 不与 `agent-flow-client` 共用 `clientId`/token/`DSH_HOME`/workspace；如需要执行节点，另起 B 方案。
- 先做只读+run_start/run_get，验证「DSH 作为 operator」的闭环；再做 workspace prep 的显式工具。

## 6 对当前 MCP v1 的影响

- 当前 13 个工具、`CMP-mcp-gateway`、外部 agent 为主的设计**不变**；内置 operator 不是 v1 的前置条件。
- 如果确定要做内置 operator，建议作为 **独立组件/独立工序**；不要把它塞进 `CMP-mcp-gateway` 的职责，也不要让它改变 v1 的 MCP 契约。
- 如果「远程」指跨机器，先补 MCP 远程权限（TLS/token 或 OAuth）与 workspace prep 工具；这两项都不在 v1 已定范围。
