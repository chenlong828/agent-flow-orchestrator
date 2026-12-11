---
layer: works
module: run
status: closed
updated: 2026-12-11
procedure: 2026-12-11-run-node-prompt-observability
level: P2
---

# 结果：启动诉求与节点历次提示词（后端）

## 1 结论

UI 提案的两个加法契约已在后端落地：

- `RunDetail.intentMarkdown`：直接取 `workflow_run.intent_markdown`，只在详情返回。
- `GET /api/v1/runs/{id}/nodes/{nodeId}/prompts`（`API-62`）：经 `SchedulerPromptRead.listTaskPrompts` 按 run 时间窗读 `task`，再用 `run_node` 当前 `task_id` 锚点归到 `visit`；同一 `visit` 可多条，`prompt` 为下发原文。

无数据库迁移、无新组件、无新依赖、无热路径变化。UI 可据此接 live；后端契约已冻结，命名如需调整需同步 UI 与规格。

## 2 变更清单

| 范围 | 变更 |
|---|---|
| `CMP-scheduler` | `TaskPromptView`、`SchedulerPromptRead.listTaskPrompts`；`store.listByInstanceNodeBetween` 时间窗只读查询；`SchedulerHandle` 组合新端口；入参校验 |
| `CMP-run` | `RunDetail.intentMarkdown`；`RunNodePromptState/View/List`；`listNodePrompts`（锚点归属、run 时间窗、空列表/404） |
| `CMP-http-gateway` | 路由 `GET .../nodes/{nodeId}/prompts`；OpenAPI 新增 1 path、2 schema、`RunDetail.intentMarkdown`；计数 68/69/51 |
| 文档 | 新增 `REQ-0008`、`SCN-0309`；更新 run/scheduler/http-gateway 规格、architecture、README、roadmap、场景索引 |
| 测试 | 新增 `run-prompts.test.ts`（4 条）；scheduler 端口 2 条、run 组件 1 条；OpenAPI 计数与结构断言 |
| UI | 本仓库不改 UI；交接即 UI 提案 §5 与 `SCN-0309` 的契约 |

## 3 验证结果

| 命令/检查 | 结果 |
|---|---|
| `bun run typecheck` | 通过 |
| `bun test --max-concurrency=1` | 493 pass / 1 skip / 0 fail（59 个文件） |
| `bun run docs:index` / `docs:check` | 21 个场景，索引最新 |
| `bun run quality:report` | 违规 0 条；工具健康 8/8 |
| dev 服务重启 | `start-dev.sh reload` 后 `/healthz` → `{"status":"ok","database":"up"}` |
| 运行时契约 | `/openapi.yaml` 含 `API-62`、`RunNodePromptList`、`RunDetail.intentMarkdown`；`x-api-count=68`、69 operation、51 path |
| 运行时路由 | `GET /api/v1/runs/<未知 uuid>/nodes/n1/prompts` → `404 run_not_found` |

场景测试：

| ID | 覆盖 |
|---|---|
| `TC-RUN-033` | 详情 `intentMarkdown` 与入参一致、列表不带；start/agent/end 各 1 条 prompt 原文；时间戳与字段形状 |
| `TC-RUN-034` | 确认点续跑同一 visit 两条，初始下发不丢失；第 2 条含 `[人工确认]` 与意见 |
| `TC-RUN-035` | 回退 `visit: [1,2]` + 新轮次 `[本次进入]`；同 instance 连续两次 run 隔离 |
| `TC-RUN-036` | `confirm`/未派发空列表；未知 run/图外节点 404；非法 nodeId 400；POST 404；查询前后状态不变 |

## 4 结论落点

| 内容 | 落点 |
|---|---|
| 需求 | [`REQ-0008`](../../requirements/REQ-0008-run-intent-and-node-prompts.md)，`delivered` |
| 场景 | [`SCN-0309`](../../design/scenarios/workflow-orchestration/workflow-execution/run-node-prompt-observability/scenario.md)，`verified` |
| 契约 | [`openapi.yaml`](../../../src/components/http-gateway/openapi.yaml)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) §4.1.1/§5.9 |
| 组件规格 | [`run/spec.md`](../../design/components/run/spec.md) §3/§4.10/§6、[`scheduler/spec.md`](../../design/components/scheduler/spec.md) §3/§4.7/§6 |
| 设计 | [`design.md`](design.md) |
| 评审 | [`review.md`](review.md)，blocker 0 / decision 4（已落测试）/ hold 4 |
| 排期 | [`roadmap.md`](../../plan/roadmap.md) 在办工序 |

## 5 偏差与待办

- **P2 合并门**：设计、实现与验证已完成，2026-12-11 经人工确认后提交。
- 端点命名、`API-62` 编号沿用提案默认值；后端评审如改名，需同步本文件、规格与 UI `REQ-0037`。
- `task` 未加 `run_id`/`visit`：当前依赖「同工作区串行 run」；若未来允许同一 instance 并发 run，时间窗方案失效，需另立工序改持久化列（见 `H-01`）。
- 端点未提供分页/过滤/下载；若实际出现超多轮节点或大 prompt，再评估（见 `H-02`）。
- UI 侧「专家」Tab、Skill 面板与懒加载不在本仓库；本工序只交付契约与后端读口。
