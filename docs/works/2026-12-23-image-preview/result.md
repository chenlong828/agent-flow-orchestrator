---
layer: works
module: global
status: active
updated: 2026-12-23
procedure: 2026-12-23-image-preview
level: P2
---

# 结果：图片原始字节读取（`API-69` / `API-70` 与 client 提案）

## 1 结论

编排侧已按已确认契约完成图片原始字节读取：新增 `API-69`（运行文件）与 `API-70`（client 工作区文件）两个只读端点、`CMP-observability-client` 原始读取适配、`file-preview-images` 能力门禁、`unsupported_file` / 图片超限错误映射、OpenAPI 与场景 `SCN-0313`。

client 侧已实现 `O-12` / `W-04`、共享图片规则与 `file-preview-images` 能力；client 全量 `bun run check` 328 pass / 0 fail，`docs:check` 2 场景，`quality:gate` 0 违规，`review.md`/`result.md` 已落。client 工作区改动尚未提交，client review 明确需用户 P2 最终确认后交付；UI 接入交接已产出。

## 2 变更清单

| 范围 | 变更 |
|---|---|
| `CMP-kernel` | `preview-image.ts`：六种 MIME、8 MiB、`previewImageMediaTypeOf`；`UnsupportedFileError`、`PreviewImageTooLargeError`；`ClientImageFile` 与两个原始读取端口方法 |
| `CMP-observability-client` | `readFileRaw` / `readWorkspaceFileRaw`：二进制流、5s 响应头超时、`Content-Type`/`Content-Length` 校验、413/415 映射 |
| `CMP-run-orchestrator` | `RunService.readFileRaw`：run/路径校验、`file-preview-images` 能力检查、返回流与图片元数据 |
| `CMP-client-workspace` | `ClientWorkspaceService.readFileRaw`：Harness 绑定与能力检查、绝对路径校验、返回图片元数据 |
| `CMP-http-gateway` | `API-69`/`API-70` 路由、`Content-Disposition: inline` 与安全文件名、OpenAPI、错误状态映射；raw 路由拆分 `run-file-raw.ts` |
| OpenAPI / 契约 | 76 个产品业务端点、77 个 operation、58 个 path；`executor-http-v3` §11.10 增加 `C-21`/`K-03`/`K-04`；`http-gateway`、`run-orchestrator`、`client-workspace`、`observability-client`、`kernel` 规格同步 |
| 场景/需求 | 新增 `SCN-0313`；`SCN-0310` 增加 `API-70` 断言；`REQ-0012` accepted；`SCN-0305` 欠账保留 |
| 文档/材料 | `client-proposal.md`、`design.md`、`ui-handoff.md`、`fixtures/` 与跨仓探针 `probe/cross-repo-image-raw.ts` |
| 代码提交 | `2d7bd81` 功能与提案；`418d5d3` 跨仓探针；`a5859f0`/`9ed256a` 验证记录 |

## 3 验证结果

| 命令/检查 | 结果 |
|---|---|
| `bun run check`（编排侧） | 536 pass / 1 skip / 0 fail；`docs:check` 25 场景 |
| `bun run quality:report`（编排侧） | 违规 0；8 项存量 WARN；`quality:gate` 仍因存量 WARN 退出 1 |
| 跨仓适配器探针（编排侧 + 最新 client 代码） | `CROSS_REPO_IMAGE_RAW_OK`：O-12 六种格式、W-04、4 个反例 415、恰好/超出 8 MiB、O-12 独立于工作区开关、W-04 关闭 403 |
| client `bun run check` | 328 pass / 0 fail；`docs:check` 2 场景；`quality:gate` 0 违规 |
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
| client 侧 | `agent-flow-client/docs/works/2026-12-23-image-preview/{brief,design,review,result}.md`；代码与文档仍在 client 工作区未提交 |

## 5 未收口与后续

- **client 提交与用户 P2 最终确认**：client 实现、测试与 review/result 已完成，但改动未提交；按 client review，交付前需用户最终确认。
- **真实 API-69/70 live 走查**：本机 dev 的 run 与常驻 client 注册表不匹配，未做 live curl；跨仓探针已覆盖真实 client HTTP 与图片/错误/限额。
- **UI 接入**：由 UI 项目按 `ui-handoff.md` 后续实现。
- **已知边界**：SVG 与 Range/ETag 不做；client 单请求最多 8 MiB 内存缓冲、无并发限流；`SCN-0305` 仍为独立欠账。

本工序在 client 提交与用户最终确认后归档为 closed。
