---
layer: works
module: run
status: closed
updated: 2026-12-10
procedure: 2026-12-10-run-visibility-pagination
level: P2
---

# 结果：运行列表隐藏与分页（后端能力）

## 1 结论

运行列表已支持持久化隐藏与批量隐藏/取消隐藏，列表查询支持隐藏过滤、可重复 `state` 与既有 `limit/offset` 分页；`RunSummary`/`RunDetail` 返回 `hidden`。

UI 侧已按 `REQ-0036` 接入可见性（单条/批量隐藏、显示已隐藏、详情标签）；**服务端分页没有在 UI 实现**，因为 UI 的 `OQ-9` 尚未裁定、roadmap 明确「裁定前不新增分页代码」。因此本工序交付的是后端分页契约与隐藏功能；UI 分页器、翻页后的 Tab 计数、页码恢复属于 `OQ-9` 裁定后的独立工作，handoff 中的分页章节已改为候选方案说明。

隐藏只影响默认列表可见性：不删除运行、节点、日志或归档，不改变状态机、实例占用与归档流程；隐藏运行仍可按 `runId` 直接访问。

## 2 变更清单

| 范围 | 变更 |
|---|---|
| 数据库 | 新增迁移 `0002_run_hidden.sql`：`workflow_run.hidden` 非空默认 `false`；`(hidden, created_at desc, id desc)` 索引 |
| `CMP-run` | `RunSummary.hidden`；`RunQuery.states[]` + `hidden`；`RunVisibilityPatch/Result`；`setVisibility` 批量写入；`list` 默认 `hidden=visible`；`listRuns` 支持多状态与可见性过滤 |
| `CMP-http-gateway` | `API-44` 新增 `hidden` 参数与可重复 `state`；新增 `API-61` `PATCH /runs`；`RUN_VISIBILITY_FIELDS` 白名单；OpenAPI 新增 2 个 schema 与 1 个 operation |
| 契约与文档 | `run/spec.md`、`http-gateway/spec.md`、`architecture.md`、`README.md`、`skill/spec.md` 计数与迁移描述；新增 `SCN-0308` |
| 需求 | 新增 [`REQ-0007`](../../requirements/REQ-0007-run-visibility-and-pagination.md)，`delivered` |
| 测试 | 新增 `tests/components/http-gateway/run-visibility.test.ts`；schema、OpenAPI 计数、字段白名单与平台迁移测试同步 |
| UI | 本仓库不改 UI；可见性已由 UI `REQ-0036` 接入；服务端分页未实现，待 UI `OQ-9` 裁定。交接见 [`ui-handoff.md`](ui-handoff.md) |

无新增组件、无分层依赖变化、无新第三方依赖。

## 3 验证结果

| 命令/检查 | 结果 |
|---|---|
| `bun run typecheck` | 通过 |
| `bun test --max-concurrency=1`（`bun run check` 内） | 479 pass / 1 skip / 0 fail（480 个测试，58 个文件） |
| `bun run docs:index` | 已生成 20 个场景 |
| `bun run docs:check` | 场景索引已是最新：20 个场景 |
| `bun run quality:report` | 违规 0 条；工具健康 8/8 |
| 本地服务重启 | `./scripts/start-dev.sh reload` 后 `/healthz` → `{"status":"ok","database":"up"}`；启动日志显示 `已应用迁移：0002_run_hidden.sql` |
| 运行时契约 | `GET /openapi.yaml`：`x-api-count=67`、68 个 operation、50 个 path，含 `patchRunVisibility` 与 `hidden` 参数 |
| 实测列表 | `GET /api/v1/runs?hidden=all&limit=1` → `200 {"items":[],"total":0,"limit":1,"offset":0}`（dev 库当前无运行） |

场景测试：

| ID | 覆盖 |
|---|---|
| `TC-RUN-029` | 默认列表排除隐藏；`hidden=true/all` 查看；详情仍可访问 |
| `TC-RUN-030` | 批量隐藏/取消隐藏幂等，`updated` 只统计实际变化 |
| `TC-RUN-031` | `state` 并集、分页 `total/offset`、越界与隐藏叠加 |
| `TC-RUN-032` | 隐藏未结束运行 409 且整批不写；未知 run 404；非法参数 400 |

## 4 结论落点

| 内容 | 落点 |
|---|---|
| 需求 | [`REQ-0007`](../../requirements/REQ-0007-run-visibility-and-pagination.md)，`delivered` |
| 场景 | [`SCN-0308`](../../design/scenarios/workflow-orchestration/workflow-execution/run-list-visibility-and-pagination/scenario.md)，`verified` |
| 契约 | [`openapi.yaml`](../../../src/components/http-gateway/openapi.yaml)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) §4.1.1/§5.9 |
| 组件规格 | [`run/spec.md`](../../design/components/run/spec.md) §2/§3/§4/§6 |
| 设计 | [`design.md`](design.md) |
| 评审 | [`review.md`](review.md)，blocker 0 / decision 3（已落测试）/ hold 3 |
| UI 交接 | [`ui-handoff.md`](ui-handoff.md) |
| 排期 | [`roadmap.md`](../../plan/roadmap.md) 在办工序 |

## 5 偏差与待办

- 已按 P2 合并门确认提交；建议 commit message：`feat(run): 运行列表隐藏与分页（REQ-0007, SCN-0308）`。
- **UI 服务端分页未实现**：`agent-flow-ui` 的 `OQ-9`（5 个 live 列表分页统一方案）未裁定，roadmap 明确「裁定前不新增分页代码」。当前 UI 仍固定 `limit=200`，Tab 计数只覆盖已加载集合；handoff 的分页章节已标注为「`OQ-9` 裁定后的候选方案」，不是本轮验收项。
- 本后端已具备 `limit/offset/total` 与可重复 `state`；`OQ-9` 裁定后 UI 只需按 handoff §4.3 接入，不需要再改后端契约。
- 按用户裁决，未做自动隐藏规则、按用户隔离与统计端点；UI 用 5 个并行 `limit=1` 请求取 Tab 计数。
- `default_timeout_ms` 等本机配置未改；dev 库当前无运行，隐藏字段的端到端 UI 效果需 UI 接入后用真实/种子运行验证。
- 质量报告中的「单文件函数数量 29」「路由方法分支 16」等为仅报告项，不计违规；未在本工序做无关重构。
