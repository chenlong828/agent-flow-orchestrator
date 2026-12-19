---
layer: works
module: global
status: closed
updated: 2026-12-19
procedure: 2026-12-17-client-workspace-management
level: P1
---

# P1 评审：客户端工作区管理（编排侧）

> 评审对象：本次 diff、[`proposal.md`](proposal.md) 与 `SCN-0310`。档位定义见 `arch-design-spec` 第 8 步。
> 2026-12-17 第一次人工确认组件切分、启动契约与登记校验；2026-12-19 用户确认剩余默认口径并授权实现。评审边界是编排侧：client 文件接口与 UI 入口按交接件在各自仓库实现。

## 1 结论

**通过（编排侧边界）**。blocker 0；decision 6 已落契约/规格/测试；hold 5 已写明去向或不阻塞理由。编排侧实现与验证完成，client/UI 交接待对方仓库实现。

## 2 Blocker

无。

## 3 Decision now

| ID | 决策 | 备选与否决理由 | 落点 |
|---|---|---|---|
| `D-01` | 新增 `CMP-client-workspace` 拥有 `workspace` 表与工作区用例，`CMP-observability-client` 仅做 client HTTP 适配 | 塞进 `CMP-instance`/`CMP-run`/`CMP-harness` 会混合派发实例、运行、资产注册与工作区生命周期；工作量分散到多个组件 | [`client-workspace/spec.md`](../../design/components/client-workspace/spec.md) §1/§4；`tests/architecture.test.ts` |
| `D-02` | API 以 `/clients/{clientId}` 为父资源；client 身份来自 Harness 的 `clientId` 绑定，未绑定返回 404 | `/harnesses/{harnessId}` 会随 Harness 换绑改变工作区归属；工作区属于 client 而 Harness 是可换绑的登记资产 | [`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) §4.1.2；`API-63`–`API-68` |
| `D-03` | 不改 `POST /workflows/{id}/runs`；工作区列表提供 `path`，UI 作为现有 `workspacePath` 提交 | 引入 `workspaceId` 会让 run 新增工作区读依赖与兼容窗口；当前需求不要求服务端强制登记 | [`proposal.md`](proposal.md) §7/§11；[`ui-handoff.md`](ui-handoff.md) |
| `D-04` | 登记只校验名称/路径形状与唯一性，不调用 client、不检查目录存在；client 离线也可登记/列出/解除 | 登记时同步校验会让管理面依赖 client 在线并引入 504 语义；可访问性由浏览与发起运行验证 | [`client-workspace/spec.md`](../../design/components/client-workspace/spec.md) §3.2；`TC-CWS-003` |
| `D-05` | client 文件面复用观测面 HTTP base、Bearer 与 loopback 规则；能力 token `workspace-files`，默认关闭；只读浏览 + 一级 `mkdir`；最终客户端契约由 client 维护 | 新增独立 URL/第二套鉴权会增加发现与配置成本；把 `mkdir` 塞进只读观测面会混淆契约边界；默认开启会让任意路径读取直接暴露 | [`client-handoff.md`](client-handoff.md) §1–§4；[`client-workspace/spec.md`](../../design/components/client-workspace/spec.md) §3.2；`R-007` |
| `D-06` | 内核端口方法名用 `readWorkspaceFile`（服务仍暴露 `readFile`）；`workspace_conflict` 独立错误码；`workspace` 表无外键、名称/路径各唯一、`created_by` 可空 | 与 `ClientRunFiles.readFile` 同名会让同一适配器类型冲突；复用 `name_conflict`/`binding_conflict` 会掩盖工作区语义；client 无独立表，不建外键与既有 `instance.client_id` 一致 | [`kernel/spec.md`](../../design/components/kernel/spec.md) §3.1/§3.10；`0003_workspace.sql`；[`client-workspace/spec.md`](../../design/components/client-workspace/spec.md) §2 |

## 4 Verified sound

| 检查 | 证据 | 结果 |
|---|---|---|
| 组件与依赖 | `tests/architecture.test.ts`：新组件仅允许额外读 `harness`/`scheduler`；无循环、无跨组件 store、无 Bun 文件 API/直接 fetch；`http-gateway` 只调服务，不读表 | 通过 |
| 数据与迁移 | `tests/db/schema.test.ts`：22 张表、3 个迁移、`workspace` 6 列、主键、名称/路径唯一索引与 client 索引；`tests/components/platform/db.test.ts` 迁移跳过清单含 `0003` | 通过 |
| HTTP 契约 | `tests/components/http-gateway/client-workspace.test.ts` 的 `TC-CWS-001`～`004` 覆盖列表/浏览/读文本、建目录/登记/解除、离线登记与能力门禁、非法输入/重复/client 错误；`openapi.test.ts` 与 `openapi-fields.test.ts` 覆盖 6 个 operation、DTO 与字段白名单 | 通过 |
| 适配器 | `tests/components/observability-client/adapter.test.ts` 覆盖 `/workspace/*` 的 GET/POST、路径参数、Bearer、4xx 与非法响应；DTO 映射拆到 `mappers.ts`，适配器主文件降到阈值内 | 通过 |
| 场景 | `SCN-0310` 状态 `verified`；`TC-CWS-001`～`004` 3 正 1 反通过 | 通过 |
| 全量回归 | `bun run check`：类型检查通过；`515 pass / 1 skip / 0 fail`（62 个文件，5262 expect）；`docs:check` 23 个场景、索引最新 | 通过 |
| 代码健康 | `bun run quality:report`：违规 0 条、工具健康 8/8；本轮引入的圈复杂度与重复块已降到阈值内；`quality:gate` 未作为合入门禁（存量 WARN 不影响本次结论） | 通过（本次未新增违规） |
| 安全边界 | 服务端不直接访问 client 文件系统；`ClientWorkspaceFiles` 端口由适配器实现；文件内容不落盘；风险 `R-007` 记录并接受 | 通过 |
| 兼容与回滚 | 全部为加法；不改旧表/旧端点/旧启动接口；旧 client 未声明能力时目录接口返回 409，不阻塞既有功能；回退应用代码即可停用新端点，迁移只向前保留 | 通过 |
| 跨项目边界 | 未改 `agent-flow-client`、`agent-flow-ui`；两仓交接件已产出 | 通过（交接件） |

## 5 Hold

| ID | 事项 | 不阻塞理由 | 去向 |
|---|---|---|---|
| `H-01` | client 实现 `/workspace/*`、配置开关与 `workspace-files` 能力，并与编排侧真实联调 | 用户 2026-12-17 选择「编排侧先做」；编排侧已用替身端口验证编排边界，真实联调在 client 实现后补 | [`client-handoff.md`](client-handoff.md)；client 仓库 |
| `H-02` | UI 工作区入口、目录树、登记与启动选择器 | 用户选择编排侧先做；本仓库不修改 UI；端点与 DTO 已冻结 | [`ui-handoff.md`](ui-handoff.md)；UI 仓库 |
| `H-03` | 启动接口的 `workspaceId`（可选/必填） | 当前 `workspacePath` 已满足选择需求；改动会引入 run → 工作区依赖与兼容窗口 | 后续需求另行立项 |
| `H-04` | 工作区改名/标签/默认工作区；Harness 解绑/删除后的孤儿记录清理 | 本轮没有更新端点与清理需求；记录按 clientId 归属，孤儿记录暂不影响其他功能 | 后续在 `plan/open-questions.md` 或新工序处理 |
| `H-05` | `client_observability_*` 错误族与适配器名对工作区文件面略偏；真实 client 联调后的限额/超时调整 | 命名改动会触及既有 `API-48`–`API-53` 错误码；限额沿用现有 2000/1 MiB 基线，待真实数据观察 | 命名债务与观察项，另立设计 |

> 2026-12-19 更新：`H-01` 的 client 实现已完成，编排侧 JSON 上限与契约收敛及真实联调见 [`2026-12-19-workspace-files-convergence`](../2026-12-19-workspace-files-convergence/brief.md)；`H-02` UI 仍待接入；`H-03`/`H-04`/`H-05` 保持上述边界。

## 6 评审清单

- [x] P1 组件切分与契约经人确认：2026-12-17 第一次确认；2026-12-19 最终确认（见 [`proposal.md`](proposal.md) §11）。
- [x] 契约 diff 已写：新增 6 个端点、8 个 DTO、`workspace` 表和 `workspace_conflict`；旧端点不变。
- [x] 兼容性：全部加法；旧 client/旧 UI 行为不变；回退应用代码即可。
- [x] 数据所有权：`workspace` 表只归 `CMP-client-workspace` 写；目录内容不落库。
- [x] 依赖规则：新组件只多读 `harness`/`scheduler`，不依赖 `run`/`instance`/`http-gateway`。
- [x] 测试计划已执行：场景 3 正 1 反、适配器、表结构、OpenAPI、架构与全量回归。
- [x] 安全风险已记录：`R-007`；client 文件面默认关闭、能力声明、Bearer/loopback、禁止写删。
- [x] 未改 client/UI 仓库；交接件已产出，真实 client 联调与 UI 工作在各自仓库。
- [x] `result.md` 已写，结论落点明确；client/UI 待办标注为 hold。
