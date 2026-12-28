---
layer: works
module: global
status: active
updated: 2026-12-26
procedure: 2026-12-11-mcp-platform-service
level: P1
---

# 评审：AgentFlow 开放为 MCP 服务（设计提案）

> 说明：本文件是**交付前自审**，不是独立评审上下文；P1 人工确认仍待 `T-MCP-05`。评审对象是 [`proposal.md`](proposal.md) 与 [`brief.md`](brief.md)。
> **前提**：团队内部、单机/内网、单租户、可信使用者；不对外网或多租户开放。**无鉴权是已接受项**，不作为 v1 阻塞。
> 结论：**通过（内部受控环境）**。Blocker 0；Decision now 8；Verified sound 8；Hold 6。`D-01`～`D-05` 冻结后进入实现。

## 1 结论

先说清楚为什么之前把权限问题放大了：如果这是公网、多租户、外部调用者，鉴权当然是第一优先级；但你们的使用场景是**团队内部可控环境下的工具**，主要风险不是外部攻击，而是：

- 误操作/误覆盖（写资产、改图、改装配）；
- 重复启动运行、重复消耗；
- 在错误的工作区路径上执行；
- AI 代理替人做确认决策；
- 出问题后无法追溯是谁/哪个调用做的。

因此本评审调整口径：**不要求 token/OAuth，不把无鉴权当 Blocker**；保留 `127.0.0.1`、`Origin`/`Host` 校验、workspace allowlist 作为「防误连/防 DNS rebinding」的基本卫生，而不是身份认证。`run_decide` 采用**契约级人工门禁 + 审计 + UI 标识**，v1 不引入 approvalToken；如果以后要对外或多租户，再把 OAuth 作为独立工序。

## 2 环境假设

| 假设 | 影响 |
|---|---|
| 团队内部、可信使用者 | 不防恶意调用者；防误操作与误配置 |
| 单机/内网、单租户 | 不做租户隔离、配额、按用户限流 |
| 只绑 `127.0.0.1` | 不暴露公网；反向代理/远程访问不在 v1 |
| MCP 客户端由团队自己配置 | 可以接受「契约级人工门禁」的流程约束 |
| 运行会产生真实副作用 | 仍需幂等、工作区 allowlist、审计、revision 冲突保护 |

如果上述任一假设不成立（例如要给外部团队/多租户用），本评审结论失效，需重新按远程 MCP（OAuth 2.1 + 多租户）设计。

## 3 已接受的风险（原 B-01/B-02）

| ID | 风险 | 处置 | 残余风险 |
|---|---|---|---|
| `R-01` | 无鉴权 + 写资产/`run_decide`：任意本机进程都能调用 | **接受**（内部受控）。保留 loopback 绑定、`Origin`/`Host` 校验、`MCP_ALLOWED_WORKSPACE_ROOTS`、`mcp_audit`；工具面不扩到管理面 | 本机其他进程可写/决策；审计只能记 `MCP_ACTOR`，不能区分具体人；不对外网开放 |
| `R-02` | `run_decide` 的「人工门禁」服务端不可验证 | **接受契约级门禁**：工具描述要求调用前取得人类明确批准；`comment` 必填；只允许本 actor 发起的 run；`mcp_audit` + UI「MCP 代理决策」标识 | AI 仍可能在无真人操作时调用；团队需靠客户端宿主/流程约束；强保证（UI approvalToken / MRTR）后置 |

这两项不再是 Blocker；但必须写入 `proposal.md` 与 `brief.md` 的确认记录，避免以后被误认为「已做鉴权/已做强制人工确认」。

## 4 Decision now

| ID | 决策 | 选项 | 建议 |
|---|---|---|---|
| `D-01` | `workflow_save` 语义 | 只创建 / 创建+更新 / 更新+导入 DSL | 创建+更新；`workflowId` 缺省创建、存在必须带 `expectedRevision`；`graph` 与 `dsl` 二选一；不删除、不复制、不启停 |
| `D-02` | `skill_save` 范围 | 只 `SKILL.md` / 加文本附件 / 加二进制附件 | v1 只 `SKILL.md` + 文本附件；二进制/zip 导入/草稿文件管理后置；沿用 16 KiB 与 slug/分类校验 |
| `D-03` | `run_decide` 授权 | 任意 run / 仅本 actor 的 run / 仅 UI | 仅本 actor 发起的 run；`comment` 必填；`confirm` 与 `confirmation_request` 都适用；review 的 `pass/fail` 不走此工具 |
| `D-04` | `workspacePath` allowlist | 允许空 / 非空才启动 | **非空才启动**；`run_start` 对已有实例路径与新路径都做前缀校验；空配置直接 `isError` |
| `D-05` | 审计表 | 只日志 / `mcp_audit` 表 | v1 建 `mcp_audit`：actor、tool、runId/targetId、decision、outcome、requestId、createdAt；30 天；不存完整 comment/意图 |
| `D-06` | SDK 依赖 | 官方 SDK v2 / 手写最小实现 | 先做 1 个 spike：SDK v2 在 Bun 下的 `server/discover`、tools、headers、conformance；不通过再手写；SDK 只进 `CMP-mcp-gateway` |
| `D-07` | 结果契约 | 只 `content` / `content + structuredContent` / 加 `outputSchema` | 核心只读/运行工具用 `content + structuredContent`；`outputSchema` 先给 `run_get`/`workflow_list`；大内容截断 + 资源链接；上限 256 KiB |
| `D-08` | 工具发现模式 | 扁平 13 工具 / 按域拆 server / 服务端 Query 元工具 | **v1 扁平 13 工具**；工具数 >20 时优先按域拆 server；服务端 Query 只作宿主无工具搜索时的兼容层，不默认 |

## 5 Verified sound

| ID | 发现 | 证据 | 结论 |
|---|---|---|---|
| `V-01` | **落点在编排层成立**，UI/BFF 不适合承载 MCP | UI 是独立项目；BFF 只透明转发、无鉴权/TLS/业务逻辑（[`CMP-bff`](../../../../agent-flow-ui/docs/design/components/bff/spec.md)）；MCP 需要领域调用与审计 | 保持 `CMP-mcp-gateway` 与 `CMP-http-gateway` 并列；UI 不做 MCP server |
| `V-02` | **REST 不需要改**，MCP 复用领域契约即可 | `http-gateway` 已是协议适配器；运行/工作流/资产服务均有公开契约；MCP 可调用同一服务，不必回环 REST | 保持 93 个端点不变；MCP 不新增 REST 端点 |
| `V-03` | **长任务模型成立**：`run_start` 立即返回 + `run_get` 轮询，不需要 MCP Tasks | MCP 2026-07-28 无会话；工具可用显式 handle；AgentFlow run 本身持久化（`workflow_run`） | v1 不用 Tasks 扩展；`runId` 即 handle；阻塞式等待后置 |
| `V-04` | **UI 边界成立**：现有确认卡、运行详情、深链可复用 | UI 已处理 `waiting_confirm` 与 `confirmation_request`（[`ui-integration-proposal.md`](../2026-11-18-review-verdict-mcp/ui-integration-proposal.md)）；运行详情页支持 `id` 参数 | UI 只需展示来源/代理决策、返回深链；不需要新端点或新状态 |
| `V-05` | **协议基线成立**：2026-07-28 stateless、`server/discover`、按请求 `_meta`/headers、Origin 校验 | 官方[变更记录](https://modelcontextprotocol.io/specification/2026-07-28/changelog)、[传输](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)、[工具](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) | 先做现代协议；旧版客户端另立 legacy adapter；用 conformance 套件守门 |
| `V-06` | **工具面控制成立**：13 个工具，不做 67 端点 1:1；渐进式披露由宿主 ToolSearch 承担 | 提案 §5.2/§5.6；同类 MCP server 经验与工具设计原则 | 保持 13 个封顶；>20 再拆 server；不默认服务端 Query |
| `V-07` | **写入 actor 可行**：多数写服务已接受可选 `actor` | `workflowService.create/update/saveDefinition/importDsl`、`expertService.*`、`skillDraftService.*`、`runService.start/decide/cancel/resume` 均有 actor 参数；`workflow_run.created_by` 已存在 | MCP 必须显式传 actor；无鉴权时落 `MCP_ACTOR`；审计按 actor 记录 |
| `V-08` | **工作区发现可行**：`harness_list` 可组合已有实例路径 | `CMP-harness.list` 返回 `clientId`/`health`；`CMP-instance.listDispatchable(clientId)` 返回 `workspacePath` | 不新增表/端点；`harness_list` 组合两者；不读 UI localStorage |

## 6 Hold

| ID | 事项 | 不阻塞理由 | 去向 |
|---|---|---|---|
| `H-01` | OAuth 2.1 / 多租户 | 内部受控、单租户；远程化前必须补 | Phase 3 / 另立 P0/P1 |
| `H-02` | Tasks / Events / Skills 扩展 | 核心工具已能表达长任务与状态；扩展是可选协议能力 | Phase 3 |
| `H-03` | stdio 代理桥 | DSH 可先走 Streamable HTTP；stdio 只是兼容壳 | Phase 2/按客户端需求 |
| `H-04` | `origin` 列 / UI 来源筛选 / 审计页 | 先用 `createdBy` + 深链 + 日志；UI 筛选非 v1 必需 | Phase 2 |
| `H-05` | MCP Apps / `run_wait` 进度 | UI 已有页面；轮询已够用；避免长连接 | Phase 3 |
| `H-06` | 服务端工具 Query/目录 | 13 个工具不需要；宿主已有 ToolSearch；拆 server 更直接 | 工具数 >20 或宿主无搜索时再评估 |

## 7 下一步

- 本评审是 `T-MCP-04` 的自审结果；**不是** P1 人工确认记录。
- `T-MCP-05` 只需确认「内部受控环境」这个前提与 `D-01`～`D-05` 的默认口径，不再重复讨论 token/OAuth。
- 确认后进入 `T-MCP-06`：建 REQ/SCN、拆实现任务（组件、迁移、测试）。
- 若以后改成公网/多租户，直接回到 `H-01`，按 OAuth + 多租户另立设计；不要在当前 v1 上打补丁。

## 8 2026-12-26 复核

其他模块更新后复看：[`reassessment.md`](reassessment.md)。

- 架构结论不变：编排层 `CMP-mcp-gateway`、外部 agent（DSH）为消费者、13 个工具、无鉴权仅内部 localhost。
- 受影响的已过时假设已修订：18 组件 / 93 端点 / 27 表 / 6 迁移；`CMP-run-orchestrator`；`RunState.queued`；`run_conflict` 移除；工作区改用 `CMP-client-workspace`；`run_list` 增加 `clientId`/`workspacePath`/`sort=queue`；迁移改为 `0007`。
- 新增待决：`D-12`（`run_start` 幂等键与当前 `R-008` 的冲突）、`D-13`（已登记 workspaceId 与 path allowlist）、`D-14`（Phase 2 `agentflow-schedule` server 范围）、`D-15`（迁移编号确认）。
- 复核结论：**仍通过（内部受控环境）**；原 `D-01`～`D-08` 继续有效，`D-12` 待决不影响已确认的架构与 v1 工具面。
- 编排层内置 DSH agent 的评估单独见 [`agent-embedding.md`](agent-embedding.md)：operator 作为独立 MCP client 可考虑；执行节点走 executor-http-v3；不推荐在 orchestrator 进程内嵌 agent。
- 工具拆分/发现见 [`tool-modularization.md`](tool-modularization.md)：`D-16` 协议内核 + tool pack，`D-17` server profile，`D-18` 优先宿主 ToolSearch；不默认服务端 Query。
