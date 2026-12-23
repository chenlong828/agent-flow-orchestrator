---
layer: works
module: global
status: closed
updated: 2026-12-23
procedure: 2026-12-23-image-preview
level: P2
---

# 结果：图片原始字节读取（`API-69` / `API-70` 与 client 提案）

## 1 结论

编排侧已按已确认契约完成图片原始字节读取：新增 `API-69`（运行文件）与 `API-70`（client 工作区文件）两个只读端点、`CMP-observability-client` 原始读取适配、`file-preview-images` 能力门禁、`unsupported_file` / 图片超限错误映射、OpenAPI 与场景 `SCN-0313`。

client 侧已实现 `O-12` / `W-04`、共享图片规则与 `file-preview-images` 能力；client 全量 `bun run check` 328 pass / 0 fail，`docs:check` 2 场景，`quality:gate` 0 违规，`review.md`/`result.md` 已落并提交 `76c5100`。真实 client 与编排侧 `API-69`/`API-70` 已用真实图片样本完成 live 验证；DSH 升级到 `0.3.0-rc.4` 后，真实任务也成功生成图片文件并通过 API 验证。UI 接入交接已产出。

## 2 变更清单

| 范围 | 变更 |
|---|---|
| `CMP-kernel` | `preview-image.ts`：六种 MIME、8 MiB、`previewImageMediaTypeOf`；`UnsupportedFileError`、`PreviewImageTooLargeError`；`ClientImageFile` 与两个原始读取端口方法 |
| `CMP-observability-client` | `readFileRaw` / `readWorkspaceFileRaw`：二进制流、5s 响应头超时、`Content-Type`/`Content-Length` 校验、413/415 映射 |
| `CMP-run-orchestrator` | `RunService.readFileRaw`：run/路径校验、`file-preview-images` 能力检查、返回流与图片元数据 |
| `CMP-client-workspace` | `ClientWorkspaceService.readFileRaw`：Harness 绑定与能力检查、绝对路径校验、返回图片元数据 |
| `CMP-http-gateway` | `API-69`/`API-70` 路由、`Content-Disposition: inline` 与安全文件名、OpenAPI、错误状态映射；raw 路由拆分 `run-file-raw.ts`；`previewImage` 有界缓冲以保留 `Content-Length`（Bun 大流式响应会 chunked） |
| 运行文件列表 | `BINARY_EXTENSIONS` 增加 `avif`，避免 AVIF 被 `API-48` 误标为可文本预览 |
| OpenAPI / 契约 | 76 个产品业务端点、77 个 operation、58 个 path；`executor-http-v3` §11.10 增加 `C-21`/`K-03`/`K-04`；`http-gateway`、`run-orchestrator`、`client-workspace`、`observability-client`、`kernel` 规格同步 |
| 场景/需求 | 新增 `SCN-0313`；`SCN-0310` 增加 `API-70` 断言；`REQ-0012` accepted；`SCN-0305` 欠账保留 |
| 文档/材料 | `client-proposal.md`、`design.md`、`ui-handoff.md`、`fixtures/` 与跨仓探针 `probe/cross-repo-image-raw.ts` |
| 代码提交 | `2d7bd81` 功能与提案；`418d5d3` 跨仓探针；`a5859f0`/`9ed256a` 验证记录；`4fa52fb` Content-Length/AVIF 修复 |

## 3 验证结果

| 命令/检查 | 结果 |
|---|---|
| `bun run check`（编排侧，2026-12-23 最新） | 538 pass / 1 skip / 0 fail；`docs:check` 通过 |
| `bun run quality:report`（编排侧） | 违规 0；`quality:gate` 仍因存量 WARN 退出 1 |
| 跨仓适配器探针（编排侧 + 最新 client 代码） | `CROSS_REPO_IMAGE_RAW_OK`：O-12 六种格式、W-04、4 个反例 415、恰好/超出 8 MiB、O-12 独立于工作区开关、W-04 关闭 403 |
| 真实 API live 验证 | 真实 client + `API-69`/`API-70`：18 个正例（六种图片 × task-space/workspace/API-70）、415/404、恰好 8 MiB、超 1 字节 413 均通过；`API-48` AVIF 为二进制、不可文本预览 |
| 任务生成型 live 验证 | DSH `0.3.0-rc.4` 后 run `01a2a20d-8f8a-72c8-ab9f-fd5ecb307abc` `succeeded`；task-space `20261223-163847` 生成 10 个文件 + README/result，`workspace-images/` 生成 6 张；经真实 client `API-69`/`API-70` 验证通过 |
| client `bun run check` | 328 pass / 0 fail；`docs:check` 2 场景；`quality:gate` 0 违规；提交 `76c5100` |
| client review | 通过（client 范围）；blocker 0 / decision 8 / hold 4 |

## 4 结论落点

| 内容 | 落点 |
|---|---|
| 本工序范围、任务与验证记录 | [`brief.md`](brief.md)、[`design.md`](design.md)、[`review.md`](review.md) |
| client 施工提案 | [`client-proposal.md`](client-proposal.md) |
| UI 接入交接 | [`ui-handoff.md`](ui-handoff.md) |
| 编排侧契约 | [`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)、[`run-orchestrator/spec.md`](../../design/components/run-orchestrator/spec.md)、[`client-workspace/spec.md`](../../design/components/client-workspace/spec.md)、[`observability-client/spec.md`](../../design/components/observability-client/spec.md)、[`kernel/spec.md`](../../design/components/kernel/spec.md)、[`executor-http-v3`](../../design/contracts/executor-http-v3.md) |
| 场景 | [`SCN-0313`](../../design/scenarios/workflow-orchestration/file-preview/run-and-workspace-image-raw-preview/scenario.md)、[`SCN-0310`](../../design/scenarios/workflow-orchestration/client-workspace-management/client-workspace-discovery-and-registration/scenario.md) |
| 需求 | [`REQ-0012`](../../requirements/REQ-0012-image-file-preview.md) |
| client 侧 | `agent-flow-client/docs/works/2026-12-23-image-preview/{brief,design,review,result}.md`；代码、契约与文档已提交 `76c5100` |

## 5 未收口与后续

- **UI 接入**：由 UI 项目按 `ui-handoff.md` 后续实现；本仓库后端范围已收口。
- **已知边界**：SVG 与 Range/ETag 不做；client 与网关对图片请求各有最多 8 MiB 内存缓冲、无并发限流；`SCN-0305` 仍为独立欠账。
- **质量基线**：编排侧 `quality:report` 违规 0；`quality:gate` 仍被既有基线 WARN 拦下，不影响本功能的契约与测试结论。

## 6 2026-12-23 live 验证记录

- client 提交 `76c5100` 后，真实 client 观测 HTTP + 编排侧 `API-69`/`API-70` 验证通过：六种图片各 3 个入口共 18 个正例，`415` 反例（文本伪装/SVG/PDF/ZIP），`404` 缺失，恰好 8 MiB `200`，8 MiB+1 `413`。
- 联调发现并修复两处：
  - Bun 对较大流式响应改用 chunked，导致 20 KiB 以上图片丢失 `Content-Length`；网关改为 `previewImage` 有界缓冲（≤8 MiB）后恢复，`TC-PREVIEW-001` 覆盖。
  - `API-48` 把 AVIF 标为可文本预览；`BINARY_EXTENSIONS` 增加 `avif`，`TC-IMG-002` 覆盖。
- 首次任务生成尝试：工作流 `图片预览E2E-2026-12-23`（`01a2a189-b022-729f-9350-81dc59b2049c`）的 run `01a2a189-f8ed-7662-879e-ac682b9a028e` 因本地 DSH 缺包在首节点 `spawn_failed`；同一 run 的 task-space `/tmp/af-image-preview-e2e.X7aTN1/task-spaces/20261223-141503` 被用于手工样本 API 验证。
- DSH 升级到 `0.3.0-rc.4` 后重试同一工作流：run `01a2a20d-8f8a-72c8-ab9f-fd5ecb307abc` `succeeded`，task-space `/tmp/af-image-preview-e2e.X7aTN1/task-spaces/20261223-163847`，生成 `images/` 10 个文件、`README.md`/`result.md` 与 `workspace-images/` 6 张图片；`API-69`/`API-70` 验证通过。

本工序已收口。
