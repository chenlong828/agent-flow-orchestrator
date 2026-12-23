---
layer: works
module: global
status: active
updated: 2026-12-23
procedure: 2026-12-23-image-preview
level: P2
---

# 评审：编排侧图片原始字节读取（`API-69` / `API-70`）与 client 提案

## 1 结论

**通过（编排侧范围）**。blocker 0；decision 8 已落实现/测试/规格；hold 5 已登记。client 侧的 `O-12` / `W-04` 实现与 review/result 已完成，但 client 工作区改动尚未提交，client review 明确要求用户 P2 最终确认后交付；整体工序待该确认与 client 提交后收口。

## 2 Blocker

无。

## 3 Decision now

| 编号 | 决策 | 依据 | 落点 |
|---|---|---|---|
| `D-01` | `file-preview-images` 在观测 HTTP 启动成功即声明，与 `workspace_files_enabled` 无关；`W-04` 仍受该开关约束；`API-70` 只按 `file-preview-images` 门禁，不额外要求 `workspace-files` | 运行文件图片预览不应被工作区开关阻断；`W-04` 关闭由 client 返回 `403 workspace_files_disabled`，与 `API-70` 的 409 能力缺失区分 | `CMP-run-orchestrator`、`CMP-client-workspace`、`executor-http-v3` §11.10、`http-gateway/spec.md` §4.3 |
| `D-02` | 编排侧校验响应 `Content-Type` 白名单与 `Content-Length`，将 `content-length` 作为成功响应必需头；魔数校验由 client 负责 | client 是文件字节与类型权威；编排侧不缓冲/不重读图片；缺失长度无法生成正确的 `Content-Length`，按 client 非法响应处理 | `CMP-observability-client`、`kernel` 图片常量、`client-proposal.md` |
| `D-03` | client `413 payload_too_large` / `415 unsupported_file` 在适配器映射为 `PreviewImageTooLargeError` / `UnsupportedFileError`；其它 4xx 保留 `ClientObservabilityHttpError` 状态与错误码 | 提供稳定 `details`（`limit`/`maxBytes`、`reason`），同时不改变既有文件接口的 4xx 透传语义 | `observability-client/adapter.ts`、`kernel/errors.ts`、`http-gateway/respond.ts`、`TC-IMG-001` |
| `D-04` | `API-69`/`API-70` 成功响应由网关统一写 `Content-Type`、`Content-Length`、`Content-Disposition: inline; filename*=UTF-8''<安全编码文件名>`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`；不返回 `ETag`/`Range`/`X-Checksum-Sha256` | 文件名由编排侧按请求路径生成，不信任 client 文件名；与提案成功响应头一致 | `http-gateway/respond.ts#image`、`run-file-raw.ts`、`client-workspace.ts`、`TC-IMG-003`/`TC-CWS-005` |
| `D-05` | 图片端点不新增表、迁移、配置或任务；复用既有观测 HTTP 与工作区文件面开关；图片不落库、不写日志 | 只读旁路能力，数据所有权与运行主路径不变 | 变更清单；`architecture.md`；`SCN-0313` |
| `D-06` | 编排侧不重复做魔数嗅探；只校验 client 返回的 MIME 响应头与长度。client 侧仍按实际字节魔数判定类型 | 提案把魔数校验放在 client；编排侧若再 sniff 需要首段缓冲，收益低且增加复杂度 | `CMP-observability-client` 行为；`client-proposal.md` §3；`design.md` §7 |
| `D-07` | `API-69`/`API-70` 的 OpenAPI operation 为 `getRunFileRaw` / `getClientWorkspaceFileRaw`；成功响应列出六种图片 MIME；`x-api-count` 76、77 个 operation、58 个 path | 编号按提案建议分配；运行时 `/openapi.yaml` 需与 `spec.md` 同步 | `http-gateway/openapi.yaml`、`openapi.test.ts`、`http-gateway/spec.md` |
| `D-08` | 为控制 `routes/run.ts` 的 `request.method` 分支基线，把 raw 路由移入 `run-file-raw.ts` 并改用路由表；编排侧质量报告违规 0 | 新增路由不应扩大既有超阈值文件；质量基线保持 | `http-gateway/routes/run-file-raw.ts`、`routes/run.ts`、`quality:report` |

## 4 Verified sound

| 范围 | 证据 |
|---|---|
| 编排侧全量检查 | `bun run check`：536 pass / 1 skip / 0 fail；`docs:check` 25 场景 |
| OpenAPI 与 DTO | 新 operation、成功 MIME、错误响应、`unsupported_file` 枚举；`openapi.test.ts` 的 76/77/58 计数与引用解析通过 |
| 能力门禁 | `API-69`/`API-70` 在调用 client 前检查 `file-preview-images`；`client_not_seen`/`capability_missing` 映射到 `409 client_unsupported`；`TC-IMG-004`/`TC-CWS-005` |
| 原始字节与响应头 | `TC-IMG-001`/`003`、`TC-CWS-005`：六种图片、响应头、字节与 `details` |
| 413/415 | 适配器与网关映射 `PreviewImageTooLargeError` / `UnsupportedFileError`；`details` 与提案一致 |
| 既有接口不回归 | `API-48`/`API-49`/`API-66`/`API-67` 的字段、文本/二进制元数据语义与既有测试不变 |
| 跨仓库 | 真实 client 观测 HTTP + 编排侧适配器探针 `CROSS_REPO_IMAGE_RAW_OK`；最新 client 代码复跑通过；client `bun run check` 328 pass、docs:check 2 场景、`quality:gate` 0 违规 |
| 契约/文档 | `http-gateway`、`run-orchestrator`、`client-workspace`、`observability-client`、`kernel` 规格，`executor-http-v3` §11.10，`SCN-0313`/`SCN-0310`、`REQ-0012`、`architecture.md`、`README.md` 已同步 |
| UI 交接 | `ui-handoff.md` 写明 BFF 流式白名单、`<img>` 加载、错误文案与 UI 验收 |

## 5 Hold

| 编号 | 事项 | 不阻塞理由 / 去向 |
|---|---|---|
| `H-01` | client 工作区改动尚未提交；client review 要求用户做 P2 最终确认 | 实现、全量检查与 client review/result 均已完成；由用户最终确认后由 client 侧提交 |
| `H-02` | 真实 API-69/70 的 live `curl` 走查未做 | 本机 dev 数据库的 run 与常驻 client 的 `FileRunRegistry` 不匹配，无法用现有 run 复现；跨仓库适配器探针已覆盖真实 client HTTP + 图片字节/错误/限额。可在 client 提交后用临时环境补 |
| `H-03` | UI 接入 | 后端接口与 UI 交接已完成；UI 为独立项目，另开工序 |
| `H-04` | `SCN-0305` 运行文件浏览场景卡仍是欠账 | 图片场景 `SCN-0313` 已独立覆盖；不把新的图片断言塞入无关场景 |
| `H-05` | client 侧开发本机常驻实例需 restart/reload 才会声明 `file-preview-images` | client 侧运维事项；不影响代码与测试结论 |

## 6 确认记录

- 2026-12-23：用户确认契约按 UI 提案建议执行（8 MiB、六种图片、SVG 排除、`file-preview-images`、`API-69`/`API-70`/`O-12`/`W-04`、复用开关、inline 文件名）。
- 2026-12-23：用户指定顺序为先给 client 提案、再改编排侧、最后通知 UI；编排侧按此实现并提交。
- 2026-12-23：client 侧实现与全量检查通过；client review/result 已落，等待用户 P2 最终确认后提交。整体工序尚待该确认与提交后归档。
