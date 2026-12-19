---
layer: works
module: global
status: closed
updated: 2026-12-19
procedure: 2026-12-17-client-workspace-management
level: P1
---

# 结果：客户端工作区管理（编排侧）

## 1 结论

编排侧按 P1 确认的设计完成实现与验证：

- 新增 `CMP-client-workspace` 组件与 `workspace` 表（迁移 `0003_workspace.sql`）；按 client 登记工作区（名称 + 绝对路径），名称与路径各自唯一。
- 新增 `API-63`–`API-68`：工作区列表/登记/解除登记，以及 client 目录浏览、文本读取、一级空目录创建。目录操作要求 client 已 poll 并声明 `workspace-files`；登记/列表/解除登记与 client 在线状态解耦。
- `CMP-observability-client` 实现 `ClientWorkspaceFiles` 端口（`/workspace/files`、`/workspace/files/content`、`/workspace/directories`）；目标解析、Bearer、超时与错误映射复用现有 client HTTP 适配器。
- 发起运行接口保持 `workspacePath`：UI 可从工作区列表取 `path` 提交；本轮未引入 `workspaceId`。
- client 支撑接口与 UI 入口按交接件在各自仓库实现；本仓库不改那两个仓库。

## 2 变更清单

| 范围 | 变更 |
|---|---|
| 数据库 | 新增 [`0003_workspace.sql`](../../../db/migrations/0003_workspace.sql)：`workspace` 表、主键、名称/路径唯一约束、client 索引与检查约束；22 张业务表、3 个迁移 |
| `CMP-kernel` | 新增 `WorkspaceConflictError`/`workspace_conflict`、`ClientWorkspaceFiles` 端口，把 clientId 校验抽到共享 `ensureClientId`，供实例与工作区组件复用 |
| `CMP-client-workspace` | 新增 [`service.ts`](../../../src/components/client-workspace/service.ts)、[`store.ts`](../../../src/components/client-workspace/store.ts)、[`validate.ts`](../../../src/components/client-workspace/validate.ts)、[`types.ts`](../../../src/components/client-workspace/types.ts)、[`index.ts`](../../../src/components/client-workspace/index.ts) |
| `CMP-observability-client` | [`adapter.ts`](../../../src/components/observability-client/adapter.ts) 扩展工作区文件方法；DTO 映射拆到 [`mappers.ts`](../../../src/components/observability-client/mappers.ts) 以控制适配器体积 |
| `CMP-http-gateway` | 新增 [`routes/client-workspace.ts`](../../../src/components/http-gateway/routes/client-workspace.ts)、`app.ts`/`routes/types.ts` 路由与依赖注入、`fields.ts` 字段白名单、`respond.ts` 错误映射、[`openapi.yaml`](../../../src/components/http-gateway/openapi.yaml) 6 个 operation 与 8 个 schema |
| 组合根 | [`main.ts`](../../../src/main.ts) 创建并注入 `clientWorkspaceService` |
| 测试 | 新增 [`client-workspace.test.ts`](../../../tests/components/http-gateway/client-workspace.test.ts)（`TC-CWS-001`～`004`）；扩展适配器、OpenAPI、字段白名单、表结构、迁移与架构测试 |
| 文档 | 新增 `REQ-0009`、`SCN-0310`、`CMP-client-workspace` 规格；更新 kernel/http-gateway/observability-client/platform/skill 规格、architecture、README、roadmap、risks；新增 client/UI 交接件 |

## 3 验证结果

| 命令/检查 | 结果 |
|---|---|
| `bun run typecheck` | 通过 |
| `bun test --max-concurrency=1` | 515 pass / 1 skip / 0 fail（62 个文件，5262 个 expect） |
| `bun run docs:index` / `bun run docs:check` | 23 个场景，索引最新 |
| `bun run quality:report` | 违规 0 条；工具健康 8/8；本轮新增的圈复杂度、重复块与文件超长项已消除 |
| `tests/components/http-gateway/client-workspace.test.ts` | 4 pass（`TC-CWS-001`～`004`） |
| `tests/components/observability-client/adapter.test.ts` | 8 pass（含工作区文件面新增用例） |
| dev 3101 服务 | `/healthz` → `{"status":"ok","database":"up"}`；`/openapi.yaml` 的 `x-api-count=74`、75 个 operation、56 个 path，含 `/api/v1/clients/{clientId}/...`；未登记 client 查询返回 404；监听器已按代码改动自动 reload |

场景测试：

| ID | 覆盖 |
|---|---|
| `TC-CWS-001` | 省略 `path` 从 home 列目录；指定绝对路径传递；读取文本并返回 `content/encoding/binary/truncated`；适配器端口收到正确 `clientId`/`path` |
| `TC-CWS-002` | 建一级目录、登记工作区、列出、解除登记；解除登记只删记录，不触发 client 调用 |
| `TC-CWS-003` | client 未 poll/未声明能力时目录操作 409；登记/列表在离线状态仍可用；能力出现后目录操作恢复 |
| `TC-CWS-004` | 未知 client 404、非法名称/路径 400、重复名称/路径 409 且 `details.field` 正确、未知工作区 404、client 403/404/409 透传、client 不可达 504 |

补充验证：`tests/db/schema.test.ts` 验证 `workspace` 表与唯一索引；`tests/components/platform/db.test.ts` 验证迁移跳过清单含 `0003_workspace.sql`；`tests/components/http-gateway/openapi.test.ts` 与 `openapi-fields.test.ts` 验证计数、schema 与请求字段白名单；`tests/architecture.test.ts` 验证新组件依赖与无环。

## 4 结论落点

| 内容 | 落点 |
|---|---|
| 需求 | [`REQ-0009`](../../requirements/REQ-0009-client-workspace-management.md)，`delivered` |
| 场景 | [`SCN-0310`](../../design/scenarios/workflow-orchestration/client-workspace-management/client-workspace-discovery-and-registration/scenario.md)，`verified` |
| 契约 | [`openapi.yaml`](../../../src/components/http-gateway/openapi.yaml)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) §4.1.2/§5.10 |
| 组件规格 | [`client-workspace/spec.md`](../../design/components/client-workspace/spec.md)、[`kernel/spec.md`](../../design/components/kernel/spec.md) §3.10、[`observability-client/spec.md`](../../design/components/observability-client/spec.md) §3 |
| 实现 | [`client-workspace/`](../../../src/components/client-workspace/)、[`observability-client/`](../../../src/components/observability-client/)、[`http-gateway/routes/client-workspace.ts`](../../../src/components/http-gateway/routes/client-workspace.ts) |
| 设计 | [`proposal.md`](proposal.md) |
| 评审 | [`review.md`](review.md)，blocker 0 / decision 6 / hold 5 |
| 交接 | [`client-handoff.md`](client-handoff.md)、[`ui-handoff.md`](ui-handoff.md) |
| 排期 | [`roadmap.md`](../../plan/roadmap.md) 近期完成 |

## 5 偏差与待办

- **跨项目进展**：client 已于 2026-12-19 按最终契约实现 `/workspace/*`、配置开关与 `workspace-files` 能力声明；编排侧收敛与真实联调见 [`2026-12-19-workspace-files-convergence`](../2026-12-19-workspace-files-convergence/brief.md)。UI 仍需按 [`ui-handoff.md`](ui-handoff.md) 接入工作区入口、目录浏览/登记与发起运行选择器。
- **真实 client 联调**：原工序在测试中用 `ClientWorkspaceFiles` 替身端口验证；client 实现后由 2026-12-19 收敛工序补真实 client 工作区文件面与 `API-66`–`API-68` 联调。
- **端口方法命名**：实现用 `readWorkspaceFile` 避免与 `ClientRunFiles.readFile` 的适配器类型冲突；服务接口保持 `readFile`。
- **启动接口未改**：未增加 `workspaceId`；UI 以列表 `path` 提交现有 `workspacePath`。
- **未做**：工作区改名/标签/默认工作区、Harness 解绑后的孤儿记录清理、文件写入/改名/删除/上传/下载、git/容器布局校验、鉴权与多租户。
- **质量提示**：`quality:report` 仍有既有阈值 WARN（非本次新增违规）；`quality:gate` 未作为本次合并门禁。
- **风险登记**：任意可读路径暴露记为 `R-007`，按用户选择接受，生产暴露前必须补鉴权或收敛范围。
