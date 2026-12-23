---
layer: works
module: global
status: closed
updated: 2026-12-23
procedure: 2026-12-23-run-list-queue-order
level: P2
---

# P2 评审：运行列表按工作区过滤与运行队列顺序

> 评审对象：本次 diff、[`design.md`](design.md)、[`SCN-0316`](../../design/scenarios/workflow-orchestration/workflow-execution/run-list-workspace-filter-and-queue-order/scenario.md) 与 [`REQ-0014`](../../requirements/REQ-0014-run-list-workspace-filter-and-queue-order.md)。用户 2026-12-23 已确认排序口径、列表范围和取消要求。

## 1 结论

**通过**。blocker 0；decision 2 已落契约、规格与测试；hold 1 转 UI 项目。后端能力与 UI 交接完成。

## 2 Blocker

无。

## 3 Decision now

| ID | 决策 | 备选与否决理由 | 落点 |
|---|---|---|---|
| `D-01` | `API-44` 采用 `clientId` + `workspacePath` 过滤；`sort=queue` 仅在这两个过滤都存在且 `state` 非空、只含 `running`/`queued` 时可用；running 置顶，queued 按已答复 → 当前延续 → FIFO | 不传过滤无法定义单一工作区队列；允许其他状态或跨工作区会给出误导的顺序；新增端点会重复列表契约 | `run-orchestrator/spec.md` §3、`http-gateway/spec.md` §4.1.1、`openapi.yaml` API-44；`TC-RUN-050`/`051` |
| `D-02` | 不新增 `queuePosition` 或 `workspacePath` DTO 字段；UI 按返回顺序（含 offset）推导展示位置；取消沿用既有 `POST /runs/{id}/cancel` | 新增字段扩大公共 DTO，且真实顺序随答复/结算变化；取消已支持 running/queued 目标 | `run-orchestrator/spec.md` §3；`ui-handoff.md`；`TC-RUN-051`/`052` |

## 4 Verified sound

| 检查 | 证据 | 结果 |
|---|---|---|
| 契约与实现 | `routes/run.ts` 解析新参数；`queries.ts` 校验并透传；`store-run-read.ts` 参数化过滤与排序；既有默认排序不变 | 通过 |
| 过滤 | `TC-RUN-050` 覆盖 client/workspace 组合、单条件、同路径不同 client 隔离、尾斜杠规范化与 `total` | 通过 |
| 真实顺序 | `TC-RUN-051` 覆盖 running 置顶、已答复优先、当前延续优先、就绪 FIFO；与工作区选择规则一致 | 通过 |
| 取消 | `TC-RUN-052` 覆盖从排序列表取消 queued/running 只影响目标，剩余顺序保持并自动推进 | 通过 |
| 错误与兼容 | `TC-RUN-053` 覆盖非法 clientId、非绝对路径、`sort=queue` 缺过滤/非法状态、非法 sort；缺省参数行为不变；OpenAPI 参数断言通过 | 通过 |
| 全量回归 | `bun run check`：543 pass / 1 skip / 0 fail（64 个文件，5548 expect）；`docs:check` 通过（本工序提交树 26 个场景） | 通过 |
| 代码健康 | `bun run quality:report`：违规 0 条、工具健康 8/8；为保持 `createRunReads` 函数行数，分页列表查询抽为独立函数 | 通过 |
| 本机 dev 环境 | `/healthz` 200（database=up）；`/openapi.yaml` 已含 `clientId`/`workspacePath`/`sort`；非法 `sort=queue` 请求返回 400 | 通过 |
| 回滚 | 全为可选参数与默认排序；回滚代码即可停用新参数，不改数据、不迁移；UI 回滚到 queued-only 不影响调度与取消 | 通过 |

## 5 Hold

| ID | 事项 | 不阻塞理由 | 去向 |
|---|---|---|---|
| `H-01` | UI 侧 `REQ-0045` / `SCN-0031` 从 queued-only、不展示顺序更新为 `running + queued`、真实顺序与取消；队列页实现 | UI 是独立仓库；后端接口已可用，UI 交接已产出 | [`ui-handoff.md`](ui-handoff.md)；`agent-flow-ui` 工序 |
