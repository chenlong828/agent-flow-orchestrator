---
layer: works
module: global
status: closed
updated: 2026-12-23
procedure: 2026-12-23-image-preview
level: P2
---

# 评审：编排侧图片原始字节读取（`API-69` / `API-70`）与 client 提案

## 1 结论

**通过（编排侧范围）**。blocker 0；decision 9 已落实现/测试/规格；hold 4 已登记。client 侧的 `O-12` / `W-04` 已实现、全量检查通过并提交 `76c5100`；真实 client 与编排侧 `API-69`/`API-70` 已用真实图片样本完成 live 验证。DSH 升级到 `0.3.0-rc.4` 后，真实任务生成 `images/` 与 `workspace-images/` 并通过 API 验证；本工序后端范围收口。

## 2 Blocker

无。

## 3 Decision now

| 编号 | 决策 | 依据 | 落点 |
|---|---|---|---|
| `D-01` | `file-preview-images` 在观测 HTTP 启动成功即声明，与 `workspace_files_enabled` 无关；`W-04` 仍受该开关约束；`API-70` 只按 `file-preview-images` 门禁，不额外要求 `workspace-files` | 运行文件图片预览不应被工作区开关阻断；`W-04` 关闭由 client 返回 `403 workspace_files_disabled`，与 `API-70` 的 409 能力缺失区分 | `CMP-run-orchestrator`、`CMP-client-workspace`、`executor-http-v3` §11.10、`http-gateway/spec.md` §4.3 |
| `D-02` | 编排侧校验响应 `Content-Type` 白名单与 `Content-Length`，将 `content-length` 作为成功响应必需头；魔数校验由 client 负责 | client 是文件字节与类型权威；编排侧不重新嗅探图片；缺失长度无法生成正确的 `Content-Length`，按 client 非法响应处理 | `CMP-observability-client`、`kernel` 图片常量、`client-proposal.md` |
| `D-03` | client `413 payload_too_large` / `415 unsupported_file` 在适配器映射为 `PreviewImageTooLargeError` / `UnsupportedFileError`；其它 4xx 保留 `ClientObservabilityHttpError` 状态与错误码 | 提供稳定 `details`（`limit`/`maxBytes`、`reason`），同时不改变既有文件接口的 4xx 透传语义 | `observability-client/adapter.ts`、`kernel/errors.ts`、`http-gateway/respond.ts`、`TC-IMG-001` |
| `D-04` | `API-69`/`API-70` 成功响应由网关统一写 `Content-Type`、`Content-Length`、`Content-Disposition: inline; filename*=UTF-8''<安全编码文件名>`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`；不返回 `ETag`/`Range`/`X-Checksum-Sha256` | 文件名由编排侧按请求路径生成，不信任 client 文件名；与提案成功响应头一致 | `http-gateway/respond.ts#previewImage`、`run-file-raw.ts`、`client-workspace.ts`、`TC-IMG-003`/`TC-CWS-005` |
| `D-05` | 图片端点不新增表、迁移、配置或任务；复用既有观测 HTTP 与工作区文件面开关；图片不落库、不写日志 | 只读旁路能力，数据所有权与运行主路径不变 | 变更清单；`architecture.md`；`SCN-0313` |
| `D-06` | 编排侧不重复做魔数嗅探；只校验 client 返回的 MIME 响应头与长度。client 侧仍按实际字节魔数判定类型 | 提案把魔数校验放在 client；编排侧若再 sniff 需要首段缓冲，收益低且增加复杂度 | `CMP-observability-client` 行为；`client-proposal.md` §3；`design.md` §7 |
| `D-07` | `API-69`/`API-70` 的 OpenAPI operation 为 `getRunFileRaw` / `getClientWorkspaceFileRaw`；成功响应列出六种图片 MIME；`x-api-count` 76、77 个 operation、58 个 path | 编号按提案建议分配；运行时 `/openapi.yaml` 需与 `spec.md` 同步 | `http-gateway/openapi.yaml`、`openapi.test.ts`、`http-gateway/spec.md` |
| `D-08` | 为控制 `routes/run.ts` 的 `request.method` 分支基线，把 raw 路由移入 `run-file-raw.ts` 并改用路由表；编排侧质量报告违规 0 | 新增路由不应扩大既有超阈值文件；质量基线保持 | `http-gateway/routes/run-file-raw.ts`、`routes/run.ts`、`quality:report` |
| `D-09` | 网关在 `previewImage` 中先把上游图片流读成有界字节（≤8 MiB），校验字节数与 `sizeBytes` 一致后再以字节体写出；适配器与 service 仍以流传递。同时把 `avif` 加入运行文件列表的二进制扩展名集合 | Bun 对较大的流式 Response 会自动改为 chunked，20 KiB 起即丢失约定的 `Content-Length`；有界缓冲保证响应头契约，BFF 仍可流式转发，内存上限与 client 同量级。AVIF 不应在 `API-48` 被标为可文本预览 | `http-gateway/respond.ts#previewImage`、`run/client-observability.ts`、`TC-PREVIEW-001`、live API 验证 |

## 4 Verified sound

| 范围 | 证据 |
|---|---|
| 编排侧全量检查 | `bun run check`：536 pass / 1 skip / 0 fail；`docs:check` 25 场景 |
| OpenAPI 与 DTO | 新 operation、成功 MIME、错误响应、`unsupported_file` 枚举；`openapi.test.ts` 的 76/77/58 计数与引用解析通过 |
| 能力门禁 | `API-69`/`API-70` 在调用 client 前检查 `file-preview-images`；`client_not_seen`/`capability_missing` 映射到 `409 client_unsupported`；`TC-IMG-004`/`TC-CWS-005` |
| 原始字节与响应头 | `TC-IMG-001`/`003`、`TC-CWS-005`：六种图片、响应头、字节与 `details` |
| 413/415 | 适配器与网关映射 `PreviewImageTooLargeError` / `UnsupportedFileError`；`details` 与提案一致 |
| 既有接口不回归 | `API-48`/`API-49`/`API-66`/`API-67` 的字段、文本/二进制元数据语义与既有测试不变 |
| 跨仓库 | 真实 client 观测 HTTP + 编排侧适配器探针 `CROSS_REPO_IMAGE_RAW_OK`；最新 client 代码复跑通过；client `bun run check` 328 pass、docs:check 2 场景、`quality:gate` 0 违规；client 已提交 `76c5100` |
| 真实 API live 验证 | 真实 client + 编排侧 `API-69`/`API-70`：六种图片各 3 个入口共 18 个正例、4 类反例 `415`、`404`、恰好 8 MiB `200`、超 1 字节 `413` 均通过；`API-48` 中 AVIF 为二进制、不可文本预览 |
| 任务生成型 live 验证 | DSH `0.3.0-rc.4` 后 run `01a2a20d-8f8a-72c8-ab9f-fd5ecb307abc` `succeeded`；task-space `20261223-163847` 生成 `images/` 10 文件与 `README.md`/`result.md`，`workspace-images/` 生成 6 张图片；再次通过 `API-69`/`API-70` |
| 契约/文档 | `http-gateway`、`run-orchestrator`、`client-workspace`、`observability-client`、`kernel` 规格，`executor-http-v3` §11.10，`SCN-0313`/`SCN-0310`、`REQ-0012`、`architecture.md`、`README.md` 已同步 |
| UI 交接 | `ui-handoff.md` 写明 BFF 流式白名单、`<img>` 加载、错误文案与 UI 验收 |

## 5 Hold

| 编号 | 事项 | 不阻塞理由 / 去向 |
|---|---|---|
| `H-01` | UI 接入 | 后端接口与 UI 交接已完成；UI 为独立项目，另开工序 |
| `H-02` | `SCN-0305` 运行文件浏览场景卡仍是欠账 | 图片场景 `SCN-0313` 已独立覆盖；不把新的图片断言塞入无关场景 |
| `H-03` | 编排侧 `quality:gate` 仍因既有 WARN 退出 1 | `quality:report` 违规 0；基线 WARN 是存量债务，本次未新增规则违规 |
| `H-04` | client 侧开发本机常驻实例需 restart/reload 才会声明 `file-preview-images` | 已在 live 验证中确认当前常驻 client 声明了能力；后续换新版本仍需按该方式生效 |

## 6 确认记录

- 2026-12-23：用户确认契约按 UI 提案建议执行（8 MiB、六种图片、SVG 排除、`file-preview-images`、`API-69`/`API-70`/`O-12`/`W-04`、复用开关、inline 文件名）。
- 2026-12-23：用户指定顺序为先给 client 提案、再改编排侧、最后通知 UI；编排侧按此实现并提交。
- 2026-12-23：client 侧实现、全量检查、review/result 完成并提交 `76c5100`；用户要求尝试走真实任务验证图片文件。
- 2026-12-23：真实 client + `API-69`/`API-70` 图片路径 live 验证通过；发现并修复大图 `Content-Length` 丢失与 AVIF 列表元数据。
- 2026-12-23：DSH 升级到 `0.3.0-rc.4` 后重试任务生成成功，任务生成的图片再经 `API-69`/`API-70` 验证通过；本工序收口。
