---
layer: works
module: global
status: active
updated: 2026-12-26
procedure: 2026-12-11-mcp-platform-service
level: P1
---

# 2026-12-26 重新审视：其他模块更新后的 MCP 模块任务

> 触发：2026-12-26 用户要求重新审视 MCP 模块任务。距 2026-12-11 初始提案已过 15 天，期间工作区、运行队列、提示词历史、触发器和预定义任务均有更新。
> 结论：**MCP 的落点与协议方案不变，但原提案的现状数字、运行状态机、工作区发现、组件名、迁移编号和幂等口径已过期，需要修订后再进入 P1 确认。**

## 1 现状快照（2026-12-26）

| 项 | 旧提案假设 | 当前事实 |
|---|---|---|
| 组件数 | 15 | **18**（新增 `CMP-client-workspace`、`CMP-trigger`、`CMP-predefined-task`） |
| 组件改名 | `CMP-run` | **`CMP-run-orchestrator`**（代码目录仍是 `src/components/run`） |
| 产品业务端点 | 67 | **93**（新增 API-62、API-63–70、API-71–87） |
| 表 | 21 | **27** |
| 迁移 | 0001–0002 | **0001–0006**；MCP 新迁移应为 `0007_mcp_gateway.sql`，不是 `0003` |
| 运行状态 | `created/running/waiting_confirm/waiting_resume/done` | 增加 **`queued`**；`run_conflict` 已移除 |
| 工作区 | 由 `instance` 反查路径 | **`CMP-client-workspace` 维护已登记工作区**（`workspace` 表，API-63–65） |
| 调度自动化 | 无 | **`CMP-trigger` / `CMP-predefined-task`**，API-71–87 |
| 运行列表 | `RunSummary` 无 `intentPreview` | 增加 **`intentPreview`**；`RunDetail.intentMarkdown`、节点提示词历史 API-62 |
| 图片预览 | 无 | API-69/70（原图字节），与 MCP v1 无直接关系 |
| 任务级 signal MCP | 已有 | 仍是 client 挂载的独立 server，不变 |

证据：当前 [`architecture.md`](../../design/architecture.md) §1/§3，[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) §4.1.1–§4.1.3，[`run-orchestrator/spec.md`](../../design/components/run-orchestrator/spec.md) §2/§4，[`client-workspace/spec.md`](../../design/components/client-workspace/spec.md)，[`trigger/spec.md`](../../design/components/trigger/spec.md)，[`predefined-task/spec.md`](../../design/components/predefined-task/spec.md)。

## 2 变更与影响

| 变更 | 对 MCP 的影响 | 需要的修改 |
|---|---|---|
| **运行队列**：新增 `queued`；同工作区多 run 排队；`run_conflict` 移除；`run_decide`/`run_resume` 可能返回 `queued` | `run_start` 不再返回 `run_conflict`；`run_get` 必须识别 `queued`；`run_list` 要支持 `clientId`/`workspacePath`/`sort=queue`；`nextAction=wait` | 修订工具输入/输出、错误映射、示例、验收；`run_start` 仍立即返回 `runId` |
| **工作区登记**：`CMP-client-workspace`（API-63–65），`Workspace {id, clientId, name, path}` | `harness_list` 不再从 `instance.listDispatchable` 推导可用路径；`run_start` 应优先使用已登记的 `workspaceId` | `harness_list` 返回 `workspaces[]`；`run_start` 接受 `workspaceId`（可保留 `workspacePath` 兼容）；allowlist 口径重定 |
| **触发器/预定义任务**：`CMP-trigger` + `CMP-predefined-task`，API-71–87，手动执行 API-86 | 这是新的调度能力，但 17 个端点不适合塞进 v1 的 13 个运行工具 | **v1 不纳入**；Phase 2 另建 `agentflow-schedule` MCP server（见 §4） |
| **组件/路径更名**：`CMP-run-orchestrator`、`run-orchestrator/spec.md` | 原提案的 `CMP-run`、`run/spec.md` 链接失效 | 全文改引用；代码目录 `src/components/run` 不变，仍可引用 |
| **提示词/提交内容**：`intentPreview`、`intentMarkdown`、API-62 | `run_list` 可返回 `intentPreview`；`run_get` 可返回摘要；提示词历史可作资源 | v1 在 `run_list`/`run_get` 加预览；API-62 提示词历史放到 Phase 2 资源；不塞进工具结果 |
| **图片预览**：API-69/70 | 与 MCP 调度无关；图片字节不适合工具结果 | 不纳入 v1；由 UI/HTTP 消费 |
| **`run.start` 无幂等键**：`R-008` 已按用户选择接受 | 原提案要求 `idempotencyKey` + `mcp_idempotency`，与现状冲突 | 标为待决 `D-12`：要么 v1 接受重复启动风险、去掉幂等键；要么只做 MCP 网关自己的幂等表（不改 `run.start`） |
| **迁移编号** | 原提案 `0003_mcp_gateway.sql` 已被工作区迁移占用 | 改为 `0007_mcp_gateway.sql`（当前最新 0006） |
| **组件总数** | 原提案按 15 个组件设计 | 当前 18 个；加入 `CMP-mcp-gateway` 为第 19 个，依赖需补 `client-workspace` |

## 3 对原提案的具体修订

| 原提案 | 修订后 |
|---|---|
| 15 个组件 / 67 个端点 / 21 张表 | 18 个组件 / 93 个端点 / 27 张表 / 6 个迁移 |
| `CMP-run` / `CMP-run` 依赖 | `CMP-run-orchestrator` |
| `run/spec.md` | `run-orchestrator/spec.md` |
| `workflow_run` 状态闭集无 `queued` | 增加 `queued`；`run_start`、`run_decide`、`run_resume` 都可能返回 `queued` |
| `run_start` 的 `run_conflict` 错误 | 删除；同工作区多次启动进入队列；`run_get` 返回 `queued` |
| 工作区来自 `instance.listDispatchable` | 来自 `CMP-client-workspace.list(clientId)`；`harness_list` 返回 `workspaces[]`（id/name/path） |
| `MCP_ALLOWED_WORKSPACE_ROOTS` 作为主要 allowlist | 优先使用**已登记 workspace**；`workspacePath` 仅作为兼容/受 allowlist 约束的 fallback |
| v1 必须带 `idempotencyKey` + `mcp_idempotency` | **待决 D-12**：当前 `run.start` 无幂等键（`R-008`）；默认建议对齐现状，MCP 网关不强行新增表/键 |
| `0003_mcp_gateway.sql` | `0007_mcp_gateway.sql`；v1 主要新增 `mcp_audit`（如 D-12 选 MCP 幂等，再加 `mcp_idempotency`） |
| 13 个工具 | 仍 13 个；`harness_list` 改为返回已登记工作区；不新增 `workspace_list`，避免本轮扩工具数 |

## 4 修订后的任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-MCP-01` | design | global | 初始现状盘点、协议调研、落点对比 | 完成（2026-12-11） |
| `T-MCP-02` | design | global | 初始目标架构、工具面、鉴权与数据边界 | 完成（2026-12-11） |
| `T-MCP-03` | design | global | 初始提案、评审与默认口径 | 完成（2026-12-11） |
| `T-MCP-04` | review | global | 初始设计自审（review.md） | 完成（2026-12-11） |
| `T-MCP-05` | review | global | P1 人工确认（原提案口径） | 待确认（被本次修订部分替代） |
| `T-MCP-06` | design | global | 确认后建 REQ/SCN 与实现工序 | 未开始 |
| `T-MCP-07` | design | global | **2026-12-26 重新审视其他模块更新** | 完成（2026-12-26） |
| `T-MCP-08` | design | global | **修订提案：队列/工作区/组件名/数字/迁移编号** | 完成（2026-12-26） |
| `T-MCP-09` | review | global | **裁决 D-12：`run_start` 幂等键是否保留** | 待确认 |
| `T-MCP-10` | design | global | **设计 Phase 2 `agentflow-schedule` server（触发器/预定义任务）** | 未开始 |
| `T-MCP-11` | change | run-orchestrator | 实现 MCP 工具与 `queued`/工作区语义对接 | 未开始（确认后） |
| `T-MCP-12` | verify | global | MCP 一致性、DSH 端到端、队列/工作区回归 | 未开始（确认后） |

## 5 修订后的 v1 工具语义（只列变化）

| 工具 | 变更 |
|---|---|
| `harness_list` | 返回 `id`、`name`、`enabled`、`health`、`clientId`，以及该 client 的已登记 `workspaces[]`（`workspaceId`、`name`、`path`）；不再用 `instance` 反推；永不返回 `clientToken` |
| `run_start` | 输入优先 `workspaceId`（可再用 `workspacePath` 兼容）；`workspaceId` 对应的 client 必须与 `harnessId` 的 client 一致；返回 `runId` 与 `state`（通常 `queued` 或 `running`）；不再有 `run_conflict` |
| `run_get` | 支持 `state=queued`；`nextAction` 增加 `wait`；`queued` 不返回队列位置或预计等待时间；`waiting_confirm` 仍返回确认点与 UI 深链 |
| `run_list` | 增加 `clientId?`、`workspacePath?`、`sort?: "created"|"queue"`；`sort=queue` 仅在指定 `clientId`+`workspacePath` 且 `states` 仅 `running`/`queued` 时使用；输出包含 `intentPreview` |
| `run_decide` / `run_resume` | 返回结果可能是 `queued`；不保证立刻派发；`run_resume` 仍只接受 `waiting_resume` |
| `run_cancel` | 只取消目标 run 的任务；同工作区其他 run 不受影响（现有行为，写入验收） |
| `workflow_*/expert_save/skill_save` | 不变 |

**仍不加入 v1**：`workspace_list` 独立工具（并入 `harness_list`）；workspace 文件/图片读取（API-66–70）；触发器/预定义任务（Phase 2 `agentflow-schedule`）；API-62 提示词历史（Phase 2 资源/工具）。

## 6 Phase 2：`agentflow-schedule`（草图）

和 13 个运行工具分开，因为触发器/预定义任务是另一类调度域，且 API 数量多（17 个）：

- 只读：`trigger_list`、`trigger_get`、`predefined_task_list`、`predefined_task_get`、`trigger_task_list`、`trigger_execution_list`。
- 执行：`trigger_task_execute`（手动执行，API-86；返回 `runId`）。
- 写入（再后）：`trigger_save`、`predefined_task_save`、`trigger_task_bind` / `set_enabled`；需要 `If-Match`/`expectedRevision`。
- 不把 17 个端点逐一搬成 17 个工具；先只读+手动执行，写入按需评估。
- 该 server 依赖 `CMP-trigger`、`CMP-predefined-task`、`CMP-workflow`、`CMP-harness`；与 `agentflow-platform` 共用 `CMP-mcp-gateway` 的协议/审计/错误映射，或作为同一进程的第二个虚拟 server；不新增数据所有权。

## 7 待决与下一步

| ID | 问题 | 建议 |
|---|---|---|
| `D-12` | `run_start` 幂等键 | 当前 `run.start` 无幂等键（`R-008`）。建议 MCP v1 对齐：不强制 `idempotencyKey`，不建 `mcp_idempotency`；工具描述提示重试前 `run_list` 查重；若纳入，需单独评估 MCP 网关幂等表 |
| `D-13` | 已登记 workspace 与 `MCP_ALLOWED_WORKSPACE_ROOTS` | `workspaceId` 为主；`workspacePath` 兼容路径必须额外通过 allowlist；不再从 instance 推导 |
| `D-14` | `agentflow-schedule` 范围 | Phase 2；先只读+手动执行，写入后置 |
| `D-15` | 迁移编号 `0007` | 在实现前确认没有并行迁移；只追加 |

**下一步**：P1 确认上述修订；确认后先建 REQ/SCN，再做实现任务。`CMP-mcp-gateway` 的核心方案不变：编排层、外部 agent、无鉴权 internal、13 工具、Streamable HTTP。

## 8 触发器/预定义任务为什么没有放入 v1

这不是能力上不能做，而是**v1 的范围选择**：

1. **v1 的验收目标是运行控制闭环**：发现工作流 → 选工作区 → 启动 → 轮询 → 取消/续跑/决策。触发器/预定义任务属于「时间自动化」另一个域，解决的是「何时自动启动」，不是「这次 run 怎么调度」。
2. **依赖与工具面**：这两个组件有 17 个端点、独立状态机、周期/时区/宏/绑定/修订/引用保护。把读、写、执行都塞进 v1，会把 13 个工具扩到 20+，也让 `CMP-mcp-gateway` 额外依赖两个新组件；运行控制与时间调度混在一个 server 里，边界不清。
3. **风险更高**：MCP 写触发器等于让外部 agent 创建「以后持续自动启动真实 run」的规则；需要单独的 scope、revision、绑定校验、引用保护与审计，不适合和 v1 的 run 工具一起首发。
4. **可以分阶段**：如果 v1 目标包含「让 DSH 按时间安排工作」，也不必并入 13 个运行工具；可以 **v1.5 单独开 `agentflow-schedule` server**，先给 5 个只读/手动执行工具：
   - `trigger_list/get`
   - `predefined_task_list/get`
   - `trigger_task_list`
   - `trigger_task_execute`（手动执行 API-86）
   - `trigger_execution_list`
   写入（触发器和预定义任务创建/更新、绑定/启停）再后置。
5. **当前没有「定时任务必须由 MCP 管」的验收证据**；先看 DSH 通过运行控制闭环是否已经解决主要需求，再决定是否值得把时间调度也开放给 agent。若你确认「定时自动调度」是 v1 目标，我就把 `agentflow-schedule` 的 5 个只读/执行工具提到 v1，但仍然独立 server。
