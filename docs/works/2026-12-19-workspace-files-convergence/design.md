---
layer: works
module: global
status: closed
updated: 2026-12-19
procedure: 2026-12-19-workspace-files-convergence
level: P2
---

# 影响规格：客户端工作区文件面收敛（编排侧）

## 1 触发与结论

client 已完成 `W-01`–`W-03`，最终契约要求编排侧把对 `W-01`/`W-02` 的 JSON 响应上限提高到至少 8 MiB，并补齐能力声明与消费方错误/边界口径。端点、请求、响应形状与既有产品 `API-63`–`API-68` 不变；无需新增表、组件、迁移或路由。

## 2 改动

| 范围 | 改动 | 兼容性 |
|---|---|---|
| `CMP-observability-client` | `DEFAULT_MAX_JSON_BYTES` 2 MiB → 8 MiB；新增“JSON 转义后 >2 MiB 的响应可通过”测试 | 只放宽接受范围；超过 8 MiB 仍按非法响应处理；可被 `options.maxJsonBytes` 覆盖 |
| `executor-http-v3` 权威副本 | 能力声明补 `workspace-files` 与声明条件；新增 `C-20`、§11.9；头部修订记录 | 加法能力，不升协议版本 |
| 消费方规格/交接件 | `observability-client`、`client-workspace`、`http-gateway` 对齐最终契约的错误码、路径/符号链接/文本窗口/幂等说明；旧交接件与结果注记 client 已完成 | 文档同步，无 wire 变更 |
| 联调 | 用真实 client 工作区文件面与编排服务验证 `API-66`–`API-68`；记录命令与结果 | 不改生产代码契约 |

## 3 决策取舍

- **全局默认 8 MiB，而非仅按端点配置**：`W-01`/`W-02` 的 JSON 转义问题同样存在于既有 run 文件面；全局默认更简单，且 `maxJsonBytes` 仍是可覆盖项。代价是单个响应最多多占约 6 MiB 内存；工厂只对 JSON 响应生效，流式 raw 不经过该路径。
- **不改端点/DTO**：client 实测表明路径、字段与错误信封与交接草案一致；把兼容处理留在适配层。
- **client 错误透传**：`413`/`403 workspace_files_disabled`/`405` 等保留 client 状态与 `code`；`CMP-client-workspace` 仍先做能力门禁，正常路径不应触发 disabled。
- **不引入 `workspaceId`、写入/删除/下载能力**：保持原需求边界；UI 入口仍是独立后续项。
- **联调用真实 client 模块**：先用 client 的 `createObserverHandler` + `AbsoluteWorkspaceFiles` 启动真实 HTTP 面（临时 home/state），再由编排 API 调用；用户随后在运行中的 dev client serve 开启 `workspace_files_enabled`，补做完整 serve 的 live 联调（未由本轮启动新 serve）。

## 4 验证计划

1. `bun run typecheck`。
2. `bun test --max-concurrency=1`（含新增大 JSON 响应测试与全部既有用例）。
3. `bun run docs:check`。
4. `bun run quality:report` 无违规。
5. 真实 client 联调：编排侧 `API-66` 列临时 home、`API-67` 读文本、`API-68` 建目录并验证 `409 path_exists`；顺便验证 `API-63`–`API-65` 的登记/列表/解除。

## 5 回滚与风险

- 回滚代码即回到 2 MiB 上限；客户端不影响，但超 2 MiB 的合法 JSON 仍会 502，且执行面契约文档会与 client 副本不一致。本改动应随 client 能力一起发布。
- 8 MiB JSON 解析上限增加单请求内存占用；当前 client 原始上限（2000 条 / 1 MiB）与 5 秒超时已限制最坏体积，另可配 `maxJsonBytes` 收敛。
- 真实 client 联调使用临时 home，不接触用户真实家目录；联调产生的 harness/工作区记录在 dev 库，必要时清理。
