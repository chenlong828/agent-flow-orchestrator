---
layer: works
module: global
status: closed
updated: 2026-12-23
procedure: 2026-12-23-image-preview
---

# UI 接入交接：文件图片原始字节预览

> 编排侧 `API-69`/`API-70` 已实现并通过测试（`REQ-0012`、`SCN-0313`）；client 侧 `O-12`/`W-04` 与 `file-preview-images` 已实现并提交 `76c5100`，真实 client + 编排侧 API 已用真实图片样本完成 live 验证。UI 可按本交接接入 BFF 与视图。

## 1 已就绪的接口

| ID | 方法 / 路径 | 用途 |
|---|---|---|
| `API-69` | `GET /api/v1/runs/{id}/files/raw?root=task-space\|workspace&path=<相对路径>` | 读取运行 task-space/workspace 内图片 |
| `API-70` | `GET /api/v1/clients/{clientId}/files/raw?path=<绝对路径>` | 读取 client 工作区图片 |

- 成功：`200`，响应体是原始图片字节（不是 JSON / base64）。
- 响应头：`Content-Type`（白名单图片 MIME）、`Content-Length`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Content-Disposition: inline; filename*=UTF-8''<文件名>`；无 `ETag`、`Range`、`X-Checksum-Sha256`。
- 白名单：`image/png`、`image/jpeg`、`image/gif`、`image/webp`、`image/bmp`、`image/avif`；SVG 首期不支持。
- 单张上限 8 MiB；超过返回 `413 payload_too_large`，`details.limit=preview_image_bytes`、`details.maxBytes=8388608`。
- 类型不支持：`415 unsupported_file`，`details.reason=unsupported_image_format`。
- 能力缺失：`409 client_unsupported`，`details.capability=file-preview-images`、`reason=client_not_seen|capability_missing`。
- 路径、权限、文件/运行不存在等沿用现有文件接口口径；`W-04` 所在工作区文件面关闭时 client 返回 `403 workspace_files_disabled`。
- 既有 `API-48`/`API-49`/`API-66`/`API-67` 不变；代码/文本文件继续走这些接口。

OpenAPI operation：`getRunFileRaw`、`getClientWorkspaceFileRaw`；完整契约见 [`http-gateway/spec.md`](../../design/components/http-gateway/spec.md) §4.1.1、§4.1.2 与 [`run-orchestrator/spec.md`](../../design/components/run-orchestrator/spec.md) §3.3。

## 2 UI 侧必须完成的接入

1. **BFF 流式转发**：把 `/api/v1/runs/{id}/files/raw` 与 `/api/v1/clients/{clientId}/files/raw` 加入响应流式白名单；透传 `Content-Type`、`Content-Length`、`Content-Disposition`，不把 8 MiB 图片在 BFF 缓冲或转 JSON。保持同源。编排侧网关已对图片做 ≤8 MiB 有界缓冲以保证 `Content-Length`，但 BFF 仍应从本响应流式转发。
2. **数据层**：`run/data` 与 `client-workspaces/data` 只增加拼 raw URL 的方法；视图用同源 `<img src>` 加载，不 `fetch` 后在 JS 中读入大图。
3. **图片分支**：按扩展名/`contentType` 白名单选择图片分支；仅当文件元数据是图片且当前 client 支持时渲染图片。`reason=binary` 且不在白名单时继续显示「二进制文件，暂不支持预览」。
4. **错误文案**：
   - `409 client_unsupported`（`file-preview-images`）→ 保留「二进制文件，暂不支持预览」并提示执行节点需升级；不自动重试。
   - `413` → 图片超过 8 MiB 的提示；`415` → 不支持的图片类型提示；`404` → 文件/运行不存在；`403 workspace_files_disabled` → 工作区文件面未开启。
   - 预览失败不阻塞文件列表与其他文件预览。
5. **验收**：`SCN-0021` / `SCN-0029` 各新增图片正例与失败反例；使用真实小图片 fixture 断言 `<img>` 可见且无页面错误；按 UI 仓库的 `test:scenario` / `test:gate` 收口。全屏阅读不在本次范围。

## 3 联调前置

- client 已实现 `O-12`/`W-04` 并提交 `76c5100`，在 poll 声明 `file-preview-images`；`workspace-files` 能力仍按原开关声明。真实 client 的 `API-69`/`API-70` live 验证已通过。
- `W-04` 可用性还要求 client 配置 `[observability.http].workspace_files_enabled=true`；否则 `API-70` 返回 `403 workspace_files_disabled`。
- 测试样本见 [`fixtures/README.md`](fixtures/README.md)：真实 PNG/JPEG/GIF/WebP/BMP/AVIF 与 `.png` 文本、SVG、PDF、ZIP 反例；`exact.png`/`oversize.png` 本地生成。
- 上游需求 `REQ-0044`（UI 仓库）与本仓库 [`REQ-0012`](../../requirements/REQ-0012-image-file-preview.md)；客户提案 [`client-proposal.md`](client-proposal.md)。

## 4 已知边界

- client 侧 `O-12`/`W-04` 与编排侧 API 已 live 验证；UI 视图与 BFF 仍需按本交接实现，界面验收由 UI 项目完成。
- 鉴权、多租户与敏感文件策略沿用当前仅本机、无鉴权基线。
- 不做 SVG、Range/ETag、全屏阅读、图片写入/删除/上传。
