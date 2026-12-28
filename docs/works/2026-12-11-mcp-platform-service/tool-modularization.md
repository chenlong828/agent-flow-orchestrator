---
layer: works
module: global
status: active
updated: 2026-12-26
procedure: 2026-12-11-mcp-platform-service
level: P1
---

# 设计：MCP 工具拆分与渐进式发现

> 问题：MCP 组件会不会像 `http-gateway` 一样随着功能增多越来越大？是否应该做工具拆分，或直接实现工具发现机制？
> 结论：**要先把「协议内核」和「工具包」拆开；v1 就建这个接缝，但只装一个平台工具包。工具发现优先用宿主 ToolSearch；工具数增长时按域拆 server profile，不把 93 个 HTTP 端点逐一变成工具。服务端 Query / 通用 `tool_call` 只作为宿主无搜索能力时的兼容层。**

## 1 问题不是「现在 13 个太多」，而是增长路径

- `CMP-http-gateway` 已经是一个 93 端点、按资源分组的 L2 适配器；它继续加功能会越来越宽。
- 如果 MCP 也按同样方式演进：v1 加 run，v2 加 schedule，v3 加 workspace、admin，那么 `CMP-mcp-gateway` 会变成第二个大而全的网关——每个工具的 schema、handler、错误映射、scope 都堆在一个组件里。
- 仅靠「现在工具少，以后再说」不够；**工具面会增长**是已知变化轴，应该现在就把增长放在正确的接缝上，而不是等组件变大再拆。

## 2 结构：协议内核 + 工具包

```text
CMP-mcp-gateway（协议内核）
  ├── MCP 2026-07-28：server/discover、tools/list、tools/call、resources、错误/版本/headers
  ├── 鉴权/Origin/限流/审计/请求上下文
  ├── ToolRegistry：按 server profile 合并工具包
  └── 不依赖 workflow / run / schedule 等具体领域服务

Tool packs（按域的工具包）
  ├── platform 包：workflow_list/get/validate/save、expert_save、skill_save、
  │                harness_list、run_start/get/list/cancel/resume/decide
  ├── schedule 包（v2）：trigger/predefined_task/trigger_task/execute/executions
  ├── workspace 包（后置）：workspace 列表/准备工具的候选
  └── admin 包（后置，单独 profile / scope）
```

### 2.1 协议内核

- 只处理 MCP 协议与横切能力：`server/discover`、`tools/list`、`tools/call`、`resources/*`、`subscriptions/listen`（如实现）、请求 `_meta`/headers、错误码、分页/缓存字段、scope 过滤、审计、限流。
- 不 import 各领域 service；只依赖一个 `McpToolPack` 端口（由 `kernel` 或 MCP 组件定义）。
- `tools/call` 的路径永远是：协议解析 → 鉴权/scope → 查 registry → 调 pack handler → 结果/错误映射；内核里没有 `if (tool === "run_start")` 这种分支。
- 组合根 `main.ts` 按配置装配 pack；v1 只装 `platform` 包。

### 2.2 工具包

每个工具包是一组同域工具的清单与实现：

- 声明：`packId`、版本、所属 server profile、工具数组、每个工具的 `name/title/description/inputSchema/outputSchema/scopes/annotations`。
- 实现：每个工具一个 handler，只依赖本域公开契约；不直接读别的组件的表，不调用别的 pack。
- 生命周期：与网关同进程、静态注册；不需要运行时动态加载，也不需要独立部署。等某个包有独立生命周期/权限/部署需求时，再提升为独立组件或独立 profile。
- 边界：工具包不是业务组件；它是 L2 入站适配器。领域规则仍在领域组件；工具包只做 DTO 视图与调用编排。

**v1 的实现建议**：`CMP-mcp-gateway` 内部分为 `protocol/`、`registry/`、`packs/platform/`；`platform` 是唯一 pack。这样协议内核先稳定，v2 加 schedule 时只新增 pack，不改内核。暂不为了「将来」拆成多个独立组件；先保证协议内核不 import 领域、pack 之间不互调。

## 3 server profile：用「连接边界」做第一层渐进披露

MCP 2026-07-28 的 `tools/list` 没有 query 参数；但一个 client 可以连接多个 MCP server/endpoint。用 **server profile（同一网关进程、不同 URL/名称）** 控制每个连接看到的工具：

| profile | URL 示例 | 工具 | 谁连接 |
|---|---|---|---|
| `agentflow-platform`（v1） | `/mcp` | 13 个运行/编排工具 | 外部 DSH 的默认连接 |
| `agentflow-schedule`（v2） | `/mcp/schedule` | 5 个只读+手动执行工具 | 需要定时调度的 DSH |
| `agentflow-workspace`（后置） | `/mcp/workspace` | 工作区准备/读写的显式工具 | 需要 workspace 操作的 agent |
| `agentflow-admin`（后置） | `/mcp/admin` | 管理面（高权限、独立 scope） | 管理员 agent |

- 每个 profile 有自己的 `serverInfo.name`、`instructions`、工具集、scope 要求；`tools/list` 只返回该 profile 的工具。
- 不同 profile 可以同进程、同 `/mcp` 前缀的不同路径，也可以后续拆成独立进程；对 DSH 来说就是不同 server 配置。
- 这样可以避免「一个 server 挂 50 个工具」；而且 v2 的 schedule 只需新增 pack + profile，不改 v1 的 `tools/list`。
- 同一 profile 内仍控制规模：单 pack 建议 ≤10 个工具；单 profile 建议 ≤20–25 个工具；超过就按域再拆，不按 HTTP 端点拆。

## 4 工具发现：分三层，不把 Query 当第一选择

### 第 1 层：宿主 ToolSearch（首选）

DSH / Claude Code / 支持 `defer_loading` 的宿主已经有工具搜索/延迟加载；它们能在需要时再加载工具定义。服务端只需要：

- 工具名、`title`、`description` 写清「什么时候用」与业务名词；
- `${server/discover}.instructions` 每个 profile 一段「先看 workflow → harness → run」；
- 工具顺序稳定、`ttlMs`/`cacheScope` 正确，便于缓存；
- 不在服务端重复造一套 host 搜索。

### 第 2 层：server profile 拆分（第一层控制）

如 §3。这是**服务端能控制的主要手段**：每个 profile 只暴露一个域的少量工具。它不依赖任何客户端特殊能力。

### 第 3 层：服务端 catalog / Query（兼容层，不默认）

只有当目标宿主**没有**工具搜索、且一个 profile 仍然很大时，才考虑：

- `agentflow-catalog` 这个独立 profile：`tool_search(query)` 返回工具名/一句话/所属 profile；`tool_describe(name)` 返回完整 schema；
- 但 MCP 的 `tools/list` 不能因为一次查询而在同一连接上动态改变（规范要求工具集不按连接变化、不因其他请求副作用变化）；所以不要让 search 改 `tools/list`。
- 若要让「查到的工具」可直接调用，只能：
  1. 让客户端连接到对应 profile；或
  2. 在 catalog 里提供一个通用 `tool_call(name, args)` 兼容工具（由服务端校验/分发）。
- 通用 `tool_call` 会弱化协议层的 schema 校验与工具选择准确性；**不默认做**，只在宿主无 ToolSearch 且工具数 >30 的情况下作为可选兼容层。不要把 v1 的 13 个工具转成一个万能 `execute`。
- 可另加 **资源** `agentflow://catalog`（人/宿主可读的工具目录），但资源是 application-driven，不能替代模型可调用的工具。

## 5 拆分判据与任务边界

| 触发 | 动作 |
|---|---|
| 单个 pack 超过约 10 个工具 | 按域再拆 pack，不按 endpoint 拆 |
| 单个 profile 超过 20–25 个工具 | 新增/拆分 server profile |
| 某域需要不同 scope/信任级别 | 独立 profile；admin 永不与 run 混用 |
| 某域需要独立部署/版本/故障隔离 | 再拆独立进程/组件；v1 不需要 |
| 宿主不支持 tool search 且 profile 很大 | 评估 catalog 兼容层；先做只读 search/describe |
| 新功能只是多端点（如 trigger 17 个） | 新建 pack/profile，不给 gateway core 加 handler |

**v2 schedule 的落法**：新增 `schedule` pack + `agentflow-schedule` profile；协议内核、鉴权、错误映射、registry 不变。v1 的 `platform` 包不 import trigger/predefined-task。这样 v1/v2 功能区分就是「不同 pack/profile」，而不是「同一个 gateway 里加条件」。

## 6 验证与预算

- 架构测试：`CMP-mcp-gateway` 协议内核不 import 任何领域组件；pack 只依赖本域契约；pack 之间不互调；所有工具必须在 registry 中显式注册。
- 结构测试：每个 profile 的工具数、schema 总字节、描述长度、工具名唯一性、顺序稳定；超过阈值报警。
- 契约测试：`tools/list` 快照、scope 过滤、`server/discover`、`tools/call` 分发、未知工具、缓存字段。
- 评估：用 DSH/宿主 ToolSearch 做真实任务，观察工具选择准确率、工具定义 token、是否选错 profile；按结果调整 pack 边界。
- 预算：协议内核 code size 不应随领域工具线性增长；pack 各自独立预算（单 pack 源码+规格+测试 ≤ 120k token，沿用组件预算）。

## 7 本轮建议的决定

| ID | 决定 | 建议 |
|---|---|---|
| `D-16` | 是否在 v1 就做「协议内核 + tool pack」 | **是**；v1 只装 platform pack；不预建 schedule/workspace pack 代码 |
| `D-17` | profile 划分 | v1 单 profile `agentflow-platform`；v2 加 `agentflow-schedule`；admin 独立 |
| `D-18` | 服务端工具发现 | 先用宿主 ToolSearch；不默认做 Query；>30 且宿主无搜索才评估 catalog 兼容层 |

**一句话**：把「变宽」挡在工具包和 server profile 里，把协议内核保持薄；工具发现先交给宿主，服务端只做 profile 拆分与可搜索的描述。v1 建接缝，v2 只加 pack，不再往 gateway 里堆分支。
