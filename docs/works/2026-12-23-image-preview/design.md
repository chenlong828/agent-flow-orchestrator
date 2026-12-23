---
layer: works
module: global
status: closed
updated: 2026-12-23
procedure: 2026-12-23-image-preview
---

# 编排侧影响规格：图片原始字节读取（`API-69` / `API-70`）

> 级别 **P2**：跨 `kernel`、`observability-client`、`run`、`client-workspace`、`http-gateway` 的兼容性契约扩展；不新增组件、表或迁移。
> client 侧施工见 [`client-proposal.md`](client-proposal.md)。本文件固定编排侧落点；编排侧按已确认契约先行实现，client 完成后以实际回传校准 §2.3 与 §5 并补真实联调。

## 1 范围与现状

**做**：

- 新增 `API-69` `GET /api/v1/runs/{id}/files/raw?root=task-space|workspace&path=<相对路径>`。
- 新增 `API-70` `GET /api/v1/clients/{clientId}/files/raw?path=<绝对路径>`。
- `CMP-observability-client` 增加原始图片读取端口；`CMP-run-orchestrator` 与 `CMP-client-workspace` 增加只读到原始字节的用例；`CMP-http-gateway` 增加路由、响应头与 OpenAPI。
- 调用 client 前检查 `file-preview-images` 能力；旧 client 明确返回 `409 client_unsupported`。
- 错误映射补充 `unsupported_file` / 图片超限 `payload_too_large` 的 `details`。

**不做**：

- 不改 `API-48` / `API-49` / `API-66` / `API-67` 的响应字段与语义；不把图片塞进现有 JSON DTO。
- 不新增表、迁移、配置或任务；不修改 client/UI 仓库。
- 不做 SVG、base64、Range/ETag/缓存、图片内容持久化。
- 不做代码/文本接口改造；继续走 `API-49` / `API-67`。

## 2 契约 diff

### 2.1 产品端点

| ID | 方法 / 路径 | 成功 | 关键约束 |
|---|---|---|---|
| `API-69` | `GET /api/v1/runs/{id}/files/raw` | `200` + 图片原始字节 | `root` 缺省 `task-space`；`path` 为相对 POSIX 路径；run 的 task-space/workspace 根内 |
| `API-70` | `GET /api/v1/clients/{clientId}/files/raw` | `200` + 图片原始字节 | `path` 为绝对、规范化 POSIX 路径；client 运行用户可读范围 |

成功响应头：`Content-Type`（白名单图片 MIME）、`Content-Length`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Content-Disposition: inline; filename*=UTF-8''<安全编码文件名>`。不返回 `ETag` / `Range` / `X-Checksum-Sha256`。文件名由编排侧按请求路径最后一段生成，不信任 client 提供的文件名。

### 2.2 能力与开关

- 新增 token `file-preview-images`；`API-69` / `API-70` 在调用 client 前读取 scheduler presence：未 poll → `409 client_unsupported`（`reason=client_not_seen`），未声明该 token → `409 client_unsupported`（`reason=capability_missing`、`capability=file-preview-images`）。
- 继续复用观测 HTTP 与 `[observability.http].workspace_files_enabled`：不新增配置。`O-12` 归属观测面，`W-04` 归属工作区文件面。
- client 的 `workspace-files` 能力与 `API-66`–`API-68` 的既有门禁不变。`API-70` 按 `file-preview-images` 检查；`W-04` 在工作区文件面关闭时由 client 返回 `403 workspace_files_disabled`（编排侧按 client 4xx 透传）。
- 现有文件列表/内容接口不新增能力要求；旧 client 仍可继续提供文本与二进制元数据。

### 2.3 错误映射

| 状态 / code | 触发 | 编排侧来源 |
|---|---|---|
| `400 validation_error` / `path_escape` | 路径形状非法、路径越出 run 根 | 网关/run 校验；client 4xx 透传 |
| `403 file_permission_denied` | client 无读权限 | client 4xx 透传 |
| `403 workspace_files_disabled` | `W-04` 所在文件面关闭 | client 4xx 透传 |
| `404 file_not_found` / `run_not_found` / `not_found` | 文件、运行或 client 不存在 | 编排侧或 client 4xx |
| `409 client_unsupported` | 未连接 / 未声明 `file-preview-images` | 编排侧能力检查 |
| `410 run_gone` | 运行记录按保留策略清理 | client 4xx 透传 |
| `413 payload_too_large` | 图片超过 8 MiB | 适配器映射；`details={limit:"preview_image_bytes",maxBytes:8388608}` |
| `415 unsupported_file` | 非普通文件、白名单外类型或魔数不符 | 适配器映射；`details={reason:"unsupported_image_format"}` |
| `502` | client 鉴权/非法响应/其它 4xx | 现有 `client_observability_*` 口径 |
| `503` / `504` | 编排侧数据库不可用 / client 观测面不可用或超时 | 现有口径 |

## 3 组件影响

| 组件 | 变更 | 保持不变 |
|---|---|---|
| `CMP-kernel` | 新增图片 MIME 白名单与 8 MiB 上限常量/类型；新增 `UnsupportedFileError`（`unsupported_file`）与 `PreviewImageTooLargeError`（`payload_too_large`）；`ErrorCode` 增加 `unsupported_file`，HTTP 状态映射为 `415` | 既有 `PayloadTooLargeError`、`UnsupportedMediaTypeError` 与现有错误 details |
| `CMP-observability-client` | `ClientRunFiles` / `ClientWorkspaceFiles` 各增加原始图片读取方法；HTTP 适配器流式读取二进制、校验响应 `Content-Type` 与 `Content-Length`、映射 413/415；不把 body 转成字符串 | 现有 JSON 方法、8 MiB JSON 上限、错误分类 |
| `CMP-run-orchestrator` | `RunService.readFileRaw({runId,root,path})`；校验路径/run、检查 `file-preview-images`、经端口读取字节；不落库、不写日志 | 现有 `listFiles`/`readFile` 与状态机、归档 |
| `CMP-client-workspace` | `ClientWorkspaceService.readFileRaw({clientId,path})`；校验 client 绑定与路径、检查能力、经端口读取；不落库 | 现有登记/列表/文本读取/建目录 |
| `CMP-http-gateway` | 两条 `GET` 路由；图片响应助手（有界缓冲以保留 `Content-Length`、安全 `Content-Disposition`）；OpenAPI operation/schema 与错误响应 | 现有文件 JSON 路由、鉴权与会话/SSE 路由 |
| OpenAPI | 新增 `getRunFileRaw` / `getClientWorkspaceFileRaw`；成功响应列出白名单图片 MIME；补 400/403/404/409/410/413/415/502/503/504 | 现有 operation 与 schema 不变；运行时仍由 `/openapi.yaml` 导出 |

### 3.1 端口与类型草图

```ts
type PreviewImageMediaType =
  | "image/png" | "image/jpeg" | "image/gif"
  | "image/webp" | "image/bmp" | "image/avif";

const MAX_PREVIEW_IMAGE_BYTES = 8 * 1024 * 1024;

type ClientImageFile = {
  stream: ReadableStream<Uint8Array>;
  sizeBytes: number;
  mediaType: PreviewImageMediaType;
};

type ClientRunFiles = {
  // 现有方法不变
  readFileRaw(input: {
    clientId: string; runId: string; root: "task-space" | "workspace"; path: string;
  }): Promise<ClientImageFile>;
};

type ClientWorkspaceFiles = {
  // 现有方法不变
  readWorkspaceFileRaw(input: { clientId: string; path: string }): Promise<ClientImageFile>;
};
```

`RunService.readFileRaw` 返回 `{runId,root,path,name,sizeBytes,mediaType,stream}`；`ClientWorkspaceService.readFileRaw` 返回 `{path,name,sizeBytes,mediaType,stream}`。`name` 取路径最后一段，仅用于响应头。

### 3.2 适配器职责

- 新增二进制请求助手：对 client raw 端点发 `GET`，沿用 Bearer、URL 校验、重定向禁止与 5 秒“响应头到达”超时；返回响应后清除超时，body 以流返回。网关在写出最终响应前读取为有界字节（见 §3.3），以保留 `Content-Length`。
- 校验 `Content-Type` 在 MIME 白名单内；缺失 `Content-Length` 或非法时按 `ClientObservabilityInvalidError` 处理；`Content-Length > 8 MiB` 映射为图片超限错误。
- client 返回 `413 payload_too_large` → 编排侧图片超限错误；`415 unsupported_file` → `unsupported_file`（`reason=unsupported_image_format`）；其他 4xx 保留原状态与错误码（既有 `ClientObservabilityHttpError` 口径）。
- 不读取、不记录、不裁剪图片字节；失败时取消响应 body，不把图片内容写入错误 message。

### 3.3 网关响应与 `Content-Length`

联调发现 Bun 对较大的流式 Response 会自动改用 chunked，即使设置了 `Content-Length`；20 KiB 起的图片就会丢头。因此 `previewImage` 在写响应前先把上游流读成 `Uint8Array`，校验字节数等于 `sizeBytes` 后再写出，Bun 对已知长度的字节体保留 `Content-Length`。单次请求最多缓冲 8 MiB；适配器与 run/client-workspace 端口仍以流传递，UI BFF 仍可从本响应流式转发到浏览器。

同时把 `avif` 补进运行文件列表的二进制扩展名集合，避免新支持的 AVIF 被 `API-48` 误标为可文本预览（`previewable=true`、`text/plain`）。

## 4 数据流与边界

```
UI <img src> → CMP-http-gateway → CMP-run-orchestrator / CMP-client-workspace
              → CMP-observability-client → client O-12 / W-04 → 文件系统
```

- 只读一次；`409 client_unsupported` 在调用 client 前产生，不伪装成 `404 file_not_found`。
- 图片不经过数据库、`FileStore`、事件日志或 session 归档。
- client 是图片字节与 MIME 校验的权威；编排侧校验响应头、能力与上限；适配器以流返回，网关以有界缓冲保留 `Content-Length`。

## 5 测试计划

- **kernel**：`unsupported_file` 状态映射；图片超限/不支持类型的 `details`；白名单常量。
- **observability-client**：真实/替身 client HTTP 返回 PNG 字节，断言流字节、`content-length`、`content-type`；413/415 映射；超长 `content-length`；缺失/非法头；401/其他 4xx；超时；不把 body 读成字符串。
- **run**：`readFileRaw` 路径校验、run 不存在/已清理、缺失 `file-preview-images`（`client_not_seen` / `capability_missing`）、成功流与预期 `details`；现有 `listFiles`/`readFile` 不回归。
- **client-workspace**：`readFileRaw` 的 client 绑定、绝对路径校验、能力门禁、client 403/404/413/415 透传；现有登记/目录/文本用例不回归。
- **http-gateway**：两条 raw 路由的 `Content-Type` / `Content-Length` / `Content-Disposition` / `no-store` / `nosniff`；二进制 body 与文件一致；`413`/`415` details；`409` 能力错误；旧 JSON 路由不回归；`TC-PREVIEW-001` 验证 20 KiB 以上图片经真实 Bun HTTP 服务仍保留 `Content-Length`。
- **OpenAPI**：两个 operationId 存在、`x-api-id`、成功 MIME 列表与错误响应；字段测试同步。
- **真实联调**（client 完成后）：真实 client 的 `O-12` / `W-04` 与编排侧 `API-69` / `API-70`，使用真实 PNG / JPEG / GIF / WebP / BMP / AVIF；扩展名伪装与超限；结果记入 `result.md`。

## 6 兼容、迁移与回滚

- 全部为加法：新端点、新能力 token、新错误码；不改既有 DTO、表或协议版本。旧 client 无能力时由编排侧返回明确 `409`，现有文本/元数据接口继续可用。
- 回滚：删除新路由/适配器方法/OpenAPI operation 即可；client 的新端点与能力声明可保留，旧编排侧忽略未知 token。无数据迁移。
- 文档：更新 `http-gateway`、`run-orchestrator`、`client-workspace`、`observability-client`、`kernel` 规格，新增场景断言并跑 `docs:index` / `docs:check`。

## 7 待定与风险

- **client 实际契约**：`file-preview-images` 声明时机、`413`/`415` 的 `details`、`W-04` 403 行为需以 client 回传校准；若不一致，先改本规格再实现。
- **Content-Length 强依赖**：编排侧要求 client 返回 `content-length`；若 client 无法提供，需改为整体缓冲或更新契约，不能在无长度时伪装成功。网关已按上方 §3.3 有界缓冲，以规避 Bun 对较大流式响应改用 chunked 的行为。
- **流式生命周期**：响应头到达后超时清除；网关读取 body 时若上游中途失败，错误在响应写出前暴露为 502；不承诺重试。
- **重复校验**：编排侧校验响应头与上限，魔数仍由 client 负责；若后续要求编排侧也做魔数校验，需要引入首段缓冲与新的性能取舍，另立决策。

## 8 确认记录

- 2026-12-23 用户确认契约建议值：8 MiB；PNG / JPEG / GIF / WebP / BMP / AVIF；不含 SVG；`file-preview-images`；`API-69` / `API-70`；复用现有开关；`Content-Disposition: inline` 且文件名安全编码；代码文件复用现有接口。
- 顺序：client 提案先交用户转交，client 完成后再实现编排侧；本规格不构成对 client 仓库的修改。
- 2026-12-23 live 验证：client 已提交 `76c5100`；真实 client + 编排侧 `API-69`/`API-70` 验证六种图片、415/404/8 MiB 边界，发现并修复大图 `Content-Length` 丢失与 AVIF 列表元数据；DSH 升级到 `0.3.0-rc.4` 后真实任务生成图片并通过 API 验证，详见 [`result.md`](result.md)。
