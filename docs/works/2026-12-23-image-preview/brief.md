---
layer: works
module: global
status: active
updated: 2026-12-23
procedure: 2026-12-23-image-preview
level: P2
---

# 工序：图片原始字节预览（client 提案与编排侧对接）

## 需求

- `REQ-0012`：运行 task-space/workspace 与 client 工作区文件预览支持受支持的图片直接展示。
- 上游：`agent-flow-ui` 的 `REQ-0044` 与 [`proposal.md`](../../../../agent-flow-ui/docs/works/2026-12-22-image-preview-proposal/proposal.md)。

## 背景

`API-49`（运行文件内容）与 `API-67`（client 工作区文件内容）对二进制文件只返回元数据；client 的 `O-10` / `W-02` 也只返回文本或二进制元数据。前端因此只能显示「二进制文件，暂不支持预览」。图片必须由 client 读取，经观测面返回原始字节，再由编排侧转发；当前没有该能力。

## 范围

| 做 | 不做 |
|---|---|
| 在本工序写 client 施工提案（`client-proposal.md`）并维护交接 | 直接修改 `agent-flow-client` 仓库；由用户转交 client 实现 |
| client 完成后，在编排侧实现 `API-69` / `API-70`、`CMP-observability-client` 原始读取、能力门禁与 OpenAPI | 变更 UI；UI 在后端完成后另行接入 |
| 运行文件与工作区文件的图片预览测试、真实图片联调 | 代码/文本接口改造（继续复用 `API-49` / `API-67`） |
| 产出 UI 接入交接 | SVG 支持、base64 封装、Range/ETag、缓存、文件写入 |

## 排序与门禁

1. 本工序先写 client 提案；用户转交 `agent-flow-client` 实现 `O-12` / `W-04` 与 `file-preview-images`。
2. 提案完成后，本仓库按已确认契约实现 `API-69` / `API-70`；client 回传后校准契约细节并补真实联调，不等待 client 才开始编码。
3. 编排侧完成后，产出 UI 接入交接；UI 改造不在本仓库。
4. 改动级别按 P2 执行：兼容性契约扩展、跨组件/跨仓库调整；影响规格、契约 diff、测试计划与最终确认记录随工序落盘。

## 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| `T-IMG-01` | design | global | client 施工提案与本工序交接 | 完成（2026-12-23） |
| `T-IMG-01a` | design | global | 编排侧 P2 影响规格（端口、错误映射、网关、测试计划） | 完成（2026-12-23，见 [`design.md`](design.md)） |
| `T-IMG-02` | change | client（跨仓库） | 实现 `O-12` / `W-04`、能力声明、魔数校验与测试 | 完成（2026-12-23，client 提交 `76c5100`） |
| `T-IMG-03` | change | `run` / `client-workspace` / `observability-client` / `http-gateway` | 实现 `API-69` / `API-70`、原始读取端口、能力门禁、OpenAPI 与测试 | 完成（2026-12-23） |
| `T-IMG-04` | verify | global | 两仓测试与真实图片联调 | 部分完成（两仓检查、跨仓探针、真实 client `API-69`/`API-70` live 验证通过；任务生成型走查因 DSH 缺包未完成） |
| `T-IMG-05` | handoff | global | UI 接入交接与结果收口 | 完成（2026-12-23，见 [`ui-handoff.md`](ui-handoff.md)） |

## 装载清单

- 上游提案：`../../../../agent-flow-ui/docs/works/2026-12-22-image-preview-proposal/proposal.md`
- 本工序：`client-proposal.md`、`design.md`、`fixtures/README.md`
- 编排侧现状：[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)、[`run-orchestrator/spec.md`](../../design/components/run-orchestrator/spec.md)、[`client-workspace/spec.md`](../../design/components/client-workspace/spec.md)、[`observability-client/spec.md`](../../design/components/observability-client/spec.md)
- client 现状：`agent-flow-client/docs/design/contracts/client-observability-v1.md`、`client-workspace-files-v1.md`、`docs/design/components/CMP-{observer,workspace,workspace-files}/spec.md`
- 相关需求/场景：`REQ-0012`、`REQ-0002`（运行文件浏览）、`REQ-0009`（客户端工作区）、`SCN-0310`

## 验收标准

1. client 提案写清 `O-12` / `W-04`、路径与文件类型语义、MIME 白名单、8 MiB 上限、错误 details、能力声明、兼容性与客户端测试要求。
2. client 侧完成后，编排侧按提案实现 `API-69` / `API-70`、能力缺失 `409 client_unsupported`、原始字节转发与响应头；现有 `API-48` / `API-49` / `API-66` / `API-67` 不回归。
3. 真实 PNG / JPEG / GIF / WebP / BMP / AVIF 返回 200 且响应体与文件一致；扩展名伪装、SVG、PDF、ZIP、目录与超限返回约定错误。
4. 旧 client 无 `file-preview-images` 时返回明确的能力缺失错误，不误报文件不存在。
5. 两仓 `typecheck`、测试、`docs:check`、`quality:gate` 通过；UI 交接可追溯。

## 当前验证

- `bun run check`（2026-12-23）：536 pass / 1 skip / 0 fail；`docs:check` 通过，场景索引 25 个。
- `bun run quality:report`：违规 0 条；报告仍有 8 项存量 WARN，`quality:gate` 因存量 WARN 退出 1；本次未新增规则违规，`routes/run.ts` 的 `request.method` 分支回到基线 17。
- 跨仓适配器探针（2026-12-23）：`CROSS_REPO_IMAGE_RAW_OK`；O-12 六种格式、W-04、4 个反例 415、恰好/超出 8 MiB、O-12 不受工作区开关影响、W-04 关闭 403 均通过。
- client 全量 `bun run check`（2026-12-23）：328 pass / 0 fail；`docs:check` 通过（2 场景）；`quality:gate` 0 违规、16 项 PASS；`review.md`/`result.md` 已落并提交 `76c5100`。
- 真实 client + 编排侧 live 验证（2026-12-23）：`API-69`/`API-70` 18 个正例、415/404、恰好 8 MiB、超 1 字节 413 均通过；`API-48` AVIF 为二进制。发现并修复大图 `Content-Length` 丢失（网关有界缓冲）与 AVIF 列表元数据。
- 任务生成型走查（2026-12-23）：run `01a2a189-f8ed-7662-879e-ac682b9a028e` 在首节点 `spawn_failed`，原因是本机 DSH 安装缺 `@deepseek-ai/dsh-session-store` 等 4 个包；API 验证改用同一 run 的 task-space/workspace 手工样本。
- 图片真实样本与反例：`fixtures/README.md`。

## 待定

| 项 | 为什么不阻塞 | 去向 |
|---|---|---|
| 任务生成型走查 | 本机 DSH 安装缺包；图片 API 已用同一 run 的真实 client + 样本文件验证通过 | 修复 DSH 后可用同一工作流重试 |
| UI 接入 | 后端接口完成后另开工序 | `T-IMG-05` 交接 |
| 运行文件浏览场景卡 `SCN-0305` 欠账 | 既有功能已实现但场景卡未建；本次补齐或另建场景 | `T-IMG-03` 设计时落实 |
