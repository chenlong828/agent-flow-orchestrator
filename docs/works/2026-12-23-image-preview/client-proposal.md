---
layer: works
module: global
status: active
updated: 2026-12-23
procedure: 2026-12-23-image-preview
---

# 提案：client 图片原始字节读取（`O-12` / `W-04`）

> 来源：`agent-flow-ui` 的 [`proposal.md`](../../../../agent-flow-ui/docs/works/2026-12-22-image-preview-proposal/proposal.md)（`REQ-0044`），由 `agent-flow-orchaster` 按 `REQ-0012` 转交。
> 用户确认（2026-12-23）：契约按提案建议执行；顺序为先 client、再 orchaster、最后 UI。代码/文本读取继续复用现有 `O-10` / `W-02`，本次不新增代码文件接口。
> 本文件是交给 `agent-flow-client` 的施工提案；本仓库不修改 client 代码，client 完成后由编排侧实现 `API-69` / `API-70`。

## 1 目标与非目标

**目标**：在现有观测 HTTP 服务上新增只读的图片原始字节读取，使编排侧/UI 可以直接用 `<img src>` 展示运行 task-space/workspace 内的图片，而不是经 JSON 或 base64 传输。

**非目标**：

- 不改 `O-01`–`O-11`、`W-01`–`W-03` 的既有字段与语义；不改代码/文本读取。
- 不支持 SVG、PDF、ZIP 等非白名单类型；SVG 的 XML/外部资源风险不在本期处理。
- 不做 `Range`、`ETag`、`If-None-Match`、写入、删除、上传或下载。
- 不新增独立配置项；沿用观测 HTTP 与 `workspace_files_enabled` 开关。
- 不做 UI 渲染、BFF 转发与浏览器侧解码（由 UI 项目另行接入）。
- 不把图片内容转成字符串、JSON 或 base64；不写日志、不落盘。

## 2 端点

| ID | 方法 / 路径（相对观测面 base） | 用途 |
|---|---|---|
| `O-12` | `GET /runs/{runId}/files/raw?root=task-space\|workspace&path=<相对路径>` | 读取运行根内图片原始字节 |
| `W-04` | `GET /workspace/files/raw?path=<绝对路径>` | 读取工作区图片原始字节 |

成功响应：

- 状态 `200`；响应体是原始图片字节，不做 JSON 包装。
- `content-type` 只能是白名单内的图片 MIME，由实际字节魔数判定，不信任扩展名与请求头。
- 带 `content-length`（目标为普通文件，client 能 stat）；带 `cache-control: no-store` 与 `x-content-type-options: nosniff`。
- 不返回 `Range` / `ETag`；不承诺 `content-disposition`（文件名由编排侧按请求路径生成）。
- 鉴权、base、错误信封与现有观测面一致。

## 3 共享图片规则

- MIME 白名单：`image/png`、`image/jpeg`、`image/gif`、`image/webp`、`image/bmp`、`image/avif`。
- 魔数识别按以下口径：PNG 8 字节签名；JPEG `FF D8 FF`；GIF `GIF87a`/`GIF89a`；WebP `RIFF....WEBP`；BMP `BM` 且存在合法 DIB 头；AVIF 的 ISO BMFF `ftyp` box 含 `avif`/`avis` 品牌（major 或 compatible brand）。
- 体积上限 **8 MiB（8,388,608 字节）**；恰好 8 MiB 通过，超过返回 `413 payload_too_large`，错误 `details` 为 `{ limit: "preview_image_bytes", maxBytes: 8388608 }`。
- 目标不是普通文件（目录、符号链接对运行文件面按现状拒绝、设备、FIFO 等）或字节不在白名单：`415 unsupported_file`；内容不是白名单图片时 `details.reason=unsupported_image_format`。
- 路径语义沿用现有接口：
  - `O-12` 与 `O-10` 一致：`root` 缺省 `task-space`；相对 POSIX 路径；拒绝 `..`/绝对路径/反斜杠/NUL；解析后不得越出 run 根；符号链接到 run 根之外拒绝。
  - `W-04` 与 `W-02` 一致：绝对、规范化 POSIX 路径；符号链接按 OS 语义跟随；非普通文件 `415`。

## 4 能力声明

- 新增 token `file-preview-images`，顺序无语义；表示该 client 已实现 `O-12` 与 `W-04`。
- **建议口径**：观测 HTTP 启动成功时声明；未实现该能力的旧 client 不声明。它表示“已实现”，不表示 `W-04` 当前一定可用：`W-04` 仍受 `[observability.http].workspace_files_enabled` 约束，关闭时返回 `403 workspace_files_disabled`。
- `workspace-files` 能力语义不变：仍只在观测 HTTP 启动成功且 `workspace_files_enabled=true` 时声明，用于 `W-01`–`W-03`。
- 这样 `O-12` 不依赖工作区文件面开关；运行文件图片预览在只开启观测面时也可用。编排侧对 `API-69` / `API-70` 都会按 `file-preview-images` 检查；`W-04` 关闭由 client 以 `403` 表达。

> 若要求 `file-preview-images` 只在“两个文件面都开启”时才声明，则只开观测面时 `O-12` 也会被工作区开关阻断；本提案不建议该口径。

## 5 实现切分

- **共享规则**：新增一个共享的纯模块，集中 `MAX_PREVIEW_IMAGE_BYTES`、MIME 白名单与魔数识别；不新增有状态服务或组件。
- **`CMP-workspace`**：`WorkspaceFileReader` 增加图片读取方法，复用现有 run 根路径约束、越界与权限错误。
- **`CMP-workspace-files`**：`AbsoluteWorkspaceFiles` 增加图片读取方法，复用现有绝对路径校验、`stat`/`fstat` 与错误映射。
- **`CMP-observer`**：新增 `O-12` 与 `W-04` 路由，增加二进制响应助手；路由只负责参数、方法与响应，文件操作仍委托现有端口。
- **`CMP-cli`**：`pollExtraCapabilities` 在观测 HTTP 启动成功后追加 `file-preview-images`。
- **契约/文档**：更新 `client-observability-v1`、`client-workspace-files-v1`、`CMP-observer`、`CMP-workspace`、`CMP-workspace-files` 规格、架构与测试矩阵。

建议落点（按 client 现有目录）：

| 位置 | 变更 |
|---|---|
| `src/components/shared/image.ts`（新增） | 8 MiB 上限、白名单、魔数识别（纯函数） |
| `src/components/workspace/files.ts` | `readImage`：run 根内路径、拒绝符号链接/非普通文件、权限与越界错误 |
| `src/components/workspace-files/files.ts` | `readImage`：绝对路径、跟随符号链接、权限与非普通文件错误 |
| `src/components/observer/http-types.ts` | 端口方法、图片响应类型 |
| `src/components/observer/routes.ts` | `O-12` |
| `src/components/observer/workspace-routes.ts` | `W-04` |
| `src/components/observer/server.ts` | `O-12` 路由分派 |
| `src/components/observer/http.ts` | 二进制响应助手；错误信封保留 `details` |
| `src/components/cli/poll-capabilities.ts` | 追加 `file-preview-images` |
| `docs/design/contracts/*`、组件规格、`docs/design/architecture.md` | 契约与现行真相 |
| `tests/components/{workspace-files,observer,cli}/` | 魔数、上限、路径、错误、能力测试 |

## 6 错误与兼容

- 继续保持观测面既有错误信封；`413`/`415` 在图片相关错误上带 `details`。其余错误码沿用现有口径。
- 新增端点全部是 `GET` 加法；不改协议版本、不新增执行面端点、不新增配置键。
- 旧 client 不声明 `file-preview-images`，编排侧在调用前返回 `409 client_unsupported`（`reason=capability_missing`、`capability=file-preview-images`），不伪装成文件不存在。
- 现有 `O-09`/`O-10`、`W-01`/`W-02` 的响应与限制不变；`O-10` 文本/二进制判定不变，`W-02` 1 MiB 文本窗口不变。

## 7 验收

真实图片样本放在本工序 [`fixtures/`](fixtures/README.md)：包含 2×2 的真实 PNG / JPEG / GIF / WebP / BMP / AVIF，以及文本伪装 `.png`、SVG、PDF、ZIP 反例；`exact.png` / `oversize.png` 按 README 命令本地生成，不入库。client 可直接取用或复制到自己的测试目录。

1. 真实 PNG / JPEG / GIF / WebP / BMP / AVIF 文件分别返回 `200`、`content-type`、`content-length`、`no-store`、`nosniff`，响应体字节与文件一致。
2. `.png` 实为文本、SVG、PDF、ZIP 返回 `415 unsupported_file`；目录、非普通文件与超出 8 MiB 分别返回约定错误。
3. 恰好 8 MiB 通过；8 MiB + 1 字节返回 `413 payload_too_large`，`details.limit=preview_image_bytes`、`details.maxBytes=8388608`。
4. 路径越界、缺失文件、权限不足、run 不存在/已清理、工作区文件面关闭分别返回约定错误。
5. 观测 HTTP 启动成功时 poll 声明 `file-preview-images`；`workspace-files` 仍按原开关声明；HTTP 未启动或旧 client 不声明。
6. `bun run typecheck`、`bun test`、`bun run docs:check`、`bun run quality:gate` 通过；现有观测面与工作区文件面测试不回归。

## 8 完成后交接

client 完成后请回传：实际端点与响应头、能力声明行为、错误码与 `details`、测试命令与结果、与本提案的偏差。编排侧据此实现 `API-69` / `API-70`、`CMP-observability-client` 原始读取端口、能力门禁与 OpenAPI，再产出 UI 接入交接。
