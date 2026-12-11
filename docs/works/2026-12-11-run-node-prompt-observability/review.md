---
layer: works
module: run
status: closed
updated: 2026-12-11
procedure: 2026-12-11-run-node-prompt-observability
---

# P2 评审：启动诉求与节点历次提示词

> 定级：P2；评审对象为本次 diff。裁决档位定义见 `arch-design-spec` 第 8 步。结论已按 P2 合并门确认（2026-12-11）。

## 1 结论

**通过（待合并门确认）**。blocker 0；decision 4 已落契约与测试；hold 4 已写明边界。

## 2 Blocker

无。

## 3 Decision now

| ID | 决策 | 备选与否决理由 | 落点 |
|---|---|---|---|
| `D-01` | task 归属用「run 时间窗 + `run_node` 当前 task 锚点」，不加 `task.run_id`/`visit` | 本轮要求零迁移；时间窗在当前「同工作区串行 run、并发由 `run_conflict` 阻止」模型下成立。加列能消除边界等价与未来并发 run 的风险，但要把 run 概念带进调度器并做迁移，收益不足以覆盖本轮 | [`design.md`](design.md) §4；`SCN-0309` R3；`CMP-run` §4.10 |
| `D-02` | `intentMarkdown` 只加在 `RunDetail`，不进 `RunSummary` | 列表与 5 秒轮询不需要 256 KiB 原文；放进摘要会让每次列表变重，且 UI 只在详情弹层用 | `RunDetail` 类型、OpenAPI、`TC-RUN-033` |
| `D-03` | 端点/ DTO 命名采用提案默认：`GET .../prompts`、`RunNodePrompt*`、`API-62` | 无既有命名冲突，提案与 UI 已按此写；改名要同步两份文档与 UI，当前不值得 | OpenAPI、http-gateway §4.1.1/§5.9、`SCN-0309` |
| `D-04` | 节点在图中未派发 → `200 items: []`；节点不在图 → `404`；`nodeId` 形状非法 → `400` | 把拼错的 nodeId 当空结果会让 UI 静默显示「没有提示词」；`confirm` 节点本来没有 task，不能当错误 | `CMP-run` §4.10、`TC-RUN-036` |

## 4 Verified sound

| 检查 | 证据 | 结果 |
|---|---|---|
| 诉求原文来源与上限 | `workflow_run.intent_markdown` 在 `0001_baseline.sql` 非空、`ensureIntent` 限 256 KiB；`RUN_COLUMNS` 已读取，`detailOf` 只加映射 | 通过 |
| 确认点替换锚点但不丢初始 task | `Test TC-RUN-034`：同一 visit 2 条，第 1 条 taskId 仍为初始 task，第 2 条含 `[人工确认]` | 通过 |
| 回退产生新 visit | `TC-RUN-035`：`visit: [1,2]`，第 2 条含 `[本次进入]`，两条 prompt 不同 | 通过 |
| 串行 run 不串数据 | `TC-RUN-035`：同 workspace 第二次 run 的 n2 只 1 条，taskId 与第一次不重叠，prompt 含本次 task-space | 通过 |
| 空列表与 404 语义 | `TC-RUN-036`：`confirm`/未派发空数组；图外节点与未知 run 404；非法 nodeId 400；POST 404 | 通过 |
| 只读 | `TC-RUN-036` 前后 `workflow_run.updated_at`、`run_node` 全列、`task.state/attempt` 完全一致 | 通过 |
| task 数据所有权 | `CMP-run` 只经 `SchedulerPromptRead.listTaskPrompts` 读；无跨组件 store 导入；架构测试通过 | 通过 |
| 时间窗与排序 | scheduler 端口测试：时间窗过滤、`created_at` 升序、别的 node/instance 不返回、空数组、非法入参 `ValidationError` | 通过 |
| OpenAPI 与实现一致 | 51 path / 69 operation / `x-api-count=68`、101 schema、647 `$ref` 全解析；`API-62` 与 `RunNodePrompt` 形状断言通过 | 通过 |
| 全量回归 | `tsc --noEmit` 0；`bun test --max-concurrency=1` 493 pass / 1 skip / 0 fail；`docs:check` 21 个场景最新；`quality:report` 违规 0 | 通过 |
| dev 运行时契约 | 重启 dev orchaster 后 `/healthz` ok；`/openapi.yaml` 含 `API-62`、`RunNodePromptList`、`RunDetail.intentMarkdown`；未知 run 请求返回 `404 run_not_found` | 通过 |

## 5 Hold

| ID | 事项 | 不阻塞理由 | 去向 |
|---|---|---|---|
| `H-01` | `task` 持久化 `run_id`/`visit` | 当前同工作区并发 run 由 `run_conflict` 阻止，时间窗成立；加列是迁移级变更，收益留给并发 run 真实出现时 | `CMP-run` §4.10、`CMP-scheduler` §4.7、`SCN-0309` §6 |
| `H-02` | 按 `visit` 过滤、分页、搜索、下载 | UI 当前只在展开时整包请求；prompt 通常远小于 1 MiB，先观察实际体积 | 本工序不做；出现超多轮节点再另立契约 |
| `H-03` | 鉴权、脱敏、按用户隔离 | 本机无登录/鉴权，端点权限与 run 详情一致；生产前随全局鉴权方案一起做 | 超出本需求 |
| `H-04` | UI 节点弹层「专家」Tab、Skill 面板与懒加载 | UI 是独立项目，按 UI `REQ-0037` 实现；后端只冻结契约 | `agent-flow-ui` 提案 §5 |

## 6 评审清单

- [x] 契约 diff 已写：`RunDetail.intentMarkdown`、`RunNodePrompt*`、`SchedulerPromptRead.listTaskPrompts`、`API-62`。
- [x] 兼容性：两处均为加法，旧客户端忽略；无迁移、无回滚脚本需求。
- [x] 数据所有权：`task` 仍唯一写入口；run 经端口只读；时间窗由 run 提供。
- [x] 测试计划已执行：4 条场景测试 + scheduler 端口 + run 组件 + OpenAPI + 全量回归。
- [x] 无新增组件、无新第三方依赖、无热路径（5 秒轮询）负载变化。
- [x] 未改 UI 仓库、执行面契约或鉴权策略。
