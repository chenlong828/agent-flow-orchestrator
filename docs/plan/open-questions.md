---
layer: plan
module: global
status: current
updated: 2026-12-26
---

# 开放问题

本表只收跨工序疑问；需求请建 `requirements/REQ-xxxx.md`。工序领取时在 `brief.md` 记编号；有结论后写去向（转 REQ / 落 `history/decisions/`），条目不删除。

当前 1 项未关闭（OQ-44，2026-12-11 新增）。2026-12-11 逐条核对代码、契约与文档并交互确认，26 条未关闭条目全部关闭或转出：OQ-7、OQ-29 随工序 `2026-12-11-oq-cleanup` 落地，OQ-12/14/15/16 改契约，其余按用户裁决关闭；历史关闭条目保留供追溯，结论见 [项目边界与早期开放问题归档](../history/decisions/2026-10-25-project-boundary-and-open-questions.md)。

| # | 问题 | 结论 / 去向 |
|---|---|---|
| OQ-1 | **技术栈与运行形态**：编排服务用什么语言 / 运行时？执行器内嵌单进程，还是独立 worker / 容器池？ | 已关闭（2026-10-25）：技术栈为 Bun + PostgreSQL；运行形态与 ACP 执行模型不属于当前需求，未来按实际工序另立设计。见[归档记录](../history/decisions/2026-10-25-project-boundary-and-open-questions.md)。 |
| OQ-2 | **与 `agent-flow-ui` 的关系**：它是本项目的需求来源与验收蓝本，还是仅同期演示？需求、术语、边界以哪一边为准？ | 已关闭（2026-10-25）：`agent-flow-ui` 是独立项目；本仓库不提供产品 UI、不以其为需求来源或验收前置，只按 REST 契约交互。见[归档记录](../history/decisions/2026-10-25-project-boundary-and-open-questions.md)。 |
| OQ-3 | **对外形态与契约**：本项目以 HTTP API / CLI / 库三种形态中的哪些对外？UI 是否直接消费？契约版本由谁定义？ | 已关闭（2026-10-25）：只提供 HTTP API（`/api/v1` + `/healthz`），不提供 CLI、库或产品 UI；Swagger UI 仅作为开发者文档；契约由本仓库维护，UI 是否消费由独立项目决定。见[归档记录](../history/decisions/2026-10-25-project-boundary-and-open-questions.md)。 |
| OQ-4 | **首个交付范围**：M4 的最小端到端链路选哪条业务流（工作流定义 → 装配 → 运行 → 观测）？ | 已关闭（2026-10-25）：B1 已完成；首个端到端流程等实际需求出现后另立 `REQ`/工序，不作为当前开放问题。见[归档记录](../history/decisions/2026-10-25-project-boundary-and-open-questions.md)。 |
| OQ-5 | **JSON 请求体上限**：是否设、设多少、超限返回 413 还是 400？ | 已关闭（2026-12-11，用户裁决）：不设 JSON 业务上限，沿用 Bun 默认 128 MB；超限由框架返回 413。等出现明确客户端约束再定数值。 |
| OQ-6 | **skill store**：是否补一个独立的 skill 读模型/store，还是继续由 catalog + 服务承担？ | 已关闭（2026-12-11，用户裁决）：不建独立 store；`createSkillRead` 作为读模型边界，直接持有 `Db` / `FileStore`。 |
| OQ-7 | **catalog N+1**：列表/引用投影是否需要在 B4 前批量化？ | 已关闭（2026-12-11，用户裁决 + 工序落地）：列表投影批量化——`SkillRead.getSummaries`、`ExpertRead.listExpertsUsingSkills`、`skill_tag` / `expert_persona` / `expert_skill` 按页批量查询；响应不变。见 [`result.md`](../history/works/2026-12-11-oq-cleanup/result.md)。 |
| OQ-8 | **跨组件公共件**：`toIso`/`escapeLike`/分页是否抽到 `kernel` 或 `platform`？ | 已关闭（2026-11-02）：`toIso` / `escapeLike` / `ensureText` / `buildWhere` 已收敛到 `core/kernel`，expert/skill/workflow 的消费端改为直接引用 kernel；后续只允许在 kernel 定义这些纯函数。分页仍在 kernel。 |
| OQ-9 | **`SkillService`/`SkillDraftService` 是否拆分**：按读/写/文件/发布拆，还是保持现状？ | 已关闭（2026-12-11）：`SkillDraftService` 已拆为 `draft-drafts` / `draft-files` / `draft-save` 等，无进一步拆分需求。 |
| OQ-10 | **请求上下文与结构化日志**：字段、采样、请求 ID 传播范围如何定？ | 已关闭（2026-12-11，用户裁决）：当前不做结构化日志/请求上下文；随部署与可观测性需求另立工序。 |
| OQ-11 | **`RevisionConflictError` 竞态兜底**：是否需要在唯一约束冲突时重试或转 409？ | 已关闭（2026-12-11）：唯一冲突与 revision 冲突均转 409，不重试。 |
| OQ-12 | **`C-05` 终止范围与 §9 并发冲突**：超时要求 `SIGKILL` 进程组，但同实例允许多个 session 并发，杀组会连带终止兄弟任务。 | 已关闭（2026-12-11，用户裁决 + 契约修订）：`C-05` 改为只终止目标 session；该实例已无其它 session 时才回收进程组。见 [`executor-http-v3` §11.8](../design/contracts/executor-http-v3.md)。 |
| OQ-13 | **`400` 的两种语义**：协议不匹配与请求非法共用一个状态码，只靠错误信封 `code` 区分。 | 已关闭（2026-12-11）：契约 v3 §3 已有 400 错误码表；client 仅对 `unsupported_protocol` 终止。 |
| OQ-14 | **`SkillPackage.downloadUrl` 的消费者**：契约允许相对路径或绝对 URL，client 完全忽略它，只按 `packageId` 走 `P-03`。 | 已关闭（2026-12-11，用户裁决 + 契约修订）：`downloadUrl` 仅作描述，client 只按 `packageId` 走 `P-03`；不承诺直取。见 [`executor-http-v3` §11.8](../design/contracts/executor-http-v3.md)。 |
| OQ-15 | **总超时的 `error.code`**：契约约定 `prompt_timeout`，client 实报 `timeout`。 | 已关闭（2026-12-11，用户裁决 + 契约修订）：`timeout` 与 `prompt_timeout` 同为总超时合法值；client 不改。见 [`executor-http-v3` §11.8](../design/contracts/executor-http-v3.md)。 |
| OQ-16 | **技能包摘要不匹配是否重试**：契约要求重试一次，client 直接 `failed(asset)`。 | 已关闭（2026-12-11，用户裁决 + 契约修订）：摘要不匹配不重试，直接 `failed(asset)`；调度器不自动重派。见 [`executor-http-v3` §11.8](../design/contracts/executor-http-v3.md)。 |
| OQ-17 | **`If-None-Match` 与无缓存 304**：client 首次请求就带条件头，调度器回 304 时 client 报「304 但本地无缓存」。 | 已关闭（2026-11-12）：client 已按提案改为「缓存未命中时清空 `etag` 再下载」，补了对应用例；服务端 `P-03` 未改。见 [`2026-11-12-client-skill-package-304`](../history/works/2026-11-12-client-skill-package-304/result.md)。 |
| OQ-18 | **`RunningTask.lastEventAt`**：契约标为可选，client 未发送；评审认为它对派发排序有价值。 | 已关闭（2026-11-10，调度层设计）：调度器不依赖它排序或判活，只作观测字段。落点见 `design/components/scheduler/spec.md` §4.3。 |
| OQ-19 | **观测面 fail-open**：client 只读观测 HTTP 在非 loopback + 空 token 下仍启动。 | 已关闭（2026-12-11）：client 非 loopback + 空 token 启动即报 `observability_insecure` 退出 2；fail-open 仅剩 loopback。 |
| OQ-20 | **实例粘性没有契约条款**：边界设计把「实例绑定 client」当硬约束，但 v2 载荷不含 `clientId`。 | 已关闭（2026-11-10，用户裁决 + 调度层设计）：粘性作为调度器硬约束；**不改 v2 契约**。落点：`design/components/instance/spec.md` §4.3、`design/components/scheduler/spec.md` §4.7。 |
| OQ-21 | **实例不可用无上报载体**：client 无法声明「这个实例别再派」。 | 已关闭（2026-12-11，用户裁决）：失败即终态、不自动重派；无上报载体的需求当前不存在。 |
| OQ-22 | **任务启动入口归属**：实例登记与任务入队需要 HTTP 面与用例。 | 已关闭（2026-11-11，`REQ-0001`）：启动入口定为 `POST /api/v1/workflows/{id}/runs`，服务端自动登记 instance。见 [`design-proposal.md`](../history/works/2026-11-11-workflow-run-orchestration/design-proposal.md) §6.2。 |
| OQ-23 | **执行面 token 的权威来源**：token → `clientId` 放配置还是落库？ | 已关闭（2026-11-10，用户裁决）：token 落 Harness 表（`harness.client_token`，明文入库），登记/轮换/解绑走 `API-41`。见 [`2026-11-10-executor-client-token.md`](../history/decisions/2026-11-10-executor-client-token.md)。 |
| OQ-24 | **联调期的任务注入通道**：执行面三端点落实现后没有把任务放进队列的入口。 | 已关闭（2026-11-11，`REQ-0001`）：联调改用 run 启动端点驱动真实链路；`jd.ts` 保留作排障脚本。 |
| OQ-25 | **`stop` 没有外部触发面**：`requestStop` 只作用于调度器进程内的 presence。 | 已关闭（2026-11-11，`REQ-0001`）：运行级入口由 `POST /api/v1/runs/{id}/cancel` 提供；client 进程优雅停机仍由 SIGTERM 处理。 |
| OQ-26 | **fan-out 的并发与技能集**：展开批次与 client `maxConcurrent` 如何错峰、单条任务换专家是否允许。 | 已关闭（2026-12-11，用户裁决）：fan-out 行为在二期项目启动时决定，不在本表跟踪；并发 run 冲突已由「同工作区单活跃 run」消除。 |
| OQ-27 | **session-log 与归档的容量、保留期**：只有单次上传上限，没有保留期、清理与配额。 | 已关闭（2026-12-11，用户裁决）：接受当前 64/512 MiB 单次上限，保留期/配额暂不实现。 |
| OQ-28 | **节点失败后的原地重试**：是否需要「从失败节点原地重试、复用 task-space」？ | 已关闭（2026-12-11，用户裁决）：不做节点级失败重试；只保留超时/确认续跑。 |
| OQ-29 | **取消后未被 client 认领的 dispatched 任务占住实例容量**：取消后任务永远停在 `dispatched`，同实例新任务因容量被占用无法派发。 | 已关闭（2026-12-11，用户裁决 + 工序落地）：`cancel_requested_at` 超过 `CANCEL_SETTLE_MS`（60000）仍 `dispatched` → 调度器自行 `done(cancelled)`；取消中的任务不重发、不占容量，但仍参与 digest 门禁。见 `design/components/scheduler/spec.md` §4.3/§4.6、[`result.md`](../history/works/2026-12-11-oq-cleanup/result.md)。 |
| OQ-30 | **删除 Harness 与运行记录的冲突**：`workflow_run.harness_id` 是 `ON DELETE RESTRICT`。 | 已关闭（2026-11-18）：终态脱钩 + 快照；run 进入 `done` 时清空活跃外键，历史读 `harness_ref_id`/`harness_name`。见 [`2026-11-18-run-asset-detach`](../works/2026-11-18-run-asset-detach/design-proposal.md)。 |
| OQ-31 | **技能包内 `SKILL.md` 的 `name` 格式**：编排侧用中文展示名，执行端要求 kebab-case。 | 已关闭（2026-11-12，用户裁决方案 A）：`skill` 增 `slug`，包内 frontmatter 与下载文件名改用 `slug`。见 [`2026-11-12-skill-slug`](../works/2026-11-12-skill-slug/result.md)。 |
| OQ-32 | **实例 `blocked` 后同工作区静默排队**：再次用同一 `workspacePath` 启动会复用 blocked 实例，任务永远 `queued`。 | 已关闭（2026-11-12，用户裁决）：删除 `blocked` 状态，实例只有 `active`/`retired`。见 [`2026-11-12-drop-instance-blocked`](../works/2026-11-12-drop-instance-blocked/result.md)。 |
| OQ-33 | **多技能包的安装目录互相覆盖**：客户端把每个包解到同一个 staging 根。 | 已关闭（2026-11-12）：客户端按 `slug` 落独立目录，重名报 `invalid_skill_format`；编排侧拒绝同一专家内 `slug` 重复。见 [`2026-11-12-expert-skill-slug-guard`](../history/works/2026-11-12-expert-skill-slug-guard/result.md)。 |
| OQ-34 | **运行结束后从归档浏览 task-space**：需要在服务端解包或建索引。 | 已关闭（2026-12-11，用户裁决）：当前不做归档浏览，只保留运行中实时读取。 |
| OQ-35 | **confirm 等待期是否自动快照文件**：client 下线后审核页不可读。 | 已关闭（2026-12-11，用户裁决）：不做 confirm 等待期快照。 |
| OQ-36 | **运行文件浏览的鉴权与敏感文件策略**：当前服务仅监听本机、无鉴权。 | 已关闭（2026-12-11，用户裁决）：当前接受仅 loopback；生产前另立鉴权工序，不在本表跟踪。 |
| OQ-37 | **client 观测面的发现与 SSRF 边界**：静态配置 vs client 自报。 | 已关闭（2026-12-11，用户裁决）：接受 client 自报 + URL 校验/禁重定向；不做静态配置/allowlist。 |
| OQ-38 | **client 观测面的鉴权与默认绑定**：绑定地址、token 复用与启动失败降级。 | 已关闭（2026-12-11，用户裁决）：接受当前 token 语义——默认 `127.0.0.1`、非 loopback 强制 token、`raw_enabled` 默认开、`required=false` 降级。 |
| OQ-39 | **跨 NAT/公网 client 的文件浏览**：观测面是入站，NAT 后不可达。 | 已关闭（2026-12-11，用户裁决）：接受同机/同网段/隧道；NAT 不可达时文件浏览失败、任务不受影响。 |
| OQ-40 | **观测面文件/session 的业务上限**：用户曾决定 v1 先不设上限，但 client 已实现 2000 条 / 1 MiB。 | 已关闭（2026-11-17，用户裁决）：接受 client 2000 条 / 1 MiB；2 MiB/5s 在适配器/UI BFF 侧；不为此改 client。见 [`verification/result.md`](../works/2026-11-17-client-observability-verification/result.md) §4。 |
| OQ-41 | **已丢 `runId` 的历史 attempt 是否兜底反查**：`findSession` 按 `runId` 过滤查不到。 | 已关闭（2026-12-11）：历史 attempt 已过 7 天保留期；不做 `taskId` 兜底反查，将来丢 `runId` 按缺陷修。 |
| OQ-42 | **历史未终态 run 的 `run_node.session_id` 为空**：回退重跑会按 `session_missing` 失败。 | 已关闭（2026-12-11）：两库已重建，无历史未终态行；保留 `session_missing` 显式失败，不回填不迁移。 |
| OQ-43 | **回退续跑 session 与 task-space 不一致**：续跑保留旧 session，task-space 文件可能已变化。 | 已关闭（2026-12-11，用户裁决）：重入时 task-space 会被其它流程追加内容，属预期；继续续跑上一轮 session，不加提示、不登记风险。 |
| OQ-44 | **MCP 对外形态**：把 AgentFlow 能力开放为 MCP 服务时，MCP server 归编排层、UI 层还是独立 sidecar？协议版本、鉴权、多租户与工具范围如何定？ | 调研中（工序 `2026-12-11-mcp-platform-service`）：2026-12-11 已定落点为编排层 `CMP-mcp-gateway`；按团队内部受控环境接受 v1 无鉴权仅 localhost；工具范围为只读+运行+工作流/专家/Skill 写入+`run_decide`（契约级人工门禁+审计）；评审结论「通过（内部受控环境）」。2026-12-26 复核其他模块更新（工作区、运行队列、触发器/预定义任务、组件更名）后已修订提案，待 P1 确认 `D-01`～`D-05`、`D-12`（run_start 幂等键）与工作区/调度 server 口径。见 [`reassessment.md`](../works/2026-12-11-mcp-platform-service/reassessment.md)。 |
