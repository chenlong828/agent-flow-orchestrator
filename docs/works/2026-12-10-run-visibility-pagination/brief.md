---
layer: works
module: run
status: closed
updated: 2026-12-10
procedure: 2026-12-10-run-visibility-pagination
level: P2
---

# 工序：运行列表隐藏与分页

## 1 背景

用户 2026-12-10 提供「运行实例」页面截图：列表已有 15 条运行，全部是「单一任务处理流程 r4」的完成/demo 记录。用户要求：

1. 流程列表页面支持隐藏（执行完了、demo 测试的，加隐藏标记后可以不显示）；
2. 支持翻页（后端提供分页契约；UI 是否接入由 UI 的 `OQ-9` 裁定，未裁定前 UI 仍取 200 条）；
3. 完成后提交给 UI 的 handoff 资料。

当前后端事实（已核对）：

- `GET /api/v1/runs` 已返回 `{items,total,limit,offset}`，`limit` 默认 50、上限 200，排序 `created_at desc, id desc`，支持 `workflowId` 与单值 `state`。
- UI `assets/js/pages/instances.js` 固定 `runs.list({ limit: 200 })` 一次拉全量，页面内按状态分组计数；没有翻页器。
- UI 工作流列表已按 `limit=20&offset=...` 接分页，可作为参考基线；运行实例页的服务端分页仍受 UI `OQ-9` 未裁定约束，本轮不把 UI 分页实现作为验收项。
- 后端没有运行级 `hidden` 字段，也没有批量可见性写入口；`state` 只能传一个值，无法表达「进行中 = created + running」。

需求卡见 [`REQ-0007`](../../requirements/REQ-0007-run-visibility-and-pagination.md)。

## 2 范围

| 做 | 不做 |
|---|---|
| 运行表新增 `hidden` 字段与迁移 | 删除运行或产物；自动清理规则 |
| `GET /runs` 增加隐藏过滤与可重复 `state` | 新增统计/计数端点 |
| 新增批量设置可见性端点（隐藏/取消隐藏） | 单条专用端点、按用户隔离 |
| `RunSummary`/`RunDetail` 返回 `hidden` | 改运行状态机、确认、续跑、取消、归档 |
| OpenAPI、HTTP 规格、run 规格、场景、测试 | 新增依赖、改 UI 代码 |
| 给 UI 的隐藏 handoff + 分页候选方案 | UI 分页器实现（`OQ-9` 未裁定） |

## 3 定级

**P2**：运行表增加持久化字段（迁移）、产品 REST 契约兼容扩展、跨 `CMP-run` / `CMP-http-gateway` 两个组件；不改模块切分、数据所有权、分层依赖或热路径资源语义。

设计见 [`design.md`](design.md)，评审见 [`review.md`](review.md)。

## 4 验收标准

1. 默认列表只返回 `hidden = false` 的运行；未隐藏任何记录时结果与当前一致。
2. `hidden=true` 只返回已隐藏；`hidden=all` 返回两者；响应项带布尔 `hidden`，详情同样带 `hidden`。
3. 批量接口可一次隐藏/取消隐藏 1–200 条 `done` 运行；重复调用幂等；隐藏未结束运行返回 `409 invalid_state`（`details.reason=run_not_done`），不写入任何行。
4. `state` 可重复传入并取并集；分页 `total` 与筛选一致，`offset` 越界返回空页但 `total` 不变。
5. 未知 runId 返回 `404 not_found`；非法 `hidden`/`state`/`runIds` 返回 `400 validation_error`。
6. 隐藏不改变 `state`、`outcome`、`archive_state`、节点、会话日志与归档；隐藏运行仍可按 ID 查看详情。
7. OpenAPI、HTTP 规格、run 规格与实现一致；`bun run typecheck`、`bun test --max-concurrency=1`、`bun run docs:check`、`bun run quality:report` 通过。
8. 交付 [`ui-handoff.md`](ui-handoff.md)：隐藏交互为当前实现口径；服务端分页章节标注为 `OQ-9` 裁定后的候选方案，不声明 UI 已实现。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-RVP-01` | design | global | REQ、场景、P2 影响规格、接口形状 | 完成（2026-12-10） |
| `T-RVP-02` | change | run | 迁移 `hidden`；类型、存储、查询、批量可见性写入 | 完成（2026-12-10） |
| `T-RVP-03` | change | http-gateway | `GET /runs` 过滤、`PATCH /runs`、校验、OpenAPI、规格 | 完成（2026-12-10） |
| `T-RVP-04` | verify | run/http-gateway | schema、OpenAPI、字段白名单、`TC-RUN-025`～`028` | 完成（2026-12-10） |
| `T-RVP-05` | docs | global | 场景转 `verified`、UI handoff、review、result | 完成（2026-12-10） |
| `T-RVP-06` | close | global | 全量检查、服务重启验证、收口 | 完成（2026-12-10） |

## 6 装载清单

- `docs/requirements/REQ-0007-run-visibility-and-pagination.md`
- `docs/works/2026-12-10-run-visibility-pagination/design.md`
- `docs/design/components/run/spec.md`
- `docs/design/components/http-gateway/spec.md`
- `src/components/run/{types.ts,store-types.ts,store-run-read.ts,store-run-write.ts,queries.ts,commands.ts,service.ts}`
- `src/components/http-gateway/{routes/run.ts,fields.ts,openapi.yaml}`
- `db/migrations/0002_run_hidden.sql`
- `tests/components/http-gateway/`、`tests/db/schema.test.ts`

## 7 关联

- 需求：[`REQ-0007`](../../requirements/REQ-0007-run-visibility-and-pagination.md)
- 设计：[`design.md`](design.md)
- 场景：`SCN-0308` 运行列表可见性与分页
- UI 交接：[`ui-handoff.md`](ui-handoff.md)
- 既有分页提案：`agent-flow-ui/docs/works/2026-11-12-list-pagination-proposal/proposal.md`（推荐方案 A：服务端分页 + 统一分页器）
