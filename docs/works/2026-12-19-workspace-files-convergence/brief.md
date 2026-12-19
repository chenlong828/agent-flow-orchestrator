---
layer: works
module: global
status: closed
updated: 2026-12-19
procedure: 2026-12-19-workspace-files-convergence
level: P2
---

# 工序：客户端工作区文件面收敛与联调（编排侧）

## 1 背景

client 于 2026-12-19 完成工作区文件面（`W-01`–`W-03`）并发布最终契约 [`client-workspace-files-v1`](../../../../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md)。client 给的收敛清单见 [`contract-diff.md`](../../../../agent-flow-client/docs/works/2026-12-19-workspace-files/contract-diff.md)。

需要本仓库处理的主要是：

1. 合法响应可能超过适配器现有 2 MiB JSON 上限：client 原始上限是 2000 条 / 1 MiB，JSON 转义后可达约 6.29 MiB；client 要求编排侧提高到至少 8 MiB，或按端点配置。
2. `executor-http-v3` 的权威副本仍写「当前唯一 token 为 run-inputs」，缺 `workspace-files` 能力声明条件；client 副本已更新。
3. client 最终错误/边界语义：`413 payload_too_large`、`403 workspace_files_disabled`、`405 method_not_allowed`、建目录无幂等键、路径回显、符号链接与文本窗口等；消费方契约/文档需要对齐。
4. 原工序 [`2026-12-17-client-workspace-management`](../2026-12-17-client-workspace-management/result.md) 把真实 client 联调与 client 实现列为 hold；现在 client 已实现，需补编排侧与真实 client 实现的联调。

## 2 范围

| 做 | 不做 |
|---|---|
| 把 observability 适配器默认 JSON 上限提高到 8 MiB，并补超过 2 MiB 的回归测试 | 改 client 代码或 client 契约；改 UI；新增产品端点/DTO/表/迁移 |
| 同步 `executor-http-v3` 的 `workspace-files` 能力声明与 `C-20`；更新相关规格/交接件中的错误/边界口径 | 改执行面协议版本或新增执行面端点 |
| 用真实 client 工作区文件面 + 编排服务做 `API-66`–`API-68` 联调（client CLI 全链路按可行性执行） | 启动/改造 UI；实现新功能（文件写入、删除、`workspaceId` 等） |
| 核对并更新原工序的跨项目 hold、README/roadmap | 变更工作区登记语义或数据所有权 |

## 3 定级与门禁

**P2**：属于消费方适配器兼容上限调整、契约/文档同步与跨仓库联调；不新增组件、表、端点或数据所有权。按 `arch-design-spec`，P2 影响规格与最终确认记录见 [`design.md`](design.md) 与 [`review.md`](review.md)。用户于 2026-12-19 提供 client 最终契约并要求联调，作为本轮收敛的授权依据。

## 4 验收标准

1. `DEFAULT_MAX_JSON_BYTES` 为 8 MiB；新增回归测试覆盖 JSON 转义后超过 2 MiB 的响应。
2. `executor-http-v3` 权威副本的能力声明、`C-20` 与 §11.9 与 client 最终契约一致；相关消费方规格/交接件包含最终错误码与限制。
3. 真实 client 工作区文件面（`createObserverHandler` + `AbsoluteWorkspaceFiles`）与编排服务完成 `API-66`–`API-68` 联调；记录实际请求与结果，不以替身端口代替。
4. `bun run typecheck`、`bun test --max-concurrency=1`、`bun run docs:check` 全绿；`bun run quality:report` 无违规。
5. 原工序的 client hold 有明确收口或剩余边界；UI 仍作为独立后续项保留。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-WFC-01` | design | global | 读 client 最终契约/contract-diff，确认编排侧收敛项 | 完成（2026-12-19） |
| `T-WFC-02` | change | observability-client | JSON 上限 2 MiB → 8 MiB；补大响应回归测试 | 完成（2026-12-19） |
| `T-WFC-03` | change | global | 同步 executor-http-v3 能力声明与相关规格/交接件 | 完成（2026-12-19） |
| `T-WFC-04` | verify | global | 真实 client 工作区文件面 + 编排 API-66–API-68 联调 | 完成（2026-12-19，见 [`result.md`](result.md) §3） |
| `T-WFC-05` | review | global | P2 评审、结果与旧的 hold 收口 | 完成（2026-12-19，见 [`review.md`](review.md)） |

## 6 装载清单

- client 最终契约：[`client-workspace-files-v1`](../../../../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md)
- client 收敛清单：[`contract-diff.md`](../../../../agent-flow-client/docs/works/2026-12-19-workspace-files/contract-diff.md)
- client 结果：[`result.md`](../../../../agent-flow-client/docs/works/2026-12-19-workspace-files/result.md)
- 原工序：[`brief.md`](../2026-12-17-client-workspace-management/brief.md)、[`result.md`](../2026-12-17-client-workspace-management/result.md)、[`client-handoff.md`](../2026-12-17-client-workspace-management/client-handoff.md)
- 本仓库现状：[`observability-client/spec.md`](../../design/components/observability-client/spec.md)、[`client-workspace/spec.md`](../../design/components/client-workspace/spec.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)、[`executor-http-v3.md`](../../design/contracts/executor-http-v3.md)
- 相关需求：[`REQ-0009`](../../requirements/REQ-0009-client-workspace-management.md)
