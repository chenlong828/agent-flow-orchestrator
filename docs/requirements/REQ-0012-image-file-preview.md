---
layer: requirements
module: global
status: delivered
updated: 2026-12-23
req: REQ-0012
---

# REQ-0012 运行与工作区文件的图片原始字节预览

## 1 场景叙述

研发人员在运行详情/人工确认视图或 client 工作区文件视图中选中一张受支持的图片（PNG / JPEG / GIF / WebP / BMP / AVIF）：前端按同源地址加载图片并直接显示；文本与代码文件继续用现有 `API-49` / `API-67` 读取。图片字节由 client 从本地文件读取并按实际字节校验类型，编排侧只做能力检查、转发与响应头组装，不经 JSON、base64 或文本转换。

## 2 价值

不做的话，运行 task-space 与 client 工作区里的图片只能显示「二进制文件，暂不支持预览」，人工确认与代码审阅必须离开页面去本机找文件。图片本身是方案截图、界面截图、架构图等常见交付物；不能预览会让「文件」视图对这类交付物失效。

## 3 非目标

- 不支持 SVG、PDF、ZIP 等非白名单类型；SVG 的可变 XML 与外部资源风险不在本期处理。
- 不新增代码/文本读取接口，不改 `API-49` / `API-67` 及 `O-10` / `W-02` 的文本、二进制元数据语义。
- 不做图片全屏阅读、缩放、裁剪、OCR 或前端内存解码；由 UI 项目后续定义。
- 不做 `Range`、`ETag`、`If-None-Match`、缓存或断点续传。
- 不做 client 文件写入、删除、上传或通用下载。
- 不在本仓库修改 client 或 UI 代码；client 按交接提案实现，UI 在后端完成后另行接入。

## 4 约束

- 原始图片单张上限 **8 MiB（8,388,608 字节）**；恰好 8 MiB 通过，超过 `413 payload_too_large`，`details.limit=preview_image_bytes`、`details.maxBytes=8388608`。
- MIME 白名单：`image/png`、`image/jpeg`、`image/gif`、`image/webp`、`image/bmp`、`image/avif`；类型必须由实际字节魔数判定，不能只信扩展名。
- 成功响应用原始字节返回，带 `Content-Type`、`Content-Length`（可 stat 时）、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Content-Disposition: inline`（文件名安全编码）；不做 JSON 包装。
- 只读；鉴权与同组现有文件接口一致；图片字节不写日志、错误 message 或跟踪字段。
- 复用现有 client 观测 HTTP 与工作区文件面开关，不新增配置项；能力声明只用既有 `X-Executor-Capabilities`，新增 token `file-preview-images`。
- 现有文件列表/内容接口与 DTO 不变；旧 client 未声明能力时返回 `409 client_unsupported`，不误报文件不存在。
- 服务端不直接访问 client 文件系统；图片由 client 读取、校验后经观测面返回。

## 5 影响场景

- `SCN-0310` 客户端工作区发现与登记：新增 `API-70` 的图片预览成功与错误断言（已落）。
- `SCN-0305` 运行文件浏览：该场景卡目前仍是欠账；本次不补建，新增的图片场景 `SCN-0313` 独立覆盖图片原始字节。
- `SCN-0313` 运行与工作区图片原始字节预览：已新建并通过 3 正 1 反（编排侧边界）。
- 不改变现有运行启动、确认/取消、归档、工作流定义与执行面调度场景的断言。

## 6 澄清记录

| 日期 | 问题 | 结论 |
|---|---|---|
| 2026-12-23 | 交付顺序 | 先由本仓库写 client 施工提案，用户转交 client 完成后，再实现编排侧 `API-69`/`API-70`，最后通知 UI 接入。 |
| 2026-12-23 | 契约取值 | 按 UI 提案建议执行：8 MiB；PNG / JPEG / GIF / WebP / BMP / AVIF；SVG 首期排除；能力 token `file-preview-images`；端点 `API-69`/`API-70`、`O-12`/`W-04`；复用现有开关；`Content-Disposition: inline` 且文件名安全编码。 |
| 2026-12-23 | 代码文件 | 继续复用 `API-49` / `API-67`，本次不新增代码文件读取端点。 |
| 2026-12-23 | 实现顺序（追加） | client 提案先交用户转交；编排侧按已确认契约先行实现 `API-69`/`API-70`，不等待 client；client 完成后再补真实图片联调与 UI 交接。 |
| 2026-12-23 | 场景落点 | 新建 `SCN-0313`（编排侧边界 verified）；`SCN-0310` 增加 `API-70` 断言；`SCN-0305` 仍是独立欠账，不在本次补建。 |

## 7 状态

`delivered`（2026-12-23）：编排侧 `API-69`/`API-70`、适配器、能力门禁、OpenAPI、`SCN-0313` 与 `SCN-0310` 断言已实现并通过测试；client 侧 `O-12`/`W-04` 与 `file-preview-images` 已实现并提交 `76c5100`；真实 client + 编排侧 API 与真实任务生成图片文件均已完成 live 验证。UI 接入由 UI 项目按交接件实现；`SCN-0305` 仍为独立欠账。
