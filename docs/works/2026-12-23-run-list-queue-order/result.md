---
layer: works
module: global
status: closed
updated: 2026-12-23
procedure: 2026-12-23-run-list-queue-order
level: P2
---

# 结果：运行列表按工作区过滤与运行队列顺序

## 1 需求

- [`REQ-0014`](../../requirements/REQ-0014-run-list-workspace-filter-and-queue-order.md)：为 UI 工作区运行队列页提供精确过滤与真实执行顺序。
- 上游 UI：[`REQ-0045`](../../../../agent-flow-ui/docs/requirements/REQ-0045-workspace-run-queue-page.md) 与 [`2026-12-23-workspace-run-queue/proposal.md`](../../../../agent-flow-ui/docs/works/2026-12-23-workspace-run-queue/proposal.md)；用户 2026-12-23 确认需要排序列表和取消，范围是 `running + queued`。

## 2 交付内容

| 范围 | 结果 |
|---|---|
| 过滤 | `GET /api/v1/runs` 新增可选 `clientId`、`workspacePath`；与既有过滤/分页 AND 叠加；路径复用启动规则规范化 |
| 真实顺序 | 新增 `sort=queue`；`running` 置顶，`queued` 按已答复 → 当前延续 → 就绪 FIFO；与运行选择器 `chooseRun` 一致 |
| 校验 | `sort=queue` 必须同时提供两个过滤且 `state` 非空、只含 `running`/`queued`；非法输入 400 并带字段 |
| 兼容 | 默认 `created_at desc` 不变；无新端点、无 DTO 字段、无迁移；旧客户端不传新参数不受影响 |
| 取消 | 不新增接口；排序列表中的 queued/running 目标沿用 `POST /runs/{id}/cancel`，只影响目标 |
| 规格 | `http-gateway/spec.md`、`run-orchestrator/spec.md`、OpenAPI API-44 同步；新增 `SCN-0316` |
| UI 交接 | [`ui-handoff.md`](ui-handoff.md)：给出 running+queued 查询、顺序展示、取消与 UI 需同步修订的 `REQ-0045`/`SCN-0031` |

## 3 验证

- 新场景 [`SCN-0316`](../../design/scenarios/workflow-orchestration/workflow-execution/run-list-workspace-filter-and-queue-order/scenario.md)：3 正 1 反 `TC-RUN-050`～`TC-RUN-053` 通过。
- OpenAPI 参数断言通过。
- `bun run check`：543 pass / 1 skip / 0 fail（64 个文件，5548 expect）；`docs:check` 通过（本工序提交树 26 个场景）。
- `bun run quality:report`：违规 0 条、工具健康 8/8。
- 本机 dev 环境：`/healthz` 200（database=up）；`/openapi.yaml` 已含 `clientId`/`workspacePath`/`sort`；非法 `sort=queue` 返回 400。
- 评审：[`review.md`](review.md)，blocker 0 / decision 2 / hold 1。

## 4 偏差与待办

- UI 侧原有 `REQ-0045`/`SCN-0031` 仍写着 queued-only 与「不展示队列顺序」；本次后端按用户确认改为 `running + queued` 与真实顺序，UI 仓库需同步修订需求、场景和队列页请求参数。本仓库未修改 UI 代码。
- 不新增位置字段：UI 若展示数字，需按返回顺序（含 `offset`）计算；running 是否单独标为「正在执行」由 UI 决定。
- 合并 running+queued 后的排序列表可同时取消两类目标；批量勾选是否包含 running 行由 UI/产品交互决定，后端接口均支持。
