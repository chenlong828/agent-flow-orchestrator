---
layer: works
module: global
status: closed
updated: 2026-12-19
procedure: 2026-12-19-workspace-files-convergence
level: P2
---

# 结果：客户端工作区文件面收敛（编排侧）

## 1 结论

编排侧已按 client 最终契约完成收敛，并用真实 client 工作区文件面完成联调：

- `CMP-observability-client` 默认 JSON 响应上限由 2 MiB 提高到 8 MiB，覆盖 `W-01`/`W-02` 的 JSON 转义体积；`options.maxJsonBytes` 仍可覆盖。
- 权威 `executor-http-v3` 同步 `workspace-files` 能力声明、`C-20` 与 §11.9；消费方规格与旧交接件补充 client 最终错误码/边界。
- 真实联调使用 client 源码的 `createObserverHandler` + `AbsoluteWorkspaceFiles`（真实 HTTP 文件面），经 dev 3101 编排服务完成 `API-63`–`API-68`；1 MiB 引号文本（JSON 转义后 >2 MiB）读取成功。
- 原工序的 client 实现 hold 已收口；UI 入口仍按交接件由 `agent-flow-ui` 接入。

## 2 变更清单

| 范围 | 变更 |
|---|---|
| `CMP-observability-client` | [`adapter.ts`](../../../src/components/observability-client/adapter.ts) 默认 JSON 上限 8 MiB；[`adapter.test.ts`](../../../tests/components/observability-client/adapter.test.ts) 增加超过 2 MiB 的响应回归测试 |
| 契约权威 | [`executor-http-v3.md`](../../design/contracts/executor-http-v3.md) 能力声明、`C-20`、§11.9 与修订记录；链接 client 最终契约 |
| 消费方规格 | [`observability-client/spec.md`](../../design/components/observability-client/spec.md)、[`client-workspace/spec.md`](../../design/components/client-workspace/spec.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) 更新 8 MiB、最终错误码与 client 语义 |
| 原工序记录 | [`client-handoff.md`](../2026-12-17-client-workspace-management/client-handoff.md)、[`ui-handoff.md`](../2026-12-17-client-workspace-management/ui-handoff.md)、[`result.md`](../2026-12-17-client-workspace-management/result.md)、[`review.md`](../2026-12-17-client-workspace-management/review.md)、[`proposal.md`](../2026-12-17-client-workspace-management/proposal.md) 注记 client 完成与 8 MiB 收敛 |
| 工序文档 | 本工序 [`brief.md`](brief.md)、[`design.md`](design.md)、[`review.md`](review.md)、`result.md` |

## 3 验证结果

| 命令/检查 | 结果 |
|---|---|
| `bun run typecheck` | 通过 |
| `bun test --max-concurrency=1` | 516 pass / 1 skip / 0 fail（62 个文件，5265 expect） |
| `bun run docs:check` | 23 个场景，索引最新；本轮文档相对链接检查通过 |
| `bun run quality:report` | 违规 0 条；工具健康 8/8 |
| client 定向测试 | `tests/components/workspace-files`、`observer/workspace.test.ts`、`cli/poll-capabilities.test.ts`：24 pass / 0 fail |
| 真实联调 | 见 §4；`INTEGRATION_OK`，联调结束清理测试 workspace 与唯一 Harness |

真实联调的关键断言（dev 3101，`EXECUTOR_AUTH=off`）：

- 真实 client observer 在临时 home 上以 `workspace_files_enabled=true` 启动；poll 上报 `X-Observability-Url` 与 `X-Executor-Capabilities: run-inputs,workspace-files`；
- `API-66` 无参数返回该 home 列表，带 `path` 返回临时目录（含 `hello.txt`、`quotes.txt`）；
- `API-67` 读到 `hello from client`；读 1 MiB 引号文件返回 `content` 长度 1048576、`sizeBytes=1048576`、`binary=false`、`truncated=false`（该响应 JSON 转义后 >2 MiB）；
- `API-68` 创建目录 201；同路径重试返回 409 `path_exists`；
- `API-64` 登记返回 201；`API-63` 列表含该条；`API-65` 解除返回 204；
- 联调创建的 workspace 与唯一自注册 Harness 均通过 API 删除（后者 204）。

## 4 结论落点

| 内容 | 落点 |
|---|---|
| client 最终契约 | [`client-workspace-files-v1`](../../../../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md) |
| client 收敛清单 | [`contract-diff.md`](../../../../agent-flow-client/docs/works/2026-12-19-workspace-files/contract-diff.md) |
| client 结果 | [`result.md`](../../../../agent-flow-client/docs/works/2026-12-19-workspace-files/result.md) |
| 本仓库执行契约 | [`executor-http-v3.md`](../../design/contracts/executor-http-v3.md) §3/§7/§11.9 |
| 消费方规格 | [`observability-client/spec.md`](../../design/components/observability-client/spec.md)、[`client-workspace/spec.md`](../../design/components/client-workspace/spec.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) |
| 原需求/场景 | [`REQ-0009`](../../requirements/REQ-0009-client-workspace-management.md) `delivered`、[`SCN-0310`](../../design/scenarios/workflow-orchestration/client-workspace-management/client-workspace-discovery-and-registration/scenario.md) `verified`（无新增需求/场景） |
| 评审 | [`review.md`](review.md)，blocker 0 / decision 4 / hold 4 |

## 5 偏差与待办

- **完整 client `serve` 未启动**：真实联调覆盖 client 工作区文件面 HTTP 与编排 API，但未启动需 DSH/模型环境的完整 poll/task 进程；client 自身的 poll 能力测试通过（`TC-WSF-110`）。
- **UI 入口未接**：`API-63`–`API-68` 已可被 UI 消费；工作区入口、目录树与发起运行选择器仍由 `agent-flow-ui` 按交接件接入。
- **契约副本编号差异**：两仓 `executor-http-v3` 既有 §11.8 编号差异未整体重排；本轮 `workspace-files` 能力声明已对齐。
- **历史口径**：`REQ-0002`、`OQ-40` 等历史记录仍出现「2 MiB/5s」；当前消费方规格与适配器已统一到 8 MiB，历史记录不代表现状。
- **未改端点/字段/表**：无新迁移、无新 API、无新组件/依赖；`API-63`–`API-68` 与 `workspace` 表沿用原实现。
