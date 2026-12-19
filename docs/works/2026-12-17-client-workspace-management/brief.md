---
layer: works
module: global
status: closed
updated: 2026-12-19
procedure: 2026-12-17-client-workspace-management
level: P1
---

# 工序：客户端工作区管理（P1 设计）

## 1 背景

用户 2026-12-17 提出：在已有 client 注册之下增加工作区管理，复用 client 能访问的目录（默认从运行用户 home 起），以文件目录浏览的形式查看内部文件，也可以创建 workspaces 目录，之后发起任务时可以选择这些工作区。

需求卡见 [`REQ-0009`](../../requirements/REQ-0009-client-workspace-management.md)。用户已澄清：

- 本轮只做编排侧（`agent-flow-orchaster`）；client 的文件接口与 UI 的入口/选择器写成跨项目交接，不在本轮改那两个仓库。
- 工作区按 client 登记（名称 + 绝对路径）；可从 client 目录浏览中选择已有目录或新建目录；发起运行时从列表选择。
- 浏览范围是 client 运行用户可读的任意路径；home 只是默认起点；只读浏览 + 仅创建空目录。

当前事实：

- 工作区在编排侧只是 run 启动时传入的 `workspacePath` 绝对路径字符串；实例按 `(clientId, workspacePath)` 自动登记；编排不检查目录存在性，也没有工作区资源或列表。见 [`CMP-instance`](../../design/components/instance/spec.md)、[`CMP-run`](../../design/components/run/spec.md)。
- 无 `/clients` 资源；client 身份是 `harness.client_id`（唯一绑定，可由 `X-Client-Id` 开发期自注册）与实例/run 上的 `clientId`。见 [`CMP-harness`](../../design/components/harness/spec.md)、[`http-gateway`](../../design/components/http-gateway/spec.md)。
- client 只有 run 级只读文件接口 `O-09`/`O-10`：相对路径、限制在 run 的 task-space 或 workspace 内，不能浏览任意路径，也不能建目录。见 [`client-observability-v1`](../../../../agent-flow-client/docs/design/contracts/client-observability-v1.md)、[`REQ-0002`](../../requirements/REQ-0002-run-file-browsing.md)。
- 设计时（2026-12-17）：B2 Key/工作区未实现，15 个组件、21 张表、68 个产品业务端点；本轮新增 `CMP-client-workspace` 与 `workspace` 表后为 16 个组件、22 张表、74 个产品业务端点（2026-12-19）。

本工序的设计提案见 [`proposal.md`](proposal.md)。

## 2 本工序范围

| 做 | 不做 |
|---|---|
| `REQ-0009`、`SCN-0310`（归属待确认）、P1 提案与人工确认 | 在确认前写实现代码、改组件规格、改 OpenAPI、加迁移 |
| 编排侧工作区登记：表、组件、REST API、client 适配器 | 改 UI 或 client 代码；只出交接契约与清单 |
| client 文件访问接口的交接契约：列目录、读文本、建一级目录 | client 执行接口（poll/result）；修改 `executor-http-v3` |
| 启动运行时选择工作区的入口设计（是否改启动契约待确认） | 完整文件管理、文件下载、递归索引、git 操作 |
| 验证计划、架构依赖、发布与回滚 | 鉴权、多租户；生产部署 |

## 3 定级与门禁

**P1**：新增业务组件与表、引入 client 文件面公共契约、新增 `/clients` API 命名空间与编排侧依赖边。按 `arch-design-spec`，P1 须人参与组件切分与契约确认；未确认不写实现代码。本工序当前停在设计。

## 4 验收标准

设计阶段：

1. `REQ-0009` accepted，影响场景与澄清记录完整。
2. 提案写清：现状、候选组件与否决理由、推荐组件/依赖/数据所有权、REST 与 client 契约草案、安全边界、验证计划、发布顺序、待确认项。
3. 与用户完成 P1 组件切分与契约确认，记录进 `proposal.md` / `review.md`。

实现阶段（确认后另起任务）：

4. 新表与新组件落地，REST 端点可用，现有 68 个产品端点与执行面端点不回归。
5. 新场景 `SCN-0310` 3 正 1 反通过；`bun run check` 全绿；`bun run quality:report` 无新增违规。
6. 交接件明确 client 接口、能力声明与 UI 入口；跨项目不改本仓库以外的代码。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-CWS-01` | design | global | 建 `REQ-0009`、本 brief、影响分析 | 完成（2026-12-17） |
| `T-CWS-02` | design | global | 现状盘点、候选组件、契约草案、提案 | 完成（2026-12-17） |
| `T-CWS-03` | review | global | P1 人工确认：组件切分、API 归属、启动契约、登记校验 | 完成（2026-12-19 最终确认，见 [`proposal.md`](proposal.md) §11） |
| `T-CWS-04` | design | global | 确认后建 `SCN-0310`、更新架构/组件规格 | 完成（2026-12-19） |
| `T-CWS-05` | change | platform | 迁移 `0003`：`workspace` 表 | 完成（2026-12-19） |
| `T-CWS-06` | change | kernel | 工作区冲突错误、client 工作区文件端口类型 | 完成（2026-12-19） |
| `T-CWS-07` | change | client-workspace | 新组件：登记、列表、解除登记、目录/文件/建目录用例 | 完成（2026-12-19） |
| `T-CWS-08` | change | observability-client | 适配器实现 client 文件面方法 | 完成（2026-12-19） |
| `T-CWS-09` | change | http-gateway | 6 个端点、DTO、OpenAPI、错误映射 | 完成（2026-12-19） |
| `T-CWS-10` | change | global | `main.ts` 注入、架构测试与组件测试 | 完成（2026-12-19） |
| `T-CWS-11` | verify | global | 场景 3+1、真实 client 联调（client 实现后） | 编排侧完成（2026-12-19，`TC-CWS-001`～`004` 通过）；真实 client 联调由 `2026-12-19-workspace-files-convergence` 承接 |
| `T-CWS-12` | handoff | client（跨项目） | client 文件面契约、能力声明、测试 | 交接件已产出；client 已于 2026-12-19 按最终契约实现（`docs/works/2026-12-19-workspace-files`） |
| `T-CWS-13` | handoff | UI（跨项目） | 工作区入口、目录浏览、登记、启动选择器 | 交接件已产出（[`ui-handoff.md`](ui-handoff.md)）；UI 仓库未实现 |

## 6 装载清单

- 需求：[`REQ-0009`](../../requirements/REQ-0009-client-workspace-management.md)
- 本工序提案：[`proposal.md`](proposal.md)
- 编排侧现状：[`architecture.md`](../../design/architecture.md)、[`instance/spec.md`](../../design/components/instance/spec.md)、[`run/spec.md`](../../design/components/run/spec.md)、[`harness/spec.md`](../../design/components/harness/spec.md)、[`scheduler/spec.md`](../../design/components/scheduler/spec.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)、[`executor-http-v3.md`](../../design/contracts/executor-http-v3.md)
- 编排侧入口：[`main.ts`](../../../src/main.ts)、[`http-gateway/app.ts`](../../../src/components/http-gateway/app.ts)、[`observability-client/adapter.ts`](../../../src/components/observability-client/adapter.ts)、[`kernel/ports.ts`](../../../src/core/kernel/ports.ts)
- client 现状：[`client-observability-v1`](../../../../agent-flow-client/docs/design/contracts/client-observability-v1.md)、[`CMP-observer`](../../../../agent-flow-client/docs/design/components/CMP-observer/spec.md)
- 相关需求：[`REQ-0002`](../../requirements/REQ-0002-run-file-browsing.md)

## 7 确认记录

2026-12-17 第一次人工确认：组件切分新增 `CMP-client-workspace`（D-01）、启动接口不改（D-03）、登记只校验形状与唯一性（D-04）。

2026-12-19 用户确认剩余默认口径并授权实现：API 归属 `/clients/{clientId}`（D-02）、场景归到现有「工作流编排」下新增价值流「客户端工作区管理」、client 文件面默认关闭、client 维护最终契约文本。实现与验证结果见 [`result.md`](result.md)。
