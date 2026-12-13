---
layer: works
module: run
status: closed
updated: 2026-12-13
procedure: 2026-12-13-confirm-revisit-fix
level: P2
---

# 评审与裁决：确认节点重入与推进失败收敛

## 1 结论

**通过**。无 blocker；两条 decision 已落文档与 pinning test；三条 hold 已转出并写明不阻塞理由。

## 2 Blocker

无。

## 3 Decision now

| ID | 决定 | 备选与否决理由 | 落点 |
|---|---|---|---|
| `D-01` | 结果已接受后的服务端推进失败不回滚结果、不返回 4xx：run 记 `failed(advance_failed)`，`P-02` 仍返回 `200 {accepted:true}` | 返回新状态码/字段 `settled_but_advance_failed` 需要 client 升级并改响应 DTO，而 `accepted` 已表达"已结算、停止重报" | `executor-http-v3` §4.2 第 10 条；`run/spec.md` §4.6；pinning test `TC-RUN-002` |
| `D-02` | 保留驳回时沿路径预建节点行的策略，在确认节点重入时把 `queued` 推进为 `waiting_confirm` | 改预建策略会丢 `enter_reason`/`visit` 顺序，UI"被回退重跑"提示与轮次展示需另造推断 | `run/spec.md` §4.3；pinning test `TC-RUN-011` |

## 4 Verified sound

| ID | 查了什么 / 怎么查 | 结果 |
|---|---|---|
| `V-01` | 复现测试在修复前变红：`reportTask` 返回 400、`run=running`、`confirm visit=2 queued` | 与事故报告 §4 输出一致，缺陷可复现 |
| `V-02` | 修复后同一用例转绿：`confirm visit=2 waiting_confirm`、`pass` 后到 `end`；`autoConfirm` 复跑同样收敛 | `TC-RUN-010`/`TC-RUN-011` 通过 |
| `V-03` | 全量测试与类型检查 | `typecheck` 通过；`bun test --max-concurrency=1` 494 pass / 1 skip / 0 fail（59 文件） |
| `V-04` | `quality:report` | HARD 违规 0 条；工具健康 8/8。`quality:gate` 仍因 7 项存量 WARN（`run/types.ts` 导出数、`workflow_run` 列宽等，本 diff 未触及）退出 1，与本次改动无关 |
| `V-05` | 契约与文档核对 | `P-02` 响应形状/状态码未变；无 schema、迁移、依赖变化；场景索引 `docs:check` 最新 |
| `V-06` | dev 服务 | 文件监听器已 reload orchaster；`/healthz` 200、`/openapi.yaml` 200 |

## 5 Hold

| ID | 内容 | 不阻塞理由 / 去向 |
|---|---|---|
| `H-01` | hundsun-demo 上卡住的运行 `01a26d55-…` 未处置（改库或取消） | 用户确认本轮不处理；由运维另行按报告 §7 执行。代码修复后重新发版是收敛前提 |
| `H-02` | 推进失败只在 `run.error` 可见，未进服务端日志 | 质量规则 Q-23 只允许入口/错误边界 `console.error`；`run.error` 可经 `GET /runs/{id}` 与列表读取，满足"可见"。需要服务端日志时另立日志端口，不在本工序范围 |
| `H-03` | `executor-http-v3` 的 client 行为未变，无需 client 升级 | `accepted` 语义不变；本工序不改 client 仓库 |

## 6 反对意见与开放问题

无。`H-02` 的日志端口若后续需要，属于跨组件装配（组合根注入），另立工序。
