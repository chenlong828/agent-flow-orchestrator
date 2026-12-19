---
layer: works
module: global
status: closed
updated: 2026-12-19
procedure: 2026-12-19-workspace-files-convergence
level: P2
---

# P2 评审：客户端工作区文件面收敛（编排侧）

> 评审对象：本轮 diff、client 最终契约 [`client-workspace-files-v1`](../../../../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md)、client 收敛清单 [`contract-diff.md`](../../../../agent-flow-client/docs/works/2026-12-19-workspace-files/contract-diff.md) 与真实联调输出。
> 用户 2026-12-19 给出 client 完成实现与收敛清单，要求编排侧按其收敛并联调；P2 最终确认记录见 §6。本轮不推送远端。

## 1 结论

**通过（编排侧收敛、真实 client HTTP 面与运行中 dev client serve 联调）**。blocker 0；decision 4 已落测试/契约/联调；hold 3 已写明边界。

## 2 Blocker

无。

## 3 Decision now

| ID | 决策 | 备选与否决理由 | 落点 |
|---|---|---|---|
| `D-01` | `CMP-observability-client` 的默认 JSON 响应上限全局提高到 8 MiB（`options.maxJsonBytes` 仍可覆盖），而不是只为 `W-01`/`W-02` 增加按端点配置 | 既有 run 文件面同样有 2000 条 / 1 MiB 原始上限的 JSON 转义问题；全局默认更简单且不会遗漏；代价是单 JSON 响应最多占用约 8 MiB 内存，流式 raw 不经过该路径 | [`adapter.ts`](../../../src/components/observability-client/adapter.ts)、`adapter.test.ts` 大响应测试、[`observability-client/spec.md`](../../design/components/observability-client/spec.md) |
| `D-02` | 权威 `executor-http-v3` 同步 `workspace-files` 能力声明、`C-20` 与 §11.9；两仓既有的 §11.8 编号差异不在本轮顺手重排 | `workspace-files` 是已实现且已确认的加法能力，必须与 client 副本一致；全量重排 11.8 会扩大到不相关契约差异，client 结果也将其标注为另行同步 | [`executor-http-v3.md`](../../design/contracts/executor-http-v3.md) §3/§7/§11.9 |
| `D-03` | client 的 4xx 状态与 `error.code` 继续原样透传（含 `413 payload_too_large`、`403 workspace_files_disabled`、`405 method_not_allowed`）；产品路由不改 | 适配器已有通用 4xx 映射，契约 diff 也确认端点/字段无变化；路由改动反而会制造第二套错误语义 | [`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) §4.1.2/§5.10、[`client-workspace/spec.md`](../../design/components/client-workspace/spec.md) §3.3 |
| `D-04` | 真实联调分两步：先用 client 的 `createObserverHandler` + `AbsoluteWorkspaceFiles` 覆盖文件面 HTTP；后在运行中的完整 dev client serve（开启 `workspace_files_enabled`）上补 `API-63`–`API-68` live 联调 | 临时 observer 可快速验证文件面协议；完整 serve 依赖 DSH/模型环境与用户配置，单独启动成本高；两种路径都用 dev 3101 编排服务与真实 client 代码，覆盖协议和运行形态 | 本文件 §4、[`result.md`](result.md) |

## 4 Verified sound

| 检查 | 证据 | 结果 |
|---|---|---|
| JSON 上限 | `adapter.test.ts` 构造 1 MiB 引号内容，JSON 转义后 > 2 MiB，在默认 8 MiB 下读取成功；真实联调同一形状返回 200 | 通过 |
| 真实 client 文件面 | 用 client 源码的 `createObserverHandler` + `AbsoluteWorkspaceFiles`（临时 home，`workspace_files_enabled=true`）；poll 上报 `X-Observability-Url` 与 `workspace-files` 后，`API-66` 列 home/指定目录、`API-67` 读 1 MiB 引号文件、`API-68` 建目录及重复 `path_exists` 均按预期 | 通过 |
| live dev client serve | 运行中的 `chenlong-mac-01`（`workspaceFilesEnabled=true`）完成真实 home/项目列目录、项目 README 读取、1 MiB 引号文本读取、临时目录创建、workspace 登记/列表/解除；`LIVE_INTEGRATION_OK` | 通过 |
| 登记/解除 | 真实联调 `API-64` 登记、`API-63` 列表、`API-65` 解除均为 201/200/204；解除后目录仍在 | 通过 |
| 契约与文档 | `executor-http-v3` 同步能力声明/`C-20`/§11.9；observability-client、client-workspace、http-gateway 规格与旧交接件更新；文档链接检查通过 | 通过 |
| 全量回归 | `bun run check`：516 pass / 1 skip / 0 fail（62 个文件，5265 expect）；`docs:check` 23 个场景 | 通过 |
| 质量 | `bun run quality:report`：违规 0 条、工具健康 8/8；新增测试不引入新违规 | 通过 |
| client 侧自证 | client 仓库 `tests/components/workspace-files`、`observer/workspace.test.ts`、`cli/poll-capabilities.test.ts`：24 pass / 0 fail | 通过 |
| 联调清理 | 临时 observer 联调：observer 已停止、临时 home 已移除，创建的 workspace 与唯一 Harness 已通过 API 删除（204）；live serve 联调：临时目录与 workspace 记录已清理，既有 Harness 未改 | 通过 |
| 兼容与回滚 | 不新增端点/DTO/表/迁移；回退代码即回到 2 MiB 上限，但超 2 MiB 的合法响应会重新失败，且契约副本会与 client 不一致 | 已记录 |

## 5 Hold

| ID | 事项 | 不阻塞理由 | 去向 |
|---|---|---|---|
| `H-02` | UI 工作区入口、目录树、登记与发起运行选择器 | UI 是独立项目，原工序已交接；本轮不修改 UI | [`ui-handoff.md`](../2026-12-17-client-workspace-management/ui-handoff.md) |
| `H-03` | 两仓 `executor-http-v3` 副本的既有 §11.8 编号差异未整体重排 | 本轮只同步 `workspace-files` 相关能力；整体差异与本能力无关，重排会扩大不必要 diff | 后续契约副本同步工序 |
| `H-04` | 历史需求/已关闭 OQ 中仍保留「2 MiB/5s」的旧口径（如 `REQ-0002`、`OQ-40`） | 属于历史记录；当前消费方规格与实际适配器已统一到 8 MiB，旧记录不代表现状 | 文档清理时统一标注 |

> `H-01`（完整 dev client serve 联调）已于 2026-12-19 通过运行中的 `chenlong-mac-01` 关闭，见 §4。

## 6 评审清单

- [x] 组件/数据/端点边界未变；无新组件、表、迁移、依赖或产品端点。
- [x] 适配器上限调整有代码与回归测试；真实联调覆盖超过 2 MiB 的合法 JSON。
- [x] client 最终契约的能力声明同步到权威 `executor-http-v3` 副本，并记录副本编号差异边界。
- [x] client 4xx 透传与最终错误码已写入消费方规格/交接件。
- [x] 真实 client HTTP 面与运行中 dev client serve 联调通过；测试数据已清理。
- [x] `bun run check`、`bun run docs:check`、`bun run quality:report` 通过；client 定向测试通过。
- [x] 未修改 client/UI 仓库；未推送远端。

> 最终确认：用户 2026-12-19 提供 client 最终契约与 `contract-diff.md`，要求编排侧按清单收敛并联调；随后开启运行中 dev client 的 `workspace_files_enabled` 并要求进行实时联调。本轮已按此完成收敛与 live 联调；提交仅本地，未推送远端。
