---
layer: plan
module: global
status: current
updated: 2026-12-26
---

# 路线图

## 里程碑

| 里程碑 | 内容 | 状态 | 关联 |
|---|---|---|---|
| M0 | 项目初始化：技能安装、五态文档树、git 仓库 | 已完成（2026-10-23） | `history/decisions/2026-10-23-project-init.md` |
| M1 | 项目边界：本仓库只提供 HTTP API，不做 UI；UI 为独立项目 | 已关闭（2026-10-25） | `history/decisions/2026-10-25-project-boundary-and-open-questions.md` |
| M2 | 架构规格：运行形态、ACP 执行模型、模块切分；技术栈 D0 已定（Bun + PostgreSQL），仅在实际运行需求出现时启动 | 待排（按需启动） | `design/architecture.md` |
| M3 | 首批需求与场景：按实际需求提炼 `REQ` / `SCN` | 格式试点（2026-10-25） | `design/scenarios/`、`history/works/2026-10-25-scenario-index-pilot/` |
| M4 | 首个可运行工序：最小端到端链路 + 验收场景（B1 资产注册中心为其前置，已完成） | 待排 | `works/` |

## 工序与依赖

- 一个 `REQ` 同一时刻只允许一个在办工序；开工 = 建 `docs/works/<工序>/` + 写 `brief.md` 并引 `REQ-xxxx`。

**在办工序**

- `2026-12-23-image-preview`（P2）：`REQ-0012` 运行/工作区文件图片原始字节预览；client 施工提案与编排侧 `API-69`/`API-70` 已交付，编排侧全量测试通过并产出 UI 交接；待用户转交 client 完成 `O-12`/`W-04` 与真实图片联调。见 [`client-proposal.md`](../works/2026-12-23-image-preview/client-proposal.md)、[`ui-handoff.md`](../works/2026-12-23-image-preview/ui-handoff.md)、[`brief.md`](../works/2026-12-23-image-preview/brief.md)。
- `2026-11-17-ui-observability-layer`（P1，跨项目 UI 设计/已确认）：UI 文件/会话 Tab + BFF 流式 proposal 与调测 runbook；已确认方案 A/EventSource/30s，待 UI 项目实现与场景编号。见 [`proposal.md`](../works/2026-11-17-ui-observability-layer/proposal.md)、[`debug-runbook.md`](../works/2026-11-17-ui-observability-layer/debug-runbook.md)。
- `2026-11-17-client-ui-handoff`（P2，跨项目交接，不绑定 REQ）：client 残余修复 + UI BFF 流式/文件 Tab/会话 Tab 任务清单；无 UI 核心联调已通过（文件、运行中 session/O-11、完成后 session/SSE、confirm/end、client 停机 504）。见 [`handoff.md`](../works/2026-11-17-client-ui-handoff/handoff.md)、[`E2E 输出`](../works/2026-11-17-client-ui-handoff/probe/e2e-core-output.txt)。
- `2026-11-17-run-file-browser`（P1，剩余 UI/scenario）：orchestrator 文件/session 产品 API 已实现；剩余 UI 文件 Tab、UI BFF 流式、`SCN-0305`/`SCN-0303` 场景登记。见 [`brief.md`](../works/2026-11-17-run-file-browser/brief.md)、[`集成结果`](../works/2026-11-17-client-observability-integration/result.md)。
- M2 只产出裁定与规格，不写实现代码；M2 是 P1，人参与切分与契约评审后才可编码。
- 跨项目依赖：`T-RUN-09` 联调需 `agent-flow-client` 先同步 `executor-http-v3` 副本并实现 v3（task-space、`P-04`/`P-05`、归档、协议 3）。该工作不在本仓库工序表内，已在 client 仓库建立交接工序 [`2026-11-12-contract-v3-handoff`](../../../agent-flow-client/docs/works/2026-11-12-contract-v3-handoff/brief.md)。
- 无用户旅程的技术债 / 文档活走旁路，不进 `requirements/`。
- B1 是基础设施工序（无 UI 改动；UI 为独立项目），按旁路处理，不建 `REQ`/`SCN`，`brief.md` 为锚点；追溯方式已在 `implementation-plan.md` §9 落为默认旁路。
- 已知欠账：无 CI 门禁；文档校验目前只有场景索引（`docs:check`），完整文档树校验待补。

## 近期完成
- `2026-12-23-scheduled-tasks`（P1，2026-12-26 模型修订）：新增 `CMP-trigger` 与 `CMP-predefined-task`；预定义任务可跨触发器复用，触发器内维护任务绑定，绑定只存引用与启停；五种定时周期、持久触发事实、触发执行记录与手动执行（`API-71`–`API-87`，迁移 `0006`）；`SCN-0314`/`SCN-0315` verified、`REQ-0013` delivered；566 pass / 1 skip、quality 0 违规、本机 dev `/healthz` 与 `/openapi.yaml` 已含本次版本。见 [`result.md`](../works/2026-12-23-scheduled-tasks/result.md)、[`review.md`](../works/2026-12-23-scheduled-tasks/review.md)、[`UI 交接`](../works/2026-12-23-scheduled-tasks/ui-handoff.md)。
- `2026-12-23-run-list-queue-order`（P2）：`API-44` 增加 `clientId`/`workspacePath` 过滤与 `sort=queue`，按真实执行顺序返回当前工作区 `running + queued`；取消沿用既有接口；`SCN-0316` verified、`REQ-0014` delivered，543 pass / 1 skip、quality 0 违规；UI 交接见 `ui-handoff.md`。见 [`result.md`](../works/2026-12-23-run-list-queue-order/result.md)。
- `2026-12-21-workspace-run-scheduling`（P1）：同工作区多 run 排队、人工等待释放执行位、答复优先与跨工作区并发（`REQ-0011`）；组件更名 `CMP-run-orchestrator`；迁移 `0004`/`0005`；`SCN-0312` verified、`REQ-0011` delivered，530 pass / 1 skip、quality 0 违规；`/healthz` 与 `/openapi.yaml` 已含 `RunState.queued`、无 `run_conflict`。见 [`result.md`](../works/2026-12-21-workspace-run-scheduling/result.md)。
- `2026-12-19-workspace-files-convergence`（P2，编排侧）：client 完成工作区文件面后，适配器 JSON 上限 2 MiB → 8 MiB（含 1 MiB 引号文本联调）、同步 `executor-http-v3` 的 `workspace-files` 能力声明，并在真实 client HTTP 面与运行中 dev client serve 完成 `API-63`–`API-68` 联调；516 pass / 1 skip、quality 0 违规。见 [`result.md`](../works/2026-12-19-workspace-files-convergence/result.md)、[`client 契约`](../../../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md)。
- `2026-12-17-client-workspace-management`（P1，编排侧）：新增 `CMP-client-workspace` 与 `workspace` 表，落地工作区登记/列表/解除与 client 目录浏览/读文本/建目录（`API-63`–`API-68`）；`SCN-0310` verified、`REQ-0009` delivered，515 pass / 1 skip、quality 0 违规；client 已实现并完成联调，UI 入口待接入。见 [`result.md`](../works/2026-12-17-client-workspace-management/result.md)、[`client-handoff.md`](../works/2026-12-17-client-workspace-management/client-handoff.md)、[`ui-handoff.md`](../works/2026-12-17-client-workspace-management/ui-handoff.md)。
- `2026-12-18-run-list-intent-preview`（P2，后端）：`RunSummary` 增加列表提交内容预览 `intentPreview`（单行纯文本、≤160 个 Unicode 码点，来源 `workflow_run.intent_markdown`）；`SCN-0311` verified、`REQ-0010` delivered，506 pass / 1 skip、quality 0 违规；UI 两行条目由 `agent-flow-ui` 按提案接入。见 [`result.md`](../works/2026-12-18-run-list-intent-preview/result.md)。
- `2026-12-11-run-node-prompt-observability`（P2）：`RunDetail.intentMarkdown` 与 `API-62` 节点历次提示词落地；`SCN-0309` verified、`REQ-0008` delivered，无迁移，493 pass / 1 skip、quality 0 违规；UI 按该契约接 live。见 [`result.md`](../works/2026-12-11-run-node-prompt-observability/result.md)、[`design.md`](../works/2026-12-11-run-node-prompt-observability/design.md)。
- `2026-12-11-oq-cleanup`（P1）：26 条开放问题全部关闭；执行面契约澄清 C-05 终止范围、`timeout` 超时码、摘要不重试与 `downloadUrl`；catalog 列表批量化与调度器取消超时结算落地；485 pass / 1 skip、quality 0 违规。见 [`result.md`](../history/works/2026-12-11-oq-cleanup/result.md)、[`决策记录`](../history/decisions/2026-12-11-oq-cleanup-decisions.md)。
- `2026-12-10-run-visibility-pagination`（P2）：运行列表隐藏（`workflow_run.hidden` + `API-61` `PATCH /runs`）与后端分页/多状态筛选契约落地；`SCN-0308` verified、`REQ-0007` delivered，479 pass / 1 skip、quality 0 违规；UI 可见性已接，UI 服务端分页未实现（`OQ-9` 未裁定）。见 [`result.md`](../works/2026-12-10-run-visibility-pagination/result.md)、[`ui-handoff.md`](../works/2026-12-10-run-visibility-pagination/ui-handoff.md)。
- `2026-12-08-workflow-bundle`（P1）：`REQ-0006` 工作流整体导出/导入落地；新增 `CMP-bundle`、`API-59`/`API-60`，Skill zip 改用 `fflate` 并新增包导入契约；`SCN-0104` verified、`REQ-0006` delivered，474 pass / 1 skip、quality 0 违规。见 [`result.md`](../works/2026-12-08-workflow-bundle/result.md)。
- `2026-12-03-db-baseline-squash`（P1）：0001–0016 折叠为单基线；备份后重建 `agentflow`/`agentflow_local`，发 0.6.7 并部署 local；schema diff 一致，458 pass / 1 skip。见 [`result.md`](../works/2026-12-03-db-baseline-squash/result.md)。
- `2026-11-27-run-reentry-context`（P2）：回退重跑续跑同节点上一轮 session，prompt 去专家块、只留 `[本次进入]`（第 N 次进入 + 驳回原因）；人工确认续跑同规则；缺 session 按 `session_missing` 失败。`REQ-0005` delivered，`SCN-0302`/`SCN-0303` 断言同步，458 pass / 1 skip。见 [`result.md`](../works/2026-11-27-run-reentry-context/result.md)。
- `2026-11-21-expert-workflow-filter`（P2）：`GET /experts` 增加可重复 `workflowId` 过滤，专家管理页可按流程查询；`REQ-0004` delivered，`SCN-0001` verified，455 pass / 1 skip。见 [`result.md`](../works/2026-11-21-expert-workflow-filter/result.md)。
- `2026-11-19-run-start-images`（P1）：`REQ-0003` 启动运行图片初始资料；提交时上传 + client 拉取 + prompt 清单，`SCN-0307` verified、`REQ-0003` delivered，端到端验证通过。见 [`result.md`](../history/works/2026-11-19-run-start-images/result.md)、[`proposal.md`](../history/works/2026-11-19-run-start-images/proposal.md)、[`client 提案`](../history/works/2026-11-19-run-start-images/client-proposal.md)、[`UI 提案`](../history/works/2026-11-19-run-start-images/ui-proposal.md)。
- `2026-11-18-run-asset-detach`（P1）：终态 run 脱钩，历史 run 不再阻止删除工作流/Harness/专家；快照列与 `RunDetail.graph` 落地，`OQ-30` 关闭；迁移 `0013` 已应用，432 个测试通过。见 [`result.md`](../works/2026-11-18-run-asset-detach/result.md)。
- `2026-11-18-test-data-cleanup`（P1）：已清理 E2E + SP-TEST-01；workflow 12→4、expert 20→12、harness 9→1、run 38→27、artifact 200→182；单智能体任务保留；已备份并 quarantine。见 [`result.md`](../works/2026-11-18-test-data-cleanup/result.md)。
- `2026-11-17-client-observability-fix-verification`（P2）：client P0/P1 修复复验通过；长 SSE 16.5s、Last-Event-ID、run_gone 410、session meta、raw Accept-Ranges 通过；残余 CF-07/09/15 转 client。见 [`result.md`](../works/2026-11-17-client-observability-fix-verification/result.md)。
- `2026-11-17-client-observability-integration`（P1）：orchestrator 对接 client 观测面（文件 + session，含 O-11 SSE）；6 个产品 API、适配器、poll URL/runId；416 测试通过、quality 0 违规、真实探针通过。见 [`result.md`](../works/2026-11-17-client-observability-integration/result.md)。
- `2026-11-17-client-observability-verification`（P2）：client 观测面 v1 契约验证完成；observer/files/runs 20/20，真实 HTTP 探测通过；核心无 blocker，客户端重连/保留/health 等缺口转 Hold。见 [`result.md`](../works/2026-11-17-client-observability-verification/result.md)。
- `2026-11-12-expert-skill-slug-guard`（P2）：专家装配入口拒绝同一专家内 Skill `slug` 重复（新 `SkillSlugReader` 端口），避免坏装配到 client 才报 `invalid_skill_format`；`OQ-33` 关闭。见 [`history/works/2026-11-12-expert-skill-slug-guard/result.md`](../history/works/2026-11-12-expert-skill-slug-guard/result.md)。
- `2026-11-12-drop-instance-blocked`（P2）：删除实例 `blocked` 状态，工作区失败直接重跑。见 [`history/works/2026-11-12-drop-instance-blocked/result.md`](../history/works/2026-11-12-drop-instance-blocked/result.md)。
- `2026-11-12-skill-slug`（P1）：技能增 `slug`，`SKILL.md` 的 `name` 与下载文件名改用系统标识。见 [`history/works/2026-11-12-skill-slug/result.md`](../history/works/2026-11-12-skill-slug/result.md)。
- `2026-11-11-workflow-run-orchestration`（P1）：run 编排、执行面契约 v3、DSL 7 类节点、session-log 与归档；`SCN-0301`–`SCN-0304` verified。见 [`history/works/2026-11-11-workflow-run-orchestration/result.md`](../history/works/2026-11-11-workflow-run-orchestration/result.md)。
- `2026-11-11-scheduler-layer-implementation`（P1）：调度层、实例、三端点、制品供给与派生状态。见 [`history/works/2026-11-11-scheduler-layer-implementation/result.md`](../history/works/2026-11-11-scheduler-layer-implementation/result.md)。
- `2026-11-11-executor-joint-debug`（P2）：与 client 真实联调，登记 → 派发 → 执行 → 结算链路打通；`stop` 无外部触发面的问题已由运行取消端点（`API-45`）覆盖。见 [`history/works/2026-11-11-executor-joint-debug/result.md`](../history/works/2026-11-11-executor-joint-debug/result.md)。
- `2026-11-10-node-registry-implementation`（P2）：`client_id`/`client_token`、`API-41`、节点目录与凭据落库。见 [`history/works/2026-11-10-node-registry-implementation/result.md`](../history/works/2026-11-10-node-registry-implementation/result.md)。
- `2026-11-12-dev-executor-self-enroll`（P1）：开发期执行面身份旁路 + 节点自注册（`EXECUTOR_AUTH=off`、`X-Client-Id`、首见建节点行），client 已按提案实现并实测自动登记在线；同时修掉 RESTRICT 类删除冲突的 500。见 [`history/works/2026-11-12-dev-executor-self-enroll/result.md`](../history/works/2026-11-12-dev-executor-self-enroll/result.md)。
- `2026-11-12-client-skill-package-304`（P3，外部仓库缺陷）：带技能包的 run 100% 失败于 `download_failed: 304 但本地无缓存`；定位为客户端缓存未命中仍发 `If-None-Match`，提案交 `agent-flow-client` 修复并已落地（客户端用例 12/12，真实运行不再报该错）。收口后暴露下一层问题：技能包 `SKILL.md` 的 `name` 为中文、执行端要求 kebab-case，转 `OQ-31`。见 [`history/works/2026-11-12-client-skill-package-304/result.md`](../history/works/2026-11-12-client-skill-package-304/result.md)。
- `2026-11-10-scheduler-layer-design`（P1）与 `2026-11-10-harness-node-registry`（P2）：设计工序已收口归档。调度层按 `executor-http-v2` 落 3 组件切分、执行面 6 张场景与组件规格；其中 **失败/超时结果不自动重派**（2026-11-11 用户裁决，只保留未回报的 `S-02` 回队）。节点目录按「Harness 即节点目录、管理员维护」落第一期。见 [`history/works/2026-11-10-scheduler-layer-design/result.md`](../history/works/2026-11-10-scheduler-layer-design/result.md)、[`history/works/2026-11-10-harness-node-registry/result.md`](../history/works/2026-11-10-harness-node-registry/result.md)。

- `2026-11-03-client-boundary`：边界与职责设计收口归档。产品侧确认当时**没有智能体客户端真实执行负载数据**，注册/心跳/租约/session 绑定/清理回执/幂等键等交互预设属过度设计，已被契约 v2 的 at-least-once 模型替换；保留职责、所有权与决策归属。结论见 [`result.md`](../history/works/2026-11-03-client-boundary/result.md)，与 v2 的逐条冲突见 [`v2-alignment.md`](../history/works/2026-11-03-client-boundary/v2-alignment.md)。

- `2026-11-10-executor-contract-v2` 及配套评审：执行面契约 v2 收口，正文移入 [`design/contracts/executor-http-v2.md`](../history/works/2026-11-10-executor-contract-v2/executor-http-v2.md)。client 已按契约完成实现；调度器侧用桩服务做了 57 项接口断言（55 通过），2 项 client 偏离（总超时错误码、技能包摘要不匹配未重试）与 2 项契约边界（`C-05` 终止范围、400 双语义）等共 8 项转 [`open-questions.md`](open-questions.md) `OQ-12`–`OQ-19`。结论见 [`result.md`](../history/works/2026-11-10-executor-contract-verification/result.md)，验证报告见 [`verification.md`](../history/works/2026-11-10-executor-contract-verification/verification.md)。`2026-11-05-scheduler-contract-review`、`2026-11-07-client-architecture-review`、`2026-11-10-execution-semantics-review` 的对象均已被 v2 替换或吸收，同期收口归档。

- `2026-10-30-quality-refactor`：代码质量基线从 80 条违规降到 0，组件与 service/store 工厂完成结构拆分；迁移历史拍扁为单一 `0001_baseline.sql`。`bun run check` 273 pass、`quality:gate` 通过。结论见 [`result.md`](../history/works/2026-10-30-quality-refactor/result.md)。
- `2026-10-30-workflow-contract-boundary`：工作流契约边界收敛——创建必须提交合法图，拓扑/绑定错误阻断写入，`layout` / `viewport` 归前端并透明持久化；评审 blocker 0 / decision 3 / hold 0。结论见 [`result.md`](../history/works/2026-10-30-workflow-contract-boundary/result.md)。
- `2026-10-29-workflow-viewport`：画布视口作为 `WorkflowGraph.viewport` 随当前定义保存，详情、DSL 往返与复制均保留；不新增表、列或端点。结论见 [`result.md`](../history/works/2026-10-29-workflow-viewport/result.md)。
- `2026-10-29-tech-debt-cleanup`：架构护栏、死代码与网关拆分；`app.ts` 从 845 行降到 122 行，47 个业务端点不变，6 项 hold 已转 `open-questions`。结论见 [`result.md`](../history/works/2026-10-29-tech-debt-cleanup/result.md)。
- `2026-10-28-skill-package`：Skill 原地重建为 zip 包 + 数据库 brief + 草稿保存，15 个 Skill 端点；当时的 4 个迁移后续已由质量重构拍扁为单一基线。结论见 [`result.md`](../history/works/2026-10-28-skill-package/result.md)。
- `2026-10-24-db-backend-infra`：B1 资产注册中心（Harness/工具/Skill/专家）已完成。29 个业务端点 + `/healthz`、16 张表迁移、种子与测试已交付（后续专家聚合工序补到 30 个业务端点）；用户直接要求实现，`T-B1-D05` 门据此通过。结论见 [`result.md`](../history/works/2026-10-24-db-backend-infra/result.md)，契约见 [`http-gateway/spec.md`](../design/components/http-gateway/spec.md) 与 [`openapi.yaml`](../../src/components/http-gateway/openapi.yaml)。
- `2026-10-25-api-swagger`：在 B1 上补 `GET /docs` Swagger UI 与 `GET /openapi.yaml`，静态资源 vendor，不改业务端点与数据库。结论见 [`result.md`](../history/works/2026-10-25-api-swagger/result.md)。
- `2026-10-25-runtime-openapi-export`：把 OpenAPI 资产从 `docs/design/` 移入 `CMP-http-gateway`，补齐 30 个 operation 与 48 个 schema 的说明，运行时 `/docs`、`/openapi.yaml` 不变。结论见 [`result.md`](../history/works/2026-10-25-runtime-openapi-export/result.md)。
- `2026-10-25-core-config`：把配置从 `CMP-platform` 拆到 `CMP-config`，支持 `default.toml` / `local.toml` / `process.env` 合并与校验；组件数 8 → 9，默认端口仍为 3000。结论见 [`result.md`](../history/works/2026-10-25-core-config/result.md)。
- `2026-10-25-expert-aggregate-write`：专家创建即装配、`PATCH /experts/{id}` 聚合部分更新；一次事务、一次 `revision`，保留原 `PUT` 与装配端点。结论见 [`result.md`](../history/works/2026-10-25-expert-aggregate-write/result.md)。
- `2026-10-25-list-read-model`：列表直接补 `SkillListItem.triggers`、`ExpertListItem.skills`（前 3 个 `{id,name}`）、`ToolListItem.description`；不引入 BFF 富化或前端 N+1。结论见 [`result.md`](../history/works/2026-10-25-list-read-model/result.md)。
- `2026-10-26-skill-contract-v2`：Skill 契约拆成管理面与编排面——`description`（1–400）合并原 `summary` + `triggers`，新增 `GET /skills/{id}/document` 输出 markdown 全文（ETag/304）；迁移删除 `skill_trigger`，业务端点 30 → 31。展示端重构不在本仓库；后续 Skill 包工序已把写路径改为 zip 包 + 草稿。结论见 [`result.md`](../history/works/2026-10-26-skill-contract-v2/result.md)。
- `2026-10-28-workflow-definition`：B3 工作流定义已实现——三张表、`CMP-workflow`、catalog/expert/kernel 增量、10 个 HTTP 端点、OpenAPI 与契约测试；B4 运行/实例与 UI 未做。结论见 [`result.md`](../history/works/2026-10-28-workflow-definition/result.md)。
- `2026-10-25-scenario-index-pilot`：建立首个场景「智能体能力资产 / 专家能力定义与装配 / 专家定义与装配管理」，分配 `TC-EXP-001`～`TC-EXP-004`，新增场景索引生成器与 `docs:index` / `docs:check`。场景保持 `designed`，未宣称完整 CRUD 验收。结论见 [`result.md`](../history/works/2026-10-25-scenario-index-pilot/result.md)。
- 2026-11-02：`docs/works/` 中已收口的 `2026-10-25-scenario-index-pilot`、`2026-10-26-skill-contract-v2`、`2026-10-28-skill-package`、`2026-10-29-tech-debt-cleanup`、`2026-10-29-workflow-viewport`、`2026-10-30-workflow-contract-boundary`、`2026-10-24-agentflow-execution-concept` 已整目录归档到 `history/works/`，frontmatter 改为 `frozen`；其中概念工序原在 result 中记为「不归档」，本次按 `doc-layout-spec` 生命周期统一归档，失效说明见其 result。归档件只作历史证据，不作设计依据。
- 后续不预置 M2/M4 的答案；实际运行需求出现时再启动对应工序。B1+B3 覆盖控制面资产注册与工作流定义；执行面契约 v3 已冻结并由 client 实现；调度器、运行编排与观测面已实现。B4 运行实例与任务来源已由 `REQ-0001` 落地。2026-12-11 清理后无跨工序开放问题，见 [`open-questions.md`](open-questions.md)。
