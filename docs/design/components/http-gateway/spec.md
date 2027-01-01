---
layer: design
module: http-gateway
status: current
component: CMP-http-gateway
updated: 2026-12-31
---

# `CMP-http-gateway` 组件规格与 REST API 契约

> 本文是本仓库的外部 HTTP 契约。本仓库只提供 HTTP API，不提供 CLI、库或产品 UI；UI 是独立项目，若接入只按本文调用，双方互不进入对方项目改代码。Swagger UI 是开发者文档，不是产品 UI。

## 1 主目标

把 HTTP 请求翻译为 B1/B3 用例调用，校验传输层形状，映射 DTO 与错误；同时托管开发者 API 文档。是唯一对外暴露 HTTP 面的组件。

**不负责**：业务规则、SQL、读模型拼装、状态推进、包结构解析、B1/B3 之外的业务端点。文档子模块只读取静态文件，不接触业务数据。

**方法归属**：领域方法、领域输入/输出类型与不变量在各组件规格；本文只定义端点、DTO 与错误映射。

**数据所有权**：无表、无缓存、不写数据库；不直接读写存储根。

**机器可读契约**：由本组件在运行时通过 `GET /openapi.yaml` 直接导出，供 Swagger UI、Postman 或外部接口项目导入；文件是 `CMP-http-gateway` 的组件内资产，不在 `docs/` 维护静态副本。`spec.md` 仍是契约权威，两者冲突时以本文为准。Swagger UI 页面在 `/docs`。

## 2 契约原则

- 基础路径：`/api/v1`；健康检查 `/healthz` 不在 API 版本内。
- REST 契约权威版本：本文；领域方法/类型权威在各组件规格。外部 UI 若接入，按本文实现适配层与契约测试。
- 两个独立项目之间不共享源码、类型或数据库；只通过 HTTP 契约交互。
- 兼容性：新增可选字段/端点视为兼容；删除/重命名字段、改变语义、新增必填字段视为破坏性变更，需 `/api/v2` 或明确迁移窗口。
- 调用方应忽略未知响应字段；本项目不依赖外部 UI 的 `MOCK` 结构。
- 无登录/鉴权；只监听 `127.0.0.1`；`X-Actor` 只用于显示，不是身份。

## 3 通用约定

### 3.1 请求/响应

- 默认 `Content-Type: application/json; charset=utf-8`；JSON 响应 UTF-8。
- 例外 1：`GET /skills/{id}/document` 返回 `text/markdown; charset=utf-8`，带 `ETag: "<revision>"`；请求带相同 `If-None-Match` 时返回 304、无响应体。该端点不做 `enabled` 过滤。
- 例外 2：`GET /skills/{id}/download` 返回 `application/zip`，带 `ETag`、`Content-Length`、`Content-Disposition: attachment`、`Cache-Control: no-cache` 与 `X-Content-Type-Options: nosniff`；`If-None-Match` 命中返回 304。
- 例外 3：`POST /skill-drafts/{id}/files` 请求为 `multipart/form-data`，字段 `path`（文本）与 `file`（二进制）；一次只传一个文件。
- 例外 4：`POST /workflows/import-bundle` 请求为 `multipart/form-data`，字段 `file`（zip）；上限 512 MiB，超出 413。
- 例外 5：`GET /workflows/{id}/bundle` 返回 `application/zip`，带 `Content-Length`、`Content-Disposition: attachment`、`Cache-Control: no-cache` 与 `X-Content-Type-Options: nosniff`。
- ID 为 UUIDv7 字符串；时间为 ISO-8601 UTC 字符串；金额不涉及。
- 创建：Harness/工具/专家 `POST` 成功 201，返回资源详情，`Location: /api/v1/<resource>/<id>`；触发器、预定义任务与触发器任务绑定创建成功 201，返回 `{id,revision}`，`Location` 指向资源；Skill 新建走 `POST /skill-drafts/{id}/save`，成功 201 返回 `SaveSkillResult`，`Location: /api/v1/skills/{id}`。
- 更新：Harness/工具/专家 `PUT` 成功 200，返回资源详情；触发器与预定义任务用 `PATCH` 部分更新，成功 200 返回 `{id,revision}`；触发器任务绑定没有通用更新，只通过启停端点修改；Skill 更新走 `POST /skill-drafts/{id}/save`，成功 200 返回 `SaveSkillResult`；已移除 `POST /skills` 与 `PUT /skills/{id}`，调用按 404 `not_found` 处理。
- 草稿：`POST /skill-drafts` 成功 201，返回 `SkillDraft` 与 `Location`；文件上传/改名成功 200，返回 `{file,files}`；保存成功消费草稿。
- 启停：`PATCH .../enabled`，请求体 `{enabled:boolean}`，成功 200，返回资源详情；触发器与触发器任务绑定启停成功 200，返回 `{id,revision}`；预定义任务本身没有启停。
- Harness/工具/专家等写操作返回的资源详情由 `catalog` 组合；HTTP 在写入成功后按 ID 回读，不在路由层拼字段；触发器、预定义任务与触发器任务绑定写操作返回 `{id,revision}`，详情通过 `GET` 回读；Skill 保存返回 `SaveSkillResult`，需要详情时再 `GET`。
- 若写入已提交但回读失败，响应 500；调用方可用 `Location` / `GET` 重试，不把 500 当作未写入。
- 删除：成功 204，无响应体。
- 列表：`{items,total,limit,offset}`；默认 `limit=50`，上限 200；`offset>=0`。
- `limit` / `offset` 必须是整数且落在上述范围；越界或非整数返回 400，不截断。
- 单资源：直接返回对象，不包 `data`。

```json
{ "items": [], "total": 0, "limit": 50, "offset": 0 }
```

- `q`：按名称大小写不敏感包含匹配；各资源可筛选字段见 DTO 段。
- `sort`：只接受该资源列出的值；非法值 400。默认 `updatedAt:desc`。
- 可选请求头 `X-Actor`（显示用）；请求/响应可带 `X-Request-Id`，响应回显。
- 未知查询参数忽略；未知请求体字段拒绝（400），避免静默丢字段。
- 无 CORS 配置；外部调用方若跨源，由部署层同源代理或调用方处理，不在本仓库范围。

### 3.2 并发与幂等

- Harness/工具/专家/工作流/触发器/预定义任务/触发器任务绑定的更新、删除、启停，专家装配，工作流保存定义，以及 Skill 的启停、删除，必须带 `If-Match: "<revision>"`；`revision` 从 1 开始，每次写 +1；触发器自动调度推进不递增 `revision`，预定义任务更新也不递增绑定的 revision。工作流复制、校验、导入（含整体包导入）不需要 `If-Match`。
- 已有 Skill 草稿保存必须带 `If-Match: "<baseRevision>"`；新建草稿保存不带 `If-Match`，带了返回 400。
- 缺少 `If-Match`：428 `precondition_required`；格式非法 400 `validation_error`。
- 版本不匹配：409 `revision_conflict`，`details.currentRevision` 返回当前值；草稿保存不消费草稿。
- 创建其他资源不要求 `If-Match`；重复名称返回 409 `name_conflict`。
- 同一草稿并发保存：一个成功并删除草稿，另一个 404；不同草稿基于同一 revision：先保存者成功，后保存者 409，草稿保留。
- 保存响应丢失：刷新 Skill 确认；不要盲目重试同一草稿。
- `DELETE` 重复调用：第二次 404；不承诺幂等 204。草稿取消例外：已过期但可清理按 204，已清理 404。

### 3.3 错误体

```json
{
  "error": {
    "code": "referenced",
    "message": "资产仍被引用，不能删除",
    "details": {
      "asset": { "type": "tool", "id": "...", "name": "trace_call_chain" },
      "references": [
        { "type": "expert", "id": "...", "name": "方案设计专家" }
      ]
    },
    "requestId": "..."
  }
}
```

| HTTP | `code` | 触发 |
|---:|---|---|
| 400 | `validation_error` | 字段缺失/类型错误/枚举非法/范围越界/请求体未知字段/路径非法/`If-Match` 格式非法 |
| 404 | `not_found` | 资源或引用目标不存在；草稿已清理 |
| 404 | `run_not_found` | 产品面 run 端点：运行不存在或不属于该 client |
| 404 | `session_not_linked` | 节点尚未关联执行会话（`API-50`–`API-53`、`API-89`）；`details` 含 runId/nodeId |
| 404 | `subagent_not_found` | `API-89`：`subagentRef` 不在当前 visit 窗口或根后代中 |
| 409 | `name_conflict` | 名称大小写不敏感重复 |
| 409 | `binding_conflict` | Harness 登记执行节点时 `clientId` 已被其他 Harness 占用（`details.clientId`），或该 token 已被其他节点使用（`details.field=clientToken`，不回显 token 值） |
| 409 | `workspace_conflict` | 客户端工作区名称或路径重复；`details.field` 为 `name`/`path` |
| 409 | `client_unsupported` | client 未声明所需能力；`details.capability` 为缺失能力 token（含 `run-inputs`、`run-input-attachments` 等）、`reason` 为 `client_not_seen`/`capability_missing`；消息「执行节点不支持该能力」；启动含非图片附件且缺 `run-input-attachments` 时 `capability` 固定为该 token 且不建 run、暂存行保持 `staged` |
| 409 | `revision_conflict` | `If-Match`/baseRevision 与当前 revision 不一致 |
| 409 | `referenced` | 删除时仍有引用；`details.references` 非空，可含 `type="run"` 的未终态运行；终态 run 不阻止删除 |
| 409 | `file_conflict` | 草稿附件改名目标已存在；`details.path`、`newPath` |
| 410 | `draft_expired` | 草稿记录仍在但已过期；`details.expiresAt` |
| 410 | `observation_gone` | client 观测面根 session 日志缺失（`API-88`/`API-89`；attempt 命中但 DSH 日志已清理/不可用） |
| 410 | `subagent_gone` | `API-89`：子代理日志缺失或外部模式；`details.reason` 为 `log_missing` 或 `external_mode` |
| 413 | `payload_too_large` | 单文件/文件数/包总量/草稿总量/预览图片超限；`details.limit` |
| 415 | `unsupported_media_type` | 草稿附件上传不是 `multipart/form-data` |
| 415 | `unsupported_file` | 预览图片类型不在白名单或字节魔数不符；`details.reason=unsupported_image_format` |
| 422 | `skill_md_too_large` | 生成的 `SKILL.md` 超过 16384 字节；`details.limitBytes`、`actualBytes` |
| 422 | `subagent_unreadable` | 根/子日志损坏、格式不支持或超限；`details={scope,reason}`（`root`/`subagent`，`corrupt_log`/`unsupported_format`/`too_large`） |
| 428 | `precondition_required` | 需要 `If-Match` 但缺失 |
| 500 | `package_unavailable` | 已保存包的 zip 或 `SKILL.md` 缺失/损坏；`details.skillId` |
| 500 | `internal` | 未分类服务端错误；不返回堆栈/SQL |
| 502 | `client_observability_unauthorized` | client 观测面鉴权失败（401）；`API-88`/`API-89` 等观测代理端点 |
| 502 | `client_observability_invalid` | client 观测面响应非法/超限/缺字段 |
| 503 | `service_unavailable` | 数据库不可用，或无法归类的内部读失败；`/healthz` 同样返回 503 |
| 504 | `client_observability_unavailable` | client 观测面不可达、超时、返回 5xx，或按 Harness 代理失败（见 [`CMP-observability-client`](../observability-client/spec.md) §3.3：`details.proxy={type,host,port,stage}`，`stage` 为 `proxy_unreachable`/`proxy_auth_failed`/`proxy_connect_failed`/`proxy_protocol_error`，消息脱敏不含用户名/口令；非代理不可用/超时错误保持既有 `details` 语义） |

- `message` 中文；`code` 稳定英文；`details` 按错误类型定义。
- `payload_too_large` 的 `details.limit` 取 `file_bytes` / `file_count` / `package_bytes` / `draft_bytes`，并带 `limitValue`、`actualValue`；预览图片超限为 `details.limit=preview_image_bytes`、`details.maxBytes=8388608`。
- 路径 `id` 必须是 UUID；格式不合法返回 400 `validation_error`，格式合法但资源不存在返回 404。
- 请求体引用的目标（`harnessId`、`categoryCode`、`skillId`、`toolId`）不存在用 400 `validation_error`，`details.field` 指向字段。
- 校验错误 `details` 至少含 `{field, reason}`；多字段可用数组。
- 错误日志：`errorResponse` 对 `AppError`（含被映射成 4xx 的领域/编排错误）在返回前用 `console.error` 记录 `code`/`status`/`message`/`requestId`（错误边界例外，质量规则 Q-23）；未分类异常仍记录原始异常并返回 `500 internal`。

## 4 端点总表

97 个已实现的产品业务端点（B1 37 + B3 10 + 运行编排 21 + 工作流整体包 2 + 客户端工作区 6 + 文件图片原始读取 2 + 预定义任务与触发器绑定 17 + Dashboard 统计 1 + Skill 单文件导入 1），`openapi.yaml` 的 `x-api-count` 为 97。`/healthz` 单独列在 §4.2；执行面 7 个已实现端点见 §4.3，不计入产品业务端点；开发者文档端点见 §4.4，不计入业务端点。

### 4.1 业务端点

| ID | 方法 | 路径 | 用例 | 用途 | 成功 |
|---|---|---|---|---|---|
| `API-01` | GET | `/harnesses` | `UC-B1-01` | Harness 列表/检索 | 200 列表 |
| `API-02` | GET | `/harnesses/{id}` | `UC-B1-01` | Harness 详情 | 200 详情 |
| `API-03` | POST | `/harnesses` | `UC-B1-01` | 创建 Harness | 201 + Location |
| `API-04` | PUT | `/harnesses/{id}` | `UC-B1-01` | 全量更新 Harness | 200 详情 |
| `API-05` | PATCH | `/harnesses/{id}/enabled` | `UC-B1-01` | 启用/停用 | 200 详情 |
| `API-06` | DELETE | `/harnesses/{id}` | `UC-B1-01` | 删除；被工具、预定义任务或未终态 run 引用则 409，终态 run 不阻止 | 204 |
| `API-07` | GET | `/harnesses/{id}/references` | `UC-B1-06` | 查询引用工具 | 200 引用页 |
| `API-41` | PATCH | `/harnesses/{id}/client` | `UC-B1-01` | 登记/解绑执行节点（`clientId` + 凭据） | 200 详情 |
| `API-08` | GET | `/tools` | `UC-B1-02` | 工具列表/检索 | 200 列表 |
| `API-09` | GET | `/tools/{id}` | `UC-B1-02` | 工具详情 | 200 详情 |
| `API-10` | POST | `/tools` | `UC-B1-02` | 创建工具 | 201 + Location |
| `API-11` | PUT | `/tools/{id}` | `UC-B1-02` | 全量更新工具 | 200 详情 |
| `API-12` | DELETE | `/tools/{id}` | `UC-B1-02` | 删除；被专家引用则 409 | 204 |
| `API-13` | GET | `/tools/{id}/references` | `UC-B1-06` | 查询引用专家 | 200 引用页 |
| `SKP-01` | GET | `/skills` | `UC-B1-03` | Skill 列表/检索；不读 zip | 200 列表 |
| `SKP-02` | GET | `/skills/{id}` | `UC-B1-03` | Skill 详情；`body` + `files` | 200 详情 |
| `SKP-03` | GET | `/skills/{id}/document` | `UC-B1-03` | 包内 `SKILL.md` 原文 | 200 markdown、304 |
| `SKP-04` | GET | `/skills/{id}/download` | `UC-B1-03` | 整包下载 | 200 zip、304 |
| `SKP-05` | GET | `/skill-categories` | `UC-B1-03` | 分类参考数据 | 200 列表 |
| `SKP-06` | GET | `/skills/{id}/references` | `UC-B1-06` | 查询引用专家 | 200 引用页 |
| `SKP-07` | PATCH | `/skills/{id}/enabled` | `UC-B1-03` | 启用/停用；不重建包 | 200 详情 |
| `SKP-08` | DELETE | `/skills/{id}` | `UC-B1-03` | 删除；被专家引用则 409 | 204 |
| `SKP-09` | POST | `/skill-drafts` | `UC-B1-03` | 建草稿；复制当前包或空草稿 | 201 + Location |
| `SKP-10` | GET | `/skill-drafts/{id}` | `UC-B1-03` | 读草稿清单 | 200 草稿 |
| `SKP-11` | POST | `/skill-drafts/{id}/files` | `UC-B1-03` | 上传/覆盖附件（multipart） | 200 `{file,files}` |
| `SKP-12` | PATCH | `/skill-drafts/{id}/files` | `UC-B1-03` | 附件改名/跨目录 | 200 `{file,files}` |
| `SKP-13` | DELETE | `/skill-drafts/{id}/files` | `UC-B1-03` | 删除附件 | 204 |
| `SKP-14` | DELETE | `/skill-drafts/{id}` | `UC-B1-03` | 取消草稿 | 204 |
| `SKP-15` | POST | `/skill-drafts/{id}/save` | `UC-B1-03` | 生成包并保存；消费草稿 | 200/201 + Location |
| `SKP-16` | POST | `/skills/import` | `UC-B1-03` | 导入单个 `SKILL.md` 创建新 Skill（multipart） | 201 + Location |
| `API-22` | GET | `/experts` | `UC-B1-04` | 专家列表/检索 | 200 列表 |
| `API-23` | GET | `/experts/{id}` | `UC-B1-04` | 专家详情（含装配摘要） | 200 详情 |
| `API-24` | POST | `/experts` | `UC-B1-04` | 创建专家；可带初始有序装配 | 201 + Location |
| `API-25` | PUT | `/experts/{id}` | `UC-B1-04` | 全量更新（不含装配） | 200 详情 |
| `API-26` | PATCH | `/experts/{id}/enabled` | `UC-B1-04` | 启用/停用 | 200 详情 |
| `API-27` | DELETE | `/experts/{id}` | `UC-B1-04` | 删除；被工作流或未终态 run 引用则 409，终态 run 不阻止 | 204 |
| `API-28` | PUT | `/experts/{id}/skills` | `UC-B1-05` | 整体替换有序 Skill | 200 专家详情 |
| `API-30` | PATCH | `/experts/{id}` | `UC-B1-04` / `UC-B1-05` | 聚合部分更新职责范围、人设与 Skill 装配；一次事务 | 200 专家详情 |
| `API-31` | GET | `/workflows` | `UC-B3-01` | 工作流列表/检索 | 200 列表 |
| `API-32` | POST | `/workflows` | `UC-B3-01` | 创建工作流并同时写入合法图 | 201 `{id,revision,warnings}` + Location |
| `API-33` | GET | `/workflows/{id}` | `UC-B3-01` | 工作流详情（含 graph） | 200 详情 |
| `API-34` | PUT | `/workflows/{id}` | `UC-B3-01` | 更新名称/类型/描述 | 200 详情 |
| `API-35` | DELETE | `/workflows/{id}` | `UC-B3-01` | 删除工作流及定义/引用；被预定义任务或未终态 run 引用则 409 | 204 |
| `API-36` | POST | `/workflows/{id}/copy` | `UC-B3-01` | 校验并复制图，自动处理名称后缀 | 201 `{id,revision,warnings}` + Location |
| `API-37` | PUT | `/workflows/{id}/definition` | `UC-B3-02` | 保存当前图；结构/拓扑/绑定错误 400，停用专家 warning | 200 `{workflow,warnings}` |
| `API-38` | POST | `/workflows/{id}/validate` | `UC-B3-02` | 只校验图，不写入 | 200 `ValidationReport` |
| `API-39` | GET | `/workflows/{id}/dsl` | `UC-B3-03` | 导出 JSON/YAML DSL | 200 文件 |
| `API-40` | POST | `/workflows/import` | `UC-B3-03` | 从严导入 DSL；允许空专家绑定，新建工作流 | 201 `{workflow,idMap,warnings}` |
| `API-59` | GET | `/workflows/{id}/bundle` | `UC-B3-03` | 导出整体包：工作流图 + 节点绑定专家 + Skill 原包 | 200 zip |
| `API-60` | POST | `/workflows/import-bundle` | `UC-B3-03` | 导入整体包；按 Skill → 专家 → 工作流新建，冲突加后缀 | 201 `{workflow,created,warnings}` + Location |

### 4.1.1 运行编排端点

> 设计冻结于 2026-11-11，`T-RUN-06` 实现（[`2026-11-11-workflow-run-orchestration`](../../../history/works/2026-11-11-workflow-run-orchestration/result.md)）。领域契约见 [`CMP-run-orchestrator`](../run-orchestrator/spec.md) §3；本节只定传输落点与 DTO 形状。

| ID | 方法 | 路径 | 用途 | 成功 |
|---|---|---|---|---|
| `API-42` | POST | `/workflows/{id}/runs` | 启动 run：校验可运行、校验 client 能力、绑定暂存初始资料、登记/复用实例、冻结图快照、进入工作区队列；空闲时选中并派发首节点 | 201 `{runId}` + Location |
| `API-43` | GET | `/runs/{id}` | run 详情（状态、当前节点、节点列表、归档状态；含 `RunSummary` 继承的发起方 6 字段与耗时 4 字段） | 200 `RunDetail` |
| `API-44` | GET | `/runs` | run 列表；按 `workflowId`、可重复 `state`、`clientId`、`workspacePath`、`hidden`、提示词 `q`、创建时间段 `createdFrom`/`createdTo` 过滤，`sort=queue` 可按当前工作区真实顺序排序，`limit/offset` 分页；每项含提交内容单行预览 `intentPreview`、发起方 6 字段与耗时 4 字段 | 200 `Page<RunSummary>` |
| `API-45` | POST | `/runs/{id}/cancel` | 停止 run：可选 JSON 体 `{mode?: "pause"\|"terminate"}`，缺省/空体/`{}`=`terminate`（彻底终止，既有语义）；`mode="pause"` 暂停等待恢复（仅人主动选择，保留任务/会话进入 `waiting_resume(manual_pause)`）；只影响目标 run；幂等 | 200 `RunDetail` |
| `API-46` | POST | `/runs/{id}/nodes/{nodeId}/decision` | `confirm` 或 `confirmation_request` 确认点决策 `pass` / `reject` | 200 `RunDetail` |
| `API-47` | GET | `/runs/{id}/nodes/{nodeId}/session-log` | 下载会话日志（gzip JSONL） | 200 + `Content-Encoding: gzip` |
| `API-48` | GET | `/runs/{id}/files` | client 运行文件列表（`root=task-space/workspace`） | 200 `RunFileListing` |
| `API-49` | GET | `/runs/{id}/files/content` | client 运行文件内容 | 200 `RunFileContent` |
| `API-50` | GET | `/runs/{id}/nodes/{nodeId}/session` | 代理 client session 详情 | 200 `RunSessionView` |
| `API-51` | GET | `/runs/{id}/nodes/{nodeId}/session/events` | 代理 session preview 事件 | 200 `RunSessionEventPage` |
| `API-52` | GET | `/runs/{id}/nodes/{nodeId}/session/events/stream` | 代理 client O-11 富事件 SSE | 200 `text/event-stream` |
| `API-53` | GET | `/runs/{id}/nodes/{nodeId}/session/raw` | 代理 client raw（zstd） | 200 `application/zstd` |
| `API-54` | POST | `/runs/{id}/nodes/{nodeId}/resume` | 可续跑中断节点（`waiting_resume`，含超时/外部中断/人工暂停）继续执行：可选 JSON 体 `{prompt?: string}`（trim 后空白=默认、非字符串/超 16384 UTF-8 字节 400）；进入就绪队列，取得执行位后同一 task 重开 attempt、写 `resumeSessionId`/`resumePrompt` | 200 `RunDetail` |
| `API-55` | GET | `/runs/{id}/inputs` | 列出 run 的初始资料（图片与通用附件） | 200 `{items: RunInputView[]}` |
| `API-56` | GET | `/runs/{id}/inputs/{inputId}/content` | 读取初始资料原始字节（`Content-Type=mediaType`，图片或通用附件） | 200 二进制 |
| `API-57` | POST | `/run-inputs` | 暂存单个初始资料（图片或通用附件；multipart，字段 `file`） | 201 `RunInputView` |
| `API-58` | DELETE | `/run-inputs/{inputId}` | 删除未绑定的暂存项 | 204 |
| `API-61` | PATCH | `/runs` | 批量设置运行可见性（隐藏/取消隐藏）；隐藏只允许 `done`，整批原子且幂等 | 200 `{hidden,updated}` |
| `API-62` | GET | `/runs/{id}/nodes/{nodeId}/prompts` | 节点历次提示词；按 `visit` 与实际下发顺序，同一 `visit` 可多条 | 200 `RunNodePromptList` |
| `API-69` | GET | `/runs/{id}/files/raw` | 读取运行 task-space/workspace 内图片原始字节（`root` + `path`） | 200 图片二进制 |
| `API-88` | GET | `/runs/{id}/nodes/{nodeId}/subagents` | 代理 client `O-13` 节点 visit 子代理列表（活跃/已结束、递归后代、visit 窗口隔离）；无关联会话返回 200 空态 | 200 `RunSubagentList` |
| `API-89` | GET | `/runs/{id}/nodes/{nodeId}/subagents/{subagentRef}` | 代理 client `O-14` 子代理详情与事件分页；无关联会话 404，旧 client 409 | 200 `RunSubagentDetail` |

- 错误映射：工作流/harness/run/节点不存在 → `404`；图含 `split`/`fanout`、字段非法 → `400`（`unsupported_node_type` / `validation_error`）；实例登记冲突 → `409 binding_conflict`；决策时节点不在 `waiting_confirm`、续跑时节点不在 `waiting_resume` → `409 invalid_state`；会话日志不存在 → `404 not_found`。`API-45` 新增可选体 `RunCancelRequest`（字段白名单 `RUN_CANCEL_FIELDS=["mode"]`）：`mode` 非 `pause`/`terminate` 或未知字段 → `400 validation_error`（`details.field="mode"`/`"body"`），`queued` 无任务/会话或不支持暂停的状态 → `409 invalid_state`（`details.reason="pause_not_supported"`）；旧调用空体/无 Content-Type/`{}` 完全兼容 terminate。`API-54` 新增可选体 `RunResumeRequest`（`RUN_RESUME_FIELDS=["prompt"]`）：未知字段/非法 JSON/非对象 → 400 `field="body"`；`prompt` 非字符串/trim 后超 16384 UTF-8 字节 → 400 `field="prompt"`；校验先于幂等/状态检查；409 `invalid_state` 的 `details.reason` ∈ `node_not_waiting_resume`/`task_missing`/`task_not_resumable`/`session_missing`/`harness_missing`/`instance_not_dispatchable`/`pause_not_supported`；404 `run_not_found`；503 `service_unavailable`。
- `queued` 是正常非终态：`API-42` 创建的 run、`API-46` 的决策响应与 `API-54` 的续跑响应都可能返回 `state=queued`（例如工作区正忙）；接口不暴露队列位置或预计等待时间，UI 应按非终态展示并继续轮询。`API-44` 支持 `state=queued` 过滤；`sort=queue` 可返回 running 在前的真实队列顺序（不返回独立位置字段）。
- `API-44` 的 `hidden` 取 `true`/`false`/`all`，缺省 `false`（只返回未隐藏）；`state` 可重复传入取并集，单值写法保持兼容；`queued` 可作为状态过滤值。
- `API-44` 新增可选 `clientId`/`workspacePath` 过滤：`workspacePath` 沿用启动时的绝对路径规范化（去尾斜杠、必须为绝对路径、≤1024），二者可单独或组合使用，并与 `workflowId`/`state`/`hidden` 按 AND 叠加。`sort=queue` 仅在同时提供 `clientId`、`workspacePath` 且 `state` 非空、只含 `running`/`queued` 时可用；先返回 `running`，`queued` 按已答复 → 当前运行延续 → 就绪 FIFO 排列。不新增 `RunSummary` 字段，UI 可按返回顺序显示位置；不传 `sort` 时保持 `created_at desc`。`API-61` 的 `hidden=true` 遇到任一非 `done` 运行返回 `409 invalid_state`（`details.reason=run_not_done`），任一 runId 不存在返回 `404`，两者都不部分写入；`runIds` 为空/超 200/重复/非 UUID 返回 `400`。
- `API-44` 每项返回 `intentPreview`（单行纯文本、≤160 个 Unicode 码点，含末尾省略号），由 `workflow_run.intent_markdown` 清洗截断生成，不缓存、不落库；列表仍不带完整 `intentMarkdown`。详情的 `RunDetail` 因继承 `RunSummary` 同时带 `intentPreview` 与完整 `intentMarkdown`，两者同源；旧客户端可忽略新字段，新 UI 在字段缺失时显示占位，不回调详情做 N+1。
- `API-44` 新增可选 `q`：对 `workflow_run.intent_markdown` 原文做大小写不敏感的字面子串包含匹配（`ILIKE '%…%' ESCAPE '\'`，转义 `\`、`%`、`_`；不解释 Markdown、不匹配清洗后的 `intentPreview`）。重复传取最后值，trim 后空串视为未提供；trim 后超过 200 个 Unicode 码点返回 `400 validation_error`（`details.field="q"`）。与其它过滤按 AND 组合，不改变默认排序、`limit/offset` 分页与 `total` 语义。
- `API-44` 新增可选 `createdFrom`/`createdTo`：必须是带显式时区（`Z` 或 `±HH:mm`）的 ISO-8601/RFC 3339 日期时间（需有效日期、时刻与时区偏移），按 UTC 比较并以闭区间过滤 `workflow_run.created_at`（`created_at >= createdFrom`、`created_at <= createdTo`）；重复传取最后值，单边可独立生效。空串、缺时区、仅日期、无效日期/时刻/时区返回 `400 validation_error`（`details.field` 为对应参数）；两侧都合法且 `createdFrom > createdTo` 返回 `400 validation_error`（`details.field="createdTo"`，message 说明 `createdTo` 不能早于 `createdFrom`）。与其它过滤按 AND 组合；不按 `finishedAt`/`updatedAt` 过滤，不新增错误码、索引或迁移。
- `API-44`/`API-43` 返回耗时只读派生 4 字段（整数毫秒、非负；`RunDetail` 继承）：`durationMs`（必返 number）、`agentRunMs`（number|null）、`humanWaitMs`（number|null）、`otherWaitMs`（number|null）。`durationMs = max(0, (state='done' ? finished_at : now) - created_at)`；`agentRunMs` 累计归属该 run 的 `task` 的全部 `task_attempt` 派发→结算区间（进行中当前 attempt 以响应时刻 `now` 计时；多轮确认续跑的新 task、超时续跑各 attempt、回退重入各 visit 均计入；`confirm` 节点不计入）；`humanWaitMs` 累计 confirm 节点人工等待（`auto_confirm=true` 自动通过不计、回退重入以其它已完成节点 `finished_at` 修正等待起点）、执行中确认点等待（上次 task 结束 → 续跑 task `answered_at`）、超时等待继续（上次 attempt 结算 → `task.answered_at`，进行中按 `now`；外部中断与人工暂停等待沿用同一公式，暂停任务未结算/无前序 attempt 证据返回 `null`）与进行中等待；`otherWaitMs` 仅在 `agentRunMs`/`humanWaitMs` 均非 null 时按 `max(0, durationMs - agentRunMs - humanWaitMs)` 计算（含工作区排队、调度/派发、客户端取任务等待等），否则 null。`confirm` 节点外的证据缺失（requeue 未结算 attempt、≥2 次超时恢复、历史 task 归属缺失、时间戳缺失）返回对应字段 `null`，不估算、不显示 0；同一响应所有 run 共用同一个 `now`；列表按当前页 `runIds` 批量读取 `run_node`/`task`/`task_attempt`（固定 O(1) 额外查询，无逐条详情 N+1），详情复用同一派生函数并返回一致字段；不落库、不迁移、不新增写入路径。
- `API-44`/`API-43` 返回发起方只读派生 6 字段：`initiatorType`（`manual`/`trigger`/`unknown`，必返非空）、`initiatorActor`（原始 `workflow_run.created_by`，可 null）、`triggerId`/`triggerName`、`predefinedTaskId`/`predefinedTaskName`（可 null）。存在 `trigger_execution.run_id = workflow_run.id` 关联或 `created_by='trigger'` → `trigger`；否则 `created_by` 为非空白字符串 → `manual`；否则 `unknown`。`triggerName`/`predefinedTaskName` 经关联取触发器/预定义任务当前名称（非启动快照，重命名后随当前名称；绑定被级联删除或定义不存在时为 null，但 `created_by='trigger'` 仍判为 `trigger`）；同一 run 多个 `trigger_execution` 行按 `started_at desc nulls last, id desc` 取 1 条，列表页按 `runId` 批量映射，不放大行数、不产生逐条查询 N+1。触发器手动「立即执行」不写 `trigger_execution` 且写入调用方 actor，按 `manual` 展示（已知限制，不伪造触发器名）。
- `API-42` 的 `intentMarkdown` 上限 256 KiB，超出 `400 validation_error`（`details.field=intent`）；`inputs` 0–8 项，引用 `staged` 且未过期的 `inputId`；启动引用的初始资料含图片时要求目标 client 已 poll 并声明 `run-inputs`，含至少一个非图片附件时还要求声明 `run-input-attachments`（缺失/未见 → `409 client_unsupported`，`details={capability,reason}`；纯图片只要求 `run-inputs`；不带 `inputs` 不检查能力；校验在建 run 事务前，不建 run、暂存行保持 `staged`；能力校验顺序 `run-inputs` 先于 `run-input-attachments`；引用不存在暂存行仍按 `bindForStart` 返回 `400 validation_error`，`details.field="inputs"`，不因附件检查绕过）。
- `API-57` 只接受 multipart 单文件（`file`）；图片按魔数优先判定 PNG/JPEG/WebP/GIF，并按既有规则对齐图片扩展名；非图片按清洗后文件基础名最后扩展名映射：`md`/`markdown` → `text/markdown`（保留原扩展名/大小写）、`zip` → `application/zip`（要求 ZIP 魔数 `PK\x03\x04`/`PK\x05\x06`/`PK\x07\x08` 任一，不匹配返回 400 `validation_error` `details.field="file"`）、其他/无扩展名 → `application/octet-stream`（保留原扩展名/无扩展名）；忽略客户端声明的 `mediaType`/multipart `Content-Type`；空文件 400、超 `runMaxInputFileBytes` 413；名称清洗/去重/长度 ≤120/Windows 保留名规则见 [`CMP-run-orchestrator`](../run-orchestrator/spec.md) §4.15；不执行/不解压；暂存不设 TTL，`API-58` 或启动绑定才消失。`API-58` 对已绑定项返回 `409 invalid_state`、未知 404 `input_not_found`。`API-55/56` 只返回 `state=bound` 的项，`API-56` 响应 `Content-Type` 为 `mediaType`、带 `X-Checksum-Sha256` 与 `no-store`；`mediaType` 闭集 7 类（4 种图片 + `text/markdown` + `application/zip` + `application/octet-stream`），与 `openapi.yaml` 的 `RunInputView.mediaType` 枚举及 API-56 响应内容类型一致。
- `API-47` 的 `visit`、`attempt` 为可选查询参数，缺省分别取该节点最大 `visit` 与该行最大 `attempt`；响应头带 `Content-Length` 与 `X-Checksum-Sha256`。
- `API-62` 只读、不进 5 秒轮询；run 不存在或 `nodeId` 不在图快照返回 `404`，`nodeId` 形状非法返回 `400`，非 GET 走 `404`；节点存在但从未派发返回 `200` 空 `items`。
- `API-88`/`API-89` 是节点子代理观测代理：消费 `subagent-observability-v1` 的 `O-13`/`O-14`。`visit` 缺省取该节点最大轮次（正整数），`limit` 1..200（缺省 100），`cursor` 在 `API-88` 为非空且 ≤128 字符的不透明字符串、在 `API-89` 为非负整数字符串，`subagentRef` 匹配 `^sa_[A-Za-z0-9_-]{22}$`；非法一律 400 `validation_error`（`details.field` 指明字段），非 GET 走 404 `not_found`。run 不存在 404 `run_not_found`；节点不在图快照或显式 visit 无行 404 `not_found`；节点在图但未派发/未关联 session 时 `API-88` 返回 200 空态（`visit:null` 或行轮次、`sessionLinked:false`、`items:[]`、`truncated:false`、无 `nextCursor`），`API-89` 返回 404 `session_not_linked`；图外节点 404 `not_found`。有根 session 时先能力门禁 `subagent-observability`：未 poll → 409 `client_unsupported`（`reason=client_not_seen`），未声明 → `capability_missing`；无 session 空态不门禁、不调用 client 新端点。`visit` 窗口由 `run_node.created_at`（缺值回退 `dispatched_at`）/`finished_at`/下一 visit `created_at` 计算为 client `createdAfter`/`createdBefore`，同 visit 多次 attempt/确认续跑沿用同一行创建时间、新 visit 隔离复用根 session 的前序子代理。产品 DTO 显式白名单映射并递归剥离内部标识键（不含 `sessionId`/`attemptId`/`childId`/路径）；client 4xx 透传（`subagent_not_found`/`observation_gone`/`subagent_gone`/`subagent_unreadable`，`details` 只保留 `reason`/`scope`/`field`），401→502 `client_observability_unauthorized`，5xx/超时→504 `client_observability_unavailable`，非法响应→502 `client_observability_invalid`。`API-50`–`API-53` 路径/参数/DTO/错误/行为保持不变。
- `API-48`–`API-53` 是 client 观测面的产品代理：消费 `client-observability-v1` 的 `O-06`–`O-11`，内部用 `O-02` 按 taskId 反查运行中 sessionId（不代理 attempt）；session/事件/SSE 响应不包含 client `sessionId`/`attemptId`。文件沿用 client 2000 条 / 1 MiB 截断并以 `truncated` 表达。
- `API-69` / `API-70` 是图片原始字节读取：单张上限 8 MiB；MIME 白名单为 PNG/JPEG/GIF/WebP/BMP/AVIF，不含 SVG；类型由 client 按实际字节魔数校验，编排侧校验响应头白名单与长度。成功响应为原始字节，带 `Content-Type`、`Content-Length`、`Content-Disposition: inline; filename*=UTF-8''<安全编码文件名>`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`；不返回 JSON、`Range`、`ETag` 或 `X-Checksum-Sha256`。为了让 Bun 对较大图片响应保留 `Content-Length`（流式 body 会被改为 chunked），网关在写出前把上游图片流读成有界字节（≤8 MiB）；端口与适配器仍以流传递，UI BFF 可继续流式转发。调用 client 前要求 `file-preview-images` 能力：未 poll → `409 client_unsupported`（`reason=client_not_seen`），未声明 → `capability_missing`；`W-04` 关闭时由 client 返回 `403 workspace_files_disabled`。超限为 `413 payload_too_large`（`details.limit=preview_image_bytes`、`maxBytes=8388608`）；类型不符为 `415 unsupported_file`（`details.reason=unsupported_image_format`）。

### 4.1.2 客户端工作区端点

> 新增于 2026-12-19；领域契约见 [`CMP-client-workspace`](../client-workspace/spec.md)。资源以 client 为父级；client 身份来自 Harness 的 `clientId` 绑定，未绑定返回 404。

| ID | 方法 | 路径 | 用途 | 成功 |
|---|---|---|---|---|
| `API-63` | GET | `/clients/{clientId}/workspaces` | 列出该 client 的已登记工作区 | 200 `{items: Workspace[]}` |
| `API-64` | POST | `/clients/{clientId}/workspaces` | 登记工作区（名称 + 绝对路径）；只校验形状与唯一性，不调用 client | 201 `Workspace` |
| `API-65` | DELETE | `/clients/{clientId}/workspaces/{workspaceId}` | 解除工作区登记；不删除目录 | 204 |
| `API-66` | GET | `/clients/{clientId}/files` | 浏览 client 目录；`path` 可省，省略时从 home 起 | 200 `WorkspaceDirectoryListing` |
| `API-67` | GET | `/clients/{clientId}/files/content` | 读取 client 文本文件；二进制只返回元数据 | 200 `WorkspaceFileContent` |
| `API-68` | POST | `/clients/{clientId}/directories` | 在 client 上创建一级空目录 | 201 `{path}` |
| `API-70` | GET | `/clients/{clientId}/files/raw` | 读取 client 工作区图片原始字节（绝对 `path`） | 200 图片二进制 |

- `API-63`–`API-65` 只读写 `workspace` 元数据；`API-64` 不触发 client 调用，client 离线也可登记；`API-65` 不删除 client 目录。
- `API-66`–`API-68` 先校验 client 已绑定 Harness，再要求 client 已 poll 并声明 `workspace-files` 能力；未 poll → `409 client_unsupported`（`reason=client_not_seen`），未声明 → `capability_missing`。`API-70` 读取图片原始字节时按 `file-preview-images` 检查（见 §4.1.1 的图片端点说明）；`W-04` 所在工作区文件面关闭时由 client 返回 `403 workspace_files_disabled`。
- 路径参数 `path` 必须是绝对、规范化的 POSIX 路径；`API-66` 省略 `path` 时由 client 返回 home，`API-67` 必填；`API-68` 不递归、不覆盖，父目录必须存在。
- 目录列表最多 2000 条、文本最多 1 MiB，超出由 client 以 `truncated` 表达；文件内容不落盘、不缓存。
- client HTTP 4xx 保留原状态与 `error.code`（`file_not_found`/`file_permission_denied`/`path_exists`/`unsupported_file`/`413 payload_too_large`/`403 workspace_files_disabled`/`405 method_not_allowed` 等）；client 不可达/超时 → 504，client 鉴权/非法响应/其它 4xx → 502，client 未声明能力 → 409；未知 client 或工作区 → 404 `not_found`。目录/文本/建目录的语义（home 起点、路径回显、符号链接、1 MiB 窗口等）以 client 最终契约 [`client-workspace-files-v1`](../../../../../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md) 为准；适配器 JSON 响应上限为 8 MiB。
- 工作区名称/路径重复 → 409 `workspace_conflict`（`details.field`）；`API-63`–`API-65` 不要求 client 具有 `workspace-files` 能力。

### 4.1.3 预定义任务与触发器任务绑定端点

> 2026-12-26 模型修订（`REQ-0013`）：原“计划任务”改名“预定义任务”，本身不再带 `triggerId`/`enabled`；触发器内新增任务绑定，只保存引用与启停。领域契约见 [`CMP-trigger`](../trigger/spec.md) 与 [`CMP-predefined-task`](../predefined-task/spec.md)。

| ID | 方法 | 路径 | 用途 | 成功 |
|---|---|---|---|---|
| `API-71` | POST | `/triggers` | 创建定时触发器；周期按触发时区计算 | 201 `{id,revision}` + Location |
| `API-72` | GET | `/triggers` | 触发器列表；可按启停过滤，分页 | 200 `Page<Trigger>` |
| `API-73` | GET | `/triggers/{id}` | 触发器详情 | 200 `Trigger` |
| `API-74` | PATCH | `/triggers/{id}` | 更新名称或周期配置 | 200 `{id,revision}` |
| `API-75` | PATCH | `/triggers/{id}/enabled` | 启用/停用触发器 | 200 `{id,revision}` |
| `API-76` | DELETE | `/triggers/{id}` | 删除触发器；仍有任务绑定时 409 | 204 |
| `API-77` | POST | `/predefined-tasks` | 创建可复用预定义任务 | 201 `{id,revision}` + Location |
| `API-78` | GET | `/predefined-tasks` | 预定义任务列表；可按工作流、Harness 过滤，分页 | 200 `Page<PredefinedTaskSummary>` |
| `API-79` | GET | `/predefined-tasks/{id}` | 预定义任务详情（含 intent 模板） | 200 `PredefinedTask` |
| `API-80` | PATCH | `/predefined-tasks/{id}` | 更新预定义任务定义 | 200 `{id,revision}` |
| `API-81` | DELETE | `/predefined-tasks/{id}` | 删除预定义任务；仍被绑定时 409 | 204 |
| `API-82` | GET | `/triggers/{id}/tasks` | 触发器任务绑定列表；含停用绑定，分页 | 200 `Page<TriggerTask>` |
| `API-83` | POST | `/triggers/{id}/tasks` | 把预定义任务绑定到触发器；不含字段覆盖 | 201 `{id,revision}` + Location |
| `API-84` | PATCH | `/trigger-tasks/{id}/enabled` | 启用/停用触发器任务绑定 | 200 `{id,revision}` |
| `API-85` | DELETE | `/trigger-tasks/{id}` | 解绑触发器任务；级联删该绑定的执行记录 | 204 |
| `API-86` | POST | `/trigger-tasks/{id}/execute` | 手动立即执行该绑定；可选宏时间 | 201 `{runId}` + Location |
| `API-87` | GET | `/trigger-tasks/{id}/executions` | 该绑定的自动触发执行记录；分页 | 200 `Page<TriggerExecution>` |

- 触发器、预定义任务、触发器任务绑定的更新/启停/删除必须带 `If-Match`；缺失 428，格式非法 400，旧版本 409 `revision_conflict`。创建不需要 `If-Match`；`API-86` 手动执行不需要 `If-Match`。写结果只返回 `{id,revision}`，详情和列表由 GET 读取。
- 触发器只接受 `type=timer`；周期为一次性、每天、每周、每两周或每月。`type` + `config` 是后续多类型触发器的扩展点；绑定与预定义任务不含 timer 专用字段。触发器列表不返回触发事实历史。
- 预定义任务只保存工作流、Harness、绝对工作区路径与 intent 模板，不保存 `triggerId` 或 `enabled`。名称大小写不敏感唯一；创建/更新请求不接受 `enabled`。未知工作流/Harness 为 404 `not_found`；列表不返回模板，详情返回。一个任务可被多个触发器复用。
- 触发器任务绑定（`API-82`–`API-85`）只引用一个已存在预定义任务并保存启停/修订/审计；一个触发器可有多个绑定。同一触发器内同一任务重复绑定返回 400 `validation_error`（`details.field=predefinedTaskId`）；请求不允许字段覆盖（传 intent 等未知字段 400）。绑定停用不解除引用、不取消运行；解绑级联删除该绑定的执行记录，不删除预定义任务或已启动运行。
- `API-86` 使用绑定的触发器当前时区渲染日期宏；`macroTime` 只用于日期时间宏、不延迟执行；不写 `trigger_execution`；绑定或触发器停用也可执行；成功 `Location` 指向 `/api/v1/runs/{runId}`，失败沿用 `run.start` 错误。
- `API-87` 只返回该绑定的自动触发记录，按预定触发时间倒序；记录含 `runId`、启动状态、尝试次数与错误，不复制运行状态或结果；最终结果通过 `API-43` 读取。手动执行不产生记录。
- 工作流与 Harness 的删除保护看预定义任务引用（`type=predefined_task`，含未绑定与已绑定的任务）；触发器删除看该触发器内的任务绑定（引用项为 `type=predefined_task`）；预定义任务删除看绑定它的触发器（引用项为 `type=trigger`）；停用绑定仍算引用。删除仍被引用的任何来源返回 409 `referenced`，`details.references` 含这些引用项。
- 周期、时区、每两周锚点、每月缺日与宏语义以两个组件规格为准；`API-87` 的正式 schema 见 §5.11。

### 4.1.4 Dashboard 统计端点

> 新增于 2026-12-29（`REQ-0104` / [`dashboard-stats-v1`](../../../../../docs/design/contracts/dashboard-stats-v1.md)）；领域口径与只读查询见 [`CMP-run-orchestrator`](../run-orchestrator/spec.md) §4.14。

| ID | 方法 | 路径 | 用途 | 成功 |
|---|---|---|---|---|
| `API-90` | GET | `/stats/dashboard` | 只读 Dashboard 统计聚合：运行窗口内执行情况、四类运行耗时与节点/任务耗时、token 用量与覆盖率、全库当前资产与调度快照 | 200 `DashboardStats` |

- `API-90` 只接受 GET；非 GET 按网关既有约定返回 `404 not_found`。无鉴权，BFF 透明转发，响应 `application/json; charset=utf-8`。
- 查询参数：`range` 缺省 `7d`，只允许 `24h`/`7d`/`30d`/`all`，重复传取最后值，非法或空串 → `400 validation_error`（`details.field="range"`）；`workflowId`/`harnessId` 缺省或空串表示不筛选，重复传取最后值，非空必须合法 UUID，非法 → `400 validation_error`（`details.field` 指向字段）。未知查询参数忽略。
- 窗口为闭区间 `created_at >= from AND created_at <= to`（`to` 为服务端统一 `now`；`all` 仅上界且 `from` 为选中运行最早 `created_at`，无运行为 `null`）；运行集合包含 `hidden=true` 与已归档运行，分组使用冻结 `workflow_ref_id`/`workflow_name`、`harness_ref_id`/`harness_name` 与 `run_node.expert_name`/`expert_id`。`assets`/`schedule` 为全库当前快照，不受窗口与筛选影响。合法 UUID 无匹配数据返回 `200` 空聚合（固定枚举数组/`by*` 空数组/`null` 语义完整）。
- 趋势按所属运行 `created_at` 归属：`24h` 用 UTC 小时桶，其余用 UTC 自然日桶；非 `all` 窗口即使无数据也零值补全覆盖窗口（桶起点从 `floor(from)` 到 `floor(to)`，含边界半桶），`all` 窗口无运行时趋势为空数组；有数据桶必须齐全。`byWorkflow`/`byHarness`/`byExpert` 最多 10 项，按主计数（`runs`/`nodeExecutions`）降序、名称升序、ID 升序稳定排序，同一分组在 `execution`/`timing`/`tokens` 各区块顺序一致。
- 数据库/服务异常沿用既有 `500 internal` / `503 service_unavailable`；不新增错误码。只读、不写任何业务表；只读与查询次数约束见 [`CMP-run-orchestrator`](../run-orchestrator/spec.md) §4.14。

### 4.2 健康检查

| ID | 方法 | 路径 | 用途 | 成功 | 失败 |
|---|---|---|---|---|---|
| `API-H` | GET | `/healthz` | 进程与数据库健康 | 200 `{status:"ok",database:"up"}` | 503 `{status:"degraded",database:"down"}` |

### 4.3 执行面端点

执行面是第 4 类 API 面：给智能体 client 用，不属于 `/api/v1` 产品资源，但同样挂在 `/api/v1` 下、单独一套约定。语义权威是 [`design/contracts/executor-http-v3.md`](../../contracts/executor-http-v3.md)；本节只定义传输落点、错误映射与 `P-03` 的头部。

| ID | 方法 | 路径 | 用途 | 成功 |
|---|---|---|---|---|
| `EXE-01` | POST | `/api/v1/executor/poll` | 取任务 + 上报在跑状态 + 收停止/取消/归档指令 | 200 `PollResponse` |
| `EXE-02` | POST | `/api/v1/executor/tasks/{taskId}/result` | 交结果（前置：会话日志已上传） | 200 `ResultAck` |
| `EXE-03` | GET | `/api/v1/executor/skill-packages/{packageId}` | 取技能包 | 200 zip / 304 |
| `EXE-04` | POST | `/api/v1/executor/tasks/{taskId}/session-log?attempt=n` | 上传会话日志（gzip JSONL） | 200 `{taskId,attempt,bytes,sha256}` |
| `EXE-05` | POST | `/api/v1/executor/runs/{runId}/archive` | 上传运行归档（tar.gz） | 200 `{runId,bytes,sha256}` |
| `EXE-06` | GET | `/api/v1/executor/runs/{runId}/inputs` | 列出 run 已绑定初始资料 | 200 `{items}` |
| `EXE-07` | GET | `/api/v1/executor/runs/{runId}/inputs/{inputId}` | 下载单张初始资料 | 200 二进制 |

- `EXE-01`–`EXE-07` 均已实现，按 [`executor-http-v3`](../../contracts/executor-http-v3.md) 运行；client 侧 v3 实现与联调见 client 仓库。
- 七个端点都不计入产品业务端点计数，也不写入 `openapi.yaml` 的产品 `paths`；它们由 `CMP-http-gateway` 的 `executor` 路由实现：`poll` 调 `CMP-scheduler`，`result` 先经 `CMP-run-orchestrator`（有 run 归属时）再调调度器，`skill-packages` 调 `SkillPackageSource`，`session-log`/`archive`/`inputs` 调 `CMP-run-orchestrator`。
- 鉴权：`Authorization: Bearer <token>`，token → `clientId` 由 `CMP-harness` 的 `ExecutorAuthenticator` 在 `harness.client_token` 上解析；**产品端点不受影响**，仍无鉴权。
- poll 可选头 `X-Executor-Capabilities: <逗号分隔 token>`；当前 token 为 `run-inputs`、`run-input-attachments`、`workspace-files` 与 `file-preview-images`。`run-input-attachments` 表示 client 可接收非图片初始资料（新 client 固定与 `run-inputs` 一起声明，顺序 `run-inputs,run-input-attachments[,extra...]`），仅用于 `API-42` 含非图片附件时的能力门禁，纯图片启动不要求；`run-inputs` 表示可接收带初始资料的 run。`workspace-files` 用于 `API-66`–`API-68` 的能力门禁，仅在 client 观测 HTTP 启动成功且 `[observability.http].workspace_files_enabled=true` 时声明；`file-preview-images` 表示 client 已实现 `O-12`/`W-04`，在观测 HTTP 启动成功时声明，`W-04` 仍受工作区开关约束并返回 `403`；它用于 `API-69`/`API-70` 的能力门禁（`API-70` 不额外要求 `workspace-files`，由 client 的 `W-04` 开关返回 403）。旧 client 不发、旧服务端忽略。
- **开发期身份旁路**（`EXECUTOR_AUTH=off`，2026-11-12）：允许 `X-Client-Id: <1–64 个非空白字符>` 直接声明 `clientId`，可选 `X-Client-Address: <1–200 字符>`。解析顺序：能命中的 Bearer 优先，其次身份头，都没有 → `401 unauthorized`。身份来自头且节点不存在时调 `CMP-harness.ensureNode` 自动登记（详见 [`harness/spec.md`](../harness/spec.md) §3.4）；自动登记失败按 §3.3 映射（形状非法 `400`，库不可用 `503`）。`EXECUTOR_AUTH=on` 时身份头被忽略，行为与本节原语义一致。
- 版本闸门：契约现行版本为 `3`，`X-Executor-Protocol` 必须精确等于 `3`；缺失或不等 → `400 unsupported_protocol`，不进入调度；不保留 v2 兼容窗口。
- 常量（代码常量，不通过配置协商）：`maxResultBytes=262144`、`maxPromptBytes=1048576`、`maxSkillPackageBytes=67108864`、`maxTasksPerPoll=10`、`pollHoldMs=30000`、`clientPollTimeoutMs=40000`、`clientSilentMs=120000`、`resultGraceMs=60000`；v3 新增 `maxSessionLogBytes=67108864`、`maxArchiveBytes=536870912`、`maxArchiveEntries=100000`、`maxArchiveUncompressedBytes=2147483648`（`API-42` 的 intent 上限仍是产品面 256 KiB，不是执行面常量）。
- `P-01` 长轮询：网关按 `pollHoldMs` 调 `SchedulerService.poll`，返回后合并 `CMP-run-orchestrator.archiveRequestsFor(clientId)`；**不因归档指令缩短挂起**（首次下发的同一跳由编排侧唤醒一次）。请求体透传 `capacity`/`running`/`finished`/`archivedRuns`，响应透传 `tasks`/`stop`/`cancelInstances`/`nextPollAfterMs` + `archiveRequests`。
- `P-02`：网关先调 `CMP-run-orchestrator.handleTaskResult(clientId, result)`；有 run 归属时由编排校验日志并结算，无归属时委托调度器。缺日志 → `409 session_log_missing`，任务不结算。结果体可带 `signals`（只在 `succeeded`），网关校验形状/条数/字节后透传。
- `P-03` 头部：`Content-Length`、`ETag`（来自 `SkillPackageRef.etag`）、`X-Checksum-Sha256`、`Cache-Control: private, max-age=3600`；`If-None-Match` 与 ETag 相等 → `304`，无响应体。`304` 只在客户端本地已有副本时有意义（`VR-01`，client 侧修复）。
- `P-03` 的 `packageId` 与内容一一对应：Skill 保存新版本后旧 `packageId` 返回 `404`；包缺失/损坏返回 `500 package_unavailable`，不返回部分字节。
- `EXE-04`：`Content-Type: application/x-ndjson` + `Content-Encoding: gzip`；按 `taskId+attempt` 后到覆盖，响应 `stored`（`created`/`replaced`/`unchanged`）；允许 0 行；超限 `413`（`details.limit=session_log_bytes`）；先写临时键再原子改名。
- `EXE-05`：`Content-Type: application/gzip`；run 未终态 `409 invalid_state`；解包路径/条目/总量校验失败 `400 invalid_archive`；超限 `413`（`details.limit=archive_bytes`）；落盘 `history/<instanceId>/<runId>/`，路径全部由服务端拼接。
- 经 BFF/反向代理转发时：请求头白名单必须放行 `authorization`、`x-executor-protocol`、`x-request-id`、`if-none-match`、`content-encoding`；代理超时必须大于 `pollHoldMs`（30s），否则长轮询会被代理提前切断。

执行面错误映射（沿用 §3.3 信封，`code` 为稳定英文）：

| HTTP | `code` | 触发 |
|---:|---|---|
| 400 | `unsupported_protocol` | `X-Executor-Protocol` 缺失或不等于 `3` |
| 400 | `validation_error` | 请求体未知字段、字段类型/范围非法、`status`/`error.class` 不在闭集 |
| 404 | `input_not_found` | `EXE-07` 的 inputId 不存在/不属于该 run/未绑定 |
| 400 | `invalid_archive` | `P-05` 的 gzip/tar 损坏、含绝对路径/`..`/越界链接 |
| 401 | `unauthorized` | Bearer 缺失或 token 未映射到 `clientId`，且（`EXECUTOR_AUTH=off` 时）没有可用的 `X-Client-Id` |
| 404 | `task_not_found` | `P-02`/`P-04` 的 `taskId` 不存在或不属于该 client 的实例 |
| 404 | `run_not_found` | `P-05` 的 `runId` 不存在或不属于该 `clientId` |
| 404 | `package_not_found` | `P-03` 的 `packageId` 不存在或已下架 |
| 409 | `session_log_missing` | `P-02` 到达时该 `taskId+attempt` 没有已上传的会话日志 |
| 409 | `invalid_state` | `P-05` 的 run 未终态 |
| 413 | `payload_too_large` | 结果/日志/归档超过对应上限；`details.limit` 标明对象 |
| 500 | `package_unavailable` | 包文件缺失/损坏 |
| 503 | `service_unavailable` | 数据库不可用 |

- 执行面不复用产品端点的 `X-Actor`、`If-Match`、REVISION 并发语义；并发与幂等以契约 `S-01`–`S-08` 与 `C-01`–`C-09` 为准。
- 执行面响应同样回显 `X-Request-Id`；错误信封不包含 token、路径敏感信息或堆栈。

### 4.4 开发者文档端点（非业务 API）

| 方法 | 路径 | 用途 | 成功 |
|---|---|---|---|
| GET | `/docs`、`/docs/` | Swagger UI 页面 | 200 `text/html` |
| GET | `/docs/swagger-ui.css` | Swagger UI 样式 | 200 `text/css` |
| GET | `/docs/swagger-ui-bundle.js` | Swagger UI 主包 | 200 JavaScript |
| GET | `/docs/swagger-ui-standalone-preset.js` | Swagger UI standalone preset | 200 JavaScript |
| GET | `/docs/favicon-32x32.png` | 页面图标 | 200 `image/png` |
| GET | `/openapi.yaml` | 机器可读契约 | 200 `application/yaml` |

- 这些端点不属于业务 API，不进入 `/api/v1` 版本，也不写入 `openapi.yaml` 的 `paths`。
- 无鉴权、无 CORS；与业务 API 一样只应监听本机或受控网络。
- Swagger UI 只引用本地 `/docs/*` 资源，不依赖 CDN；`Try it out` 使用当前文档所在 host/port（`servers: /`）。
- 静态资源只从固定白名单读取，未知 `/docs/*` 返回 404，不拼接用户输入到文件路径。

## 5 资源 DTO

DTO 是传输契约，不是领域方法定义；字段语义以对应组件规格的方法与领域类型为准。

### 5.1 Harness

**列表项 `HarnessListItem`**

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | UUIDv7 |
| `name` | string | 唯一 |
| `kind` | `container` / `server` / `desktop` / `laptop` | 类型 |
| `address` | string | 接入地址 |
| `accessMode` | `agent` / `ssh` / `container_registry` | 接入方式 |
| `enabled` | boolean | 启停 |
| `health` | `unknown` / `online` / `offline` / `overloaded` | 派生只读：由 `catalog` 按调度器观测派生（`harness` §3.3） |
| `lastHeartbeatAt` | string \| null | 派生只读：最近一次 poll 时间；从未 poll 为 `null` |
| `clientId` | string \| null | 绑定的执行节点；`null` = 未登记；只经 `API-41` 修改 |
| `concurrencyMax` | number | ≥1 |
| `queuePolicy` | `fifo` / `priority` | 排队策略 |
| `proxy` | `HarnessProxyView \| null` | 可选代理配置视图（`{type,host,port,username,passwordSet}`）或 `null`（直连）；始终出现，不含口令明文/掩码；只经 `POST`/`PUT` 的 `proxy` 字段修改 |
| `tags` | string[] | 能力标签，有序 |
| `toolCount` | number | 派生：引用工具数 |
| `revision` | number | 乐观锁 |
| `updatedAt` | string | ISO-8601 |

**详情 `HarnessDetail`**：列表项（含 `proxy` 摘要）+ `description`、`clientToken`、`createdAt`。

| 字段 | 类型 | 说明 |
|---|---|---|
| `clientToken` | string \| null | 该节点的 Bearer 凭据明文，供本机对接调试；列表不返回；只经 `API-41` 写入 |

**`HarnessProxyView`**（列表项与详情共用）：`{type: "socks5"|"http", host: string, port: 1..65535 整数, username: string|null, passwordSet: boolean}`；`passwordSet` 表示存储口令是否非空；响应永不返回 `password`/掩码串。

**`HarnessProxyInput`**（创建/更新请求的 `proxy` 对象）：`{type: "socks5"|"http", host: string(1–255 字符，IPv6 裸地址，不含空白/控制字符与 / \ @ ? # [ ]), port: 1..65535 整数, username?: string|null, password?: string|null}`；未知嵌套键/类型非法/`proxy` 非对象非 null 均 400 `validation_error`（`details.field` 为 `proxy`/`proxy.type`/`proxy.host`/`proxy.port`/`proxy.username`/`proxy.password`，`message="字段 <field> 不合法：<reason>"`，不回显提交凭据）。口令规则：创建时 username 非空必须有 password；编辑对象中 username 非空且省略/`null`/空字符串 password → 保留原存储口令（改 username 也沿用旧口令）；提供非空 password → 替换；username 为 `null`/`""` 且不提供 password → 清空认证；username 为空却提供 password → 400 `proxy.username`；`proxy` 省略（PUT）保留现有代理、`proxy: null` 清空全部代理列（含认证）。

**查询参数**：`q`、`kind`、`enabled`、`health`、`limit`、`offset`、`sort`（`name:asc|desc`、`updatedAt:asc|desc`，默认 `updatedAt:desc`）。

**创建/更新请求**：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `name` | string | 是 | 1–80 字，唯一 |
| `kind` | enum | 是 | 见上 |
| `address` | string | 是 | 1–200 字 |
| `accessMode` | enum | 是 | 见上 |
| `description` | string | 否 | ≤500 字 |
| `concurrencyMax` | number | 是 | ≥1 |
| `queuePolicy` | enum | 是 | 见上 |
| `tags` | string[] | 否 | 有序；空数组合法 |
| `proxy` | `HarnessProxyInput \| null` | 否 | 见上 `HarnessProxyInput`；创建省略/null=无代理、对象=启用；更新省略=保留现有配置（含口令）、null=清空代理、对象=替换并遵循口令保留/替换/清空语义 |

- `POST` 可带 `enabled`（默认 `true`）；`PUT` 不带 `enabled`，启停走 `API-05`。
- `POST` 默认 `health=unknown`、`lastHeartbeatAt=null`；两者不可写。
- `POST` / `PUT` **不接受 `clientId` / `token`**（未知字段 400）；登记与解绑只走 `API-41`；`PATCH /harnesses/{id}/client` 也不接受 `proxy`。
- `POST`/`PUT` 接受 `proxy`（见 `HarnessProxyInput`）；`proxy` 变更受既有 `If-Match`/revision 乐观锁约束（旧 revision 409 `revision_conflict`），校验失败不写库、不泄露口令；列表/详情均只返回 `HarnessProxyView`。

**节点登记请求 `HarnessClientBinding`**：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `clientId` | string \| null | 是 | 1–64 字、不含空白与控制字符；`null` 表示解绑并清空凭据 |
| `token` | string | `clientId` 非空时必填 | 1–128 字、不含空白与控制字符；`clientId` 为 `null` 时禁止携带 |

- `clientId` 与 `token` 一次写入；换绑与轮换复用同一端点。
- 成功返回 `HarnessDetail`（含 `clientId`、`clientToken` 与派生状态）。
- 凭据冲突只报 `details.field=clientToken`，`message` 与 `details` 都不回显 token 值。

### 5.2 工具

**列表项 `ToolListItem`**

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | UUIDv7 |
| `name` | string | 唯一 |
| `kind` | `mcp` / `cli` / `script` | 类型 |
| `invocation` | string | 命令模板/端点 |
| `description` | string | 描述；列表检索与导航使用，空描述返回空字符串 |
| `harnessId` | string | 所属 Harness |
| `harnessName` | string | 派生展示 |
| `timeoutMs` | number | 1000–600000 |
| `status` | `unverified` / `available` / `unavailable` | 运行时只读 |
| `lastDebugAt` | string \| null | 运行时只读 |
| `paramCount` | number | 参数数 |
| `usedByCount` | number | 派生：引用专家数 |
| `revision` | number | 乐观锁 |
| `updatedAt` | string | ISO-8601 |

**详情 `ToolDetail`**：列表项 + `params: ToolParam[]`、`createdAt`。

**`ToolParam`**：`{key: string, type: "string"|"int", description?: string}`；`description` 可省略，省略时返回空字符串；对应领域 `paramKey`，HTTP 层做字段映射。

**查询参数**：`q`、`kind`、`status`、`harnessId`、`limit`、`offset`、`sort`（`name`、`updatedAt`）。

**创建/更新请求**：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `name` | string | 是 | 1–80 字，唯一 |
| `kind` | enum | 是 | 见上 |
| `invocation` | string | 是 | 1–500 字 |
| `description` | string | 否 | ≤500 字 |
| `harnessId` | string | 是 | 必须存在 |
| `timeoutMs` | number | 是 | 1000–600000 |
| `params` | `ToolParam[]` | 否 | 有序；`key` 唯一 |

- 工具没有 `enabled`；`POST` 默认 `status=unverified`、`lastDebugAt=null`；两者不可写；B1 无调试/标记可用端点。

### 5.3 Skill

**列表项 `SkillListItem`**

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | UUIDv7 |
| `name` | string | 唯一 |
| `categoryCode` | string | 分类代码 |
| `categoryLabel` | string | 分类展示名 |
| `description` | string | 1–400 字；路由描述（适用场景、触发条件、不适用场景），列表检索使用 |
| `version` | string | `vX.Y`，服务端维护 |
| `enabled` | boolean | 启停 |
| `tags` | string[] | 标签，有序 |
| `usedByCount` | number | 派生：引用专家数 |
| `revision` | number | 乐观锁 |
| `updatedAt` | string | ISO-8601 |

**详情 `SkillDetail`**：列表项 + `body: string`、`files: SkillFile[]`、`createdAt`。

**`SkillFile`**：`{path:string, size:number, readOnly:boolean}`；`files` 含 `SKILL.md` 且首项，其余按 `path` 升序；已保存状态全部 `readOnly=true`；草稿中 `SKILL.md` 为 `true`、附件为 `false`。

- `name`、`description`、`version` 以包内 `SKILL.md` frontmatter 为准；分类、标签、启停、revision、时间取自 brief。
- `body` 是 `SKILL.md` frontmatter 结束后的剩余内容，读取时不做 trim。
- 包缺失/损坏返回 500 `package_unavailable`，不回落 brief；停用 Skill 照常可读。
- 列表不读 zip；详情只读 zip 中央目录与 `SKILL.md`，不读附件内容。

**查询参数**：`q`（匹配 `name` 或 `description`）、`category`、`enabled`、`tag`、`limit`、`offset`、`sort`（`name:asc|desc`、`updatedAt:asc|desc`、`version:asc|desc`，默认 `updatedAt:desc`）。

**草稿 DTO `SkillDraft`**

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | UUID；bearer capability，不做所有权校验 |
| `skillId` | string \| null | 新建为 null |
| `baseRevision` | number \| null | 新建为 null |
| `baseVersion` | string \| null | 新建为 null |
| `expiresAt` | string | 创建后 24 小时，不滑动 |
| `createdAt` | string | ISO-8601 |
| `files` | `SkillFile[]` | 已有 Skill 含只读 `SKILL.md`；新建为空 |

**建草稿 `POST /skill-drafts`**（`SKP-09`）

```json
{ "skillId": "0191f2f0-7a5e-7c3b-9d1a-3f2b4c5d6e7f" }
```

- `skillId` 缺省或 `null` 表示新建；已有 Skill 复制当前包。
- 已有 Skill：`files` 含只读 `SKILL.md` 与附件，`baseRevision`/`baseVersion` 取当前值。
- 新建：空目录，三个字段为 null；成功 201，`Location: /api/v1/skill-drafts/{id}`。
- `skillId` 不存在 404；包缺失/损坏 500 `package_unavailable`；允许对停用 Skill 建草稿，允许多个草稿并存。

**读草稿 `GET /skill-drafts/{id}`**（`SKP-10`）

- 返回 `SkillDraft`；不返回正文；不存在 404；过期但未清理 410 `draft_expired`；已清理 404。
- 不提供草稿列表、草稿包下载或单文件读取。

**上传/覆盖附件 `POST /skill-drafts/{id}/files`**（`SKP-11`）

- `content-type: multipart/form-data`，字段 `path`（文本）与 `file`（二进制）；一次一个文件。
- `path` 必须在 `scripts/` 或 `references/` 下，允许子目录；不接受 `SKILL.md`；同路径覆盖，不推进 revision/version。
- 0–20 MiB；附件 ≤99；含 `SKILL.md` 总量 ≤100 MiB；新建草稿预留 16 KiB 给 `SKILL.md`。
- 响应 200 `{file:SkillFile, files:SkillFile[]}`；`files` 按 `SKILL.md` 首项、其余 `path` 升序。
- 非 multipart 415 `unsupported_media_type`；字段缺失/路径非法 400；超限 413 `payload_too_large`；不改变 `expiresAt`。

**改名 `PATCH /skill-drafts/{id}/files`**（`SKP-12`）

```json
{ "path": "scripts/old.sh", "newPath": "references/new.sh" }
```

- 源必须是附件且存在；目标不能存在；`SKILL.md` 不可作为源或目标；新旧相同 400。
- 允许跨 `scripts/` 与 `references/`；路径规则同上传；成功 200 `{file,files}`。
- 目标已存在 409 `file_conflict`；源不存在 404；草稿过期 410。

**删除附件 `DELETE /skill-drafts/{id}/files?path=...`**（`SKP-13`）

- 只删附件；`SKILL.md` 400；不存在 404；成功 204；不推进 revision/version。

**取消草稿 `DELETE /skill-drafts/{id}`**（`SKP-14`）

- 删除草稿记录与目录；成功 204；不存在 404；已过期按 204 处理（能清理就清理）；不影响已保存 Skill。

**保存 `POST /skill-drafts/{id}/save`**（`SKP-15`）

```json
{
  "name": "调用链分析",
  "categoryCode": "coding",
  "description": "基于 Call Trace 定位符号引用链，圈定影响面",
  "tags": ["调用链", "Trace"],
  "body": "## 适用场景\n..."
}
```

- `name`、`categoryCode`、`description`、`body` 必填；`body` 可为空字符串；`tags` 可省略，默认 `[]`；未知字段 400。
- 不接受 `enabled`、`version`、`id`、`skillId`、`baseRevision` 或文件清单；启停另走 `SKP-07`。
- 名称冲突 409 `name_conflict`；`categoryCode` 不存在 400 `validation_error`。
- 已有草稿必须带 `If-Match: "<baseRevision>"`；缺失 428，格式非法 400，值不等于 `baseRevision` 或与当前 revision 不一致 409；新建草稿不带 `If-Match`，带了 400。
- 新建 `v1.0`、revision 1、`enabled=true`；更新 minor+1，`v1.9` → `v2.0`。
- 服务端生成 `SKILL.md`（frontmatter 三键 + `body`，换行统一、末尾一个换行）；最终 ≤16384 UTF-8 字节，超出 422 `skill_md_too_large`。
- 成功：写新包 → fsync → 单事务更新 brief/`package_key`/revision/version/时间并删草稿记录 → 提交 → 删草稿目录；新建 201，更新 200；体为 `{id,revision,version,updatedAt}`，新建带 `Location: /api/v1/skills/{id}`。
- 失败：草稿保留，旧包与旧 brief 不变；数据库失败 503；包/`SKILL.md` 缺失或损坏 500 `package_unavailable`。
- 保存成功即消费草稿；之后 `GET` 该草稿 404；不要盲目重试同一草稿。

**启停与删除**

- `PATCH /skills/{id}/enabled`（`SKP-07`）：`{enabled:boolean}`，必须 `If-Match`；只改 brief，不重建包；成功 200 `SkillDetail`。
- `DELETE /skills/{id}`（`SKP-08`）：必须 `If-Match`；有专家引用 409 `referenced`；成功 204；不保留版本历史、不可恢复。

**编排文档 `GET /skills/{id}/document`**（`SKP-03`）

- 响应包内 `SKILL.md` 原始字节，`text/markdown; charset=utf-8`；`ETag` 与 `If-Match` 同格式（`"<revision>"`）；`If-None-Match` 命中返回 304；`Cache-Control: no-cache`。
- 不重新合成、不追加五章/踩坑/引用；停用 Skill 同样可读；缺失资源 404；包缺失/损坏 500 `package_unavailable`。
- 条件请求在 Skill 与包存在性校验之后评估；包缺失不返回 304。

**整包下载 `GET /skills/{id}/download`**（`SKP-04`）

- 返回当前 zip，`application/zip`；`Content-Length` 为包文件大小；`ETag`、`Cache-Control: no-cache`、`X-Content-Type-Options: nosniff`。
- `Content-Disposition: attachment`；文件名 `<name>-<version>.zip`，同时给 ASCII 回退与 `filename*=UTF-8''...`；清洗引号、CRLF、路径分隔符。
- 缺失 Skill 404；包缺失/损坏 500 `package_unavailable`；停用可下载；不提供单文件下载、Range、内联预览。
- 条件请求在 Skill 与包存在性校验之后评估；包缺失不返回 304。

**导入单个 `SKILL.md` `POST /skills/import`**（`SKP-16`）

- `content-type: multipart/form-data`；字段 `file`（必填，单个 `File`，原始字节；服务端不校验文件名/扩展名）、`categoryCode`（必填字符串，分类代码，必须存在于 `skill_category`）、`tags`（可选，可重复字段，每个一个标签，按序 trim 去重）、`name`/`slug`/`description`（可选字符串覆盖，缺省或空白回落 frontmatter；`slug` 必须 kebab-case 1–64、`name` 1–80、`description` 1–400）。未列出的 multipart 字段忽略（`enabled` 不暴露，恒启用）；同名字段取首个值（`file` 多于一个报 400）；`categoryCode`/覆盖字段若为非字符串 400 `details.field=<字段>` `reason=必须是字符串`。
- 文件上限与解析：原始字节与生成的 `SKILL.md` 均须 UTF-8 且 ≤16384 字节；frontmatter 只允许 `name`/`description`/`version` 三键，接受 BOM/CRLF、双引号或未加引号单行标量、`version` 缺省 `v1.0`，未知键/重复键/单引号/未闭合/非法 slug/version/描述空或超长/空文件均拒绝；正文允许为空。仅新建：不覆盖已有 Skill、不自动加后缀；成功 `201`、`Location: /api/v1/skills/{id}`，响应体仅 `{id,revision,name,slug,version,updatedAt}`（`revision=1`、`enabled=true`、生成仅含 `SKILL.md` 的包）；需要详情再 `GET /skills/{id}`。解析规则与领域不变量见 [`../skill/spec.md`](../skill/spec.md) §3.5。
- 错误：请求体非 multipart 415 `unsupported_media_type`；multipart 不合法 400 `validation_error` field `body`；缺/多 `file` 400 field `file`；空文件 400 field `file`；原始或生成 `SKILL.md` >16384 返回 422 `skill_md_too_large`（`details={limitBytes:16384,actualBytes}`）；非 UTF-8、frontmatter/字段非法 400 `validation_error`（`details={field,reason}`，`message="字段 <field> 不合法：<reason>"`）；分类缺失/空白/不存在 400 field `categoryCode`；空白标签 400 field `tags`；名称/系统标识冲突 409 `name_conflict`（`details={field:"name"|"slug",value}`，不覆盖已有 Skill）；数据库不可用 503 `service_unavailable`，内部错误 500 `internal`；失败清理新包与数据库记录，不留孤儿。非 POST `/skills/import` 返回 404 `not_found`；不要求 `If-Match`。
- 请求示例：
  ```bash
  curl -X POST http://127.0.0.1:3101/api/v1/skills/import \
    -F 'file=@SKILL.md;type=text/markdown' \
    -F categoryCode=coding \
    -F tags=规范 -F tags=导入 \
    -F name='导入技能' \
    -F slug=imported-skill
  ```
- OpenAPI 契约以 `src/components/http-gateway/openapi.yaml` 的 `/api/v1/skills/import`（`operationId: importSkillMarkdown`、`x-api-id: SKP-16`、`x-component-method: skill.importMarkdown`、`SkillImportResult`）为准，本文与 OpenAPI 的计数/版本/字段描述保持同步。

**分类**：`GET /skill-categories` 返回 `{items:[{code,label,position}]}`，无分页。

`GET /skills` 的 `category` 是查询参数名；保存请求的字段名是 `categoryCode`，两者不要混用。`sort` 的传输值用 `name:asc` 这类冒号形式，领域查询再转换。

> 对齐说明：契约 §6.1 用领域名 `categoryCode` 和 `name`/`-name` 描述查询；HTTP 传输沿用现有网关的 `category` 与 `name:asc|desc`，并保留已有的 `version` 排序。映射在 `http-gateway` 完成，不把 `categoryCode` 直接当查询参数名。

### 5.4 专家

**列表项 `ExpertListItem`**

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | UUIDv7 |
| `name` | string | 唯一 |
| `color` | string | `#RRGGBB` |
| `role` | string | 角色定位 |
| `enabled` | boolean | 启停 |
| `persona` | string[] | 性格/视角标签，有序 |
| `skillCount` | number | 装配 Skill 数 |
| `refCount` | number | 引用该专家的去重工作流数；B3 起由 `workflow_expert_ref` 计算 |
| `skills` | `ExpertSkillPreview[]` | 前 3 个装配 Skill 预览，按装配顺序；无装配为空数组 |
| `revision` | number | 乐观锁 |
| `updatedAt` | string | ISO-8601 |

**详情 `ExpertDetail`**：共享字段 + `duty`（Markdown 职责范围）、`skills: ExpertSkillSummary[]`、`createdAt`。

**`ExpertSkillPreview`**：`{id,name}`，仅用于列表选择/导航。
**`ExpertSkillSummary`**：`{id,name,categoryCode,categoryLabel,description}`。

**查询参数**：`q`、`enabled`、`workflowId`、`limit`、`offset`、`sort`（`name`、`updatedAt`）。

**创建/更新请求**：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `name` | string | 是 | 1–80 字，唯一 |
| `color` | string | 是 | `#RRGGBB` |
| `role` | string | 是 | 1–200 字 |
| `enabled` | boolean | 否 | POST 默认 true；PUT 不使用 |
| `persona` | string[] | 否 | 有序 |
| `duty` | string | 否 | 职责范围，Markdown |
| `skillIds` | string[] | 否 | 创建时可选的有序 Skill ID；同事务写入；同一专家内 Skill 的 `slug` 必须唯一 |

- `POST` 可带初始有序 Skill 装配；`PUT` 只更新职责范围/人设/角色定位，不接收 `skills`/`skillIds`。
- `PATCH /experts/{id}` 是聚合部分更新：省略字段不变，数组字段传入即整体替换，空数组清空；一次事务、一次递增 `revision`。独立装配端点 `API-28` 保留。
- `API-24` / `API-28` / `API-30` 的 Skill 装配带有入口断言：同一专家内 Skill 的系统标识（`slug`，客户端据此建技能目录）重复时返回 `400 validation_error`，`details.field` 分别为 `skillIds` / `items` / `skillIds`，整批不写、`revision` 不变。
- `GET /experts` 的 `skills` 只返回前 3 个 `{id,name}`，避免把详情摘要塞进列表；`GET /experts/{id}` 返回完整装配摘要。
- `GET /experts` 的 `workflowId` 可重复传，多个工作流取并集；只返回这些工作流节点绑定过的专家，同一专家只出现一次。未绑定任何流程的专家只在未传 `workflowId` 时出现；格式合法但不存在的 `workflowId` 返回空列表，不返回 404。
- `workflowId` 必须是 UUID；非法值返回 `400 validation_error`，`details.field="workflowId"`；重复的同一 ID 去重后按一次处理。`refCount` 仍按全部工作流计数，不随筛选收窄。
- `skillCount` 由 Skill 装配派生。

**装配请求/响应**：

```json
// PUT /experts/{id}/skills
{ "items": [ { "skillId": "..." }, { "skillId": "..." } ] }
```

- `items` 内 Skill 的系统标识（`slug`）必须唯一；重复返回 400，不写装配。

- 成功 200，返回更新后的 `ExpertDetail`（同 `API-23`）；调用方可直接刷新详情，不需要额外的装配摘要 DTO。
- HTTP 层在领域服务写入成功后调用 `catalog` 组合详情；不在路由层拼 Skill/工具名称。

### 5.5 引用页

`GET /harnesses/{id}/references`、`/tools/{id}/references`、`/skills/{id}/references` 返回：

```json
{
  "asset": { "type": "skill", "id": "...", "name": "CRES 技能" },
  "total": 1,
  "items": [
    { "type": "expert", "id": "...", "name": "开发实现专家" }
  ]
}
```

- Harness 引用项 `type="tool"`；工具/Skill 引用项 `type="expert"`。
- 删除 409 的 `details` 使用 `asset` + `references` 结构，与 §3.3 示例一致。
- B3 起专家被工作流节点引用时，专家删除 409 的 `references` 返回 `type="workflow"` 的 `{id,name}`；工作流目前没有 `references` 端点，B4 实例引用后另加。

### 5.6 工作流

**列表项 `WorkflowSummary`**

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | UUIDv7 |
| `name` | string | 1–80 字，大小写不敏感唯一 |
| `type` | string | 1–40 字，自由标签 |
| `description` | string | 0–500 字 |
| `nodeCount` | number | 当前图节点数 |
| `stageCount` | number | 当前图阶段数 |
| `revision` | number | 乐观锁，从 1 开始 |
| `createdAt` | string | ISO-8601 |
| `updatedAt` | string | ISO-8601 |
| `updatedBy` | string \| null | 最后更新操作者；展示/审计，不参与授权 |

**详情 `WorkflowDetail`**：共享字段 + `graph`。

**`WorkflowGraph`**：`{stages: Stage[], nodes: WorkflowNode[], edges: WorkflowEdge[], viewport?: object}`；节点/阶段/边 ID 是工作流内稳定字符串，不是 UUID。`viewport` / `layout` 是前端画布对象，后端只要求 JSON 对象并原样存取，不解释 `x/y/width/height/zoom`；详细结构由 `dsl.schema.json` 定义。

- `Stage`：`{id,name,description?,layout?:object}`。
- `WorkflowNode`：`{id,type,name,stageId:string|null,expertId:string|null,resetContextOnReentry?:boolean,layout?:object}`；`type` 为 `start|end|agent|review|confirm|fanout|fanin`。`resetContextOnReentry` 缺省 `false`（回退重入时继续上一轮 session，不重置）；`true` 表示回退重入时以新 session 重新开始；`confirm` 节点不得为 `true`（`reset_context_not_applicable`），非布尔值按 `graph_shape` 拒绝。
- `WorkflowEdge`：`{id,from,to,kind}`；`kind` 为 `seq|rollback`。
- DSL 顶层 `layout.viewport` 与 `WorkflowGraph.viewport` 双向映射；只用于展示，不参与执行语义。

**查询参数**：`q`、`type`、`limit`、`offset`、`sort`（`name:asc|desc`、`updatedAt:asc|desc`，默认 `updatedAt:desc`）。

**创建/更新请求**：`POST` 为 `{name,type,description?,graph}`，`graph` 必填且必须通过结构/拓扑/绑定校验；`PUT` 为 `{name,type,description}`，`description` 必填（可为空串）。

**创建/复制响应**：`{id,revision,warnings}`；详情需再 `GET`。

**`CopyWorkflow`**：`{name?: string}`；省略时默认 `"{源名称} 副本"`，冲突自动追加 ` (2)`…` (99)`；节点/阶段/边 ID 原样保留。

**`SaveDefinitionInput`**：`{graph: WorkflowGraph}`；整图替换，`graph.viewport` 随图保存或清空；结构/拓扑/专家绑定错误 400 且不保存，停用专家 200 + `warnings`，专家不存在 400 并回滚。

**`ValidationReport`**：`{errors:[{code,path,message}],warnings:[{code,path,message}]}`；`validate` 只读专家状态，不写库。拓扑、缺失/未绑定/禁止绑定专家进 `errors`，停用专家进 `warnings`。

**`WorkflowDsl`**：`{dslVersion:1,metadata:{name,type,description},stages,nodes,edges,layout?}`；导入只接受 JSON，导出支持 `?format=json|yaml`。导入允许空专家绑定，缺失专家清空并 warning；导出允许空绑定，拒绝缺失/禁止绑定。

**整体包 `WorkflowBundleImportResult`**：`{workflow,created:{skills:[{key,id,name,slug}],experts:[{key,id,name}]},warnings}`；名称或 Skill `slug` 冲突时自动加后缀，`warnings` 以 `code=renamed` 报告最终名称。导入失败不回滚，已创建资产保留。

**整体包 manifest**：`{bundleVersion:1,exportedAt,workflow:{name,type,description,graph},experts[],skills[]}`；图节点用 `expertKey`，Skill 用 `package:"skills/<key>.zip"`；不写 `expertId`、digest 或 Skill 版本/描述（以包内 `SKILL.md` 为准）。

多字段图校验 400 使用 `error.details.issues:[{code,path,message}]`，并保留 `error.details.fieldErrors:[{field,reason}]` 兼容；路径统一数组下标。

### 5.7 端点 → 组件方法

本文只定义 HTTP 传输契约；领域方法、领域输入/输出类型与不变量定义在各组件规格中。DTO 是传输形状，不是方法定义来源。

- Harness：[`../harness/spec.md`](../harness/spec.md)
- 工具：[`../tool/spec.md`](../tool/spec.md)
- Skill：[`../skill/spec.md`](../skill/spec.md)
- 专家：[`../expert/spec.md`](../expert/spec.md)
- 工作流：[`../workflow/spec.md`](../workflow/spec.md)
- 目录：[`../catalog/spec.md`](../catalog/spec.md)
- 平台：[`../platform/spec.md`](../platform/spec.md)
- 共享契约：[`../kernel/spec.md`](../kernel/spec.md)
- 客户端工作区：[`../client-workspace/spec.md`](../client-workspace/spec.md)
- 定时触发器：[`../trigger/spec.md`](../trigger/spec.md)
- 预定义任务与触发器任务绑定：[`../predefined-task/spec.md`](../predefined-task/spec.md)

| 端点 | 组件方法 |
|---|---|
| `API-01` | `catalog.listHarnesses` |
| `API-02` | `catalog.getHarness` |
| `API-03` | `harness.create` + `catalog.getHarness` |
| `API-04` | `harness.update` + `catalog.getHarness` |
| `API-05` | `harness.setEnabled` + `catalog.getHarness` |
| `API-06` | `harness.delete` |
| `API-07` | `catalog.referencesForHarness` |
| `API-41` | `harness.bindClient` / `harness.unbindClient` + `catalog.getHarness` |
| `API-08` | `catalog.listTools` |
| `API-09` | `catalog.getTool` |
| `API-10` | `tool.create` + `catalog.getTool` |
| `API-11` | `tool.update` + `catalog.getTool` |
| `API-12` | `tool.delete` |
| `API-13` | `catalog.referencesForTool` |
| `SKP-01` | `catalog.listSkills` |
| `SKP-02` | `catalog.getSkill` |
| `SKP-03` | `catalog.getSkillDocument` |
| `SKP-04` | `catalog.getSkillPackage` |
| `SKP-05` | `catalog.listSkillCategories` |
| `SKP-06` | `catalog.referencesForSkill` |
| `SKP-07` | `skill.setEnabled` + `catalog.getSkill` |
| `SKP-08` | `skill.delete` |
| `SKP-09` | `skill.createDraft` |
| `SKP-10` | `skill.getDraft` |
| `SKP-11` | `skill.uploadDraftFile` |
| `SKP-12` | `skill.renameDraftFile` |
| `SKP-13` | `skill.deleteDraftFile` |
| `SKP-14` | `skill.cancelDraft` |
| `SKP-15` | `skill.saveDraft` |
| `SKP-16` | `skill.importMarkdown` |
| `API-22` | `catalog.listExperts` |
| `API-23` | `catalog.getExpert` |
| `API-24` | `expert.create` + `catalog.getExpert` |
| `API-25` | `expert.update` + `catalog.getExpert` |
| `API-26` | `expert.setEnabled` + `catalog.getExpert` |
| `API-27` | `expert.delete` |
| `API-28` | `expert.setSkills` + `catalog.getExpert` |
| `API-30` | `expert.updateAggregate` + `catalog.getExpert` |
| `API-31` | `catalog.listWorkflows` |
| `API-32` | `workflow.create` + `catalog.getWorkflow` |
| `API-33` | `catalog.getWorkflow` |
| `API-34` | `workflow.update` + `catalog.getWorkflow` |
| `API-35` | `workflow.delete` |
| `API-36` | `workflow.copy` + `catalog.getWorkflow` |
| `API-37` | `workflow.saveDefinition` + `catalog.getWorkflow` |
| `API-38` | `catalog.getWorkflow`（存在性）+ `workflow.validate` |
| `API-39` | `workflow.exportDsl` |
| `API-40` | `workflow.importDsl` + `catalog.getWorkflow` |
| `API-59` | `bundle.exportBundle` |
| `API-60` | `bundle.importBundle` + `catalog.getWorkflow` |
| `API-63` | `clientWorkspace.list` |
| `API-64` | `clientWorkspace.register` |
| `API-65` | `clientWorkspace.unregister` |
| `API-66` | `clientWorkspace.listDirectory` |
| `API-67` | `clientWorkspace.readFile` |
| `API-68` | `clientWorkspace.createDirectory` |
| `API-69` | `run.readFileRaw` |
| `API-70` | `clientWorkspace.readFileRaw` |
| `API-71` | `trigger.create` |
| `API-72` | `trigger.list` |
| `API-73` | `trigger.get` |
| `API-74` | `trigger.update` |
| `API-75` | `trigger.setEnabled` |
| `API-76` | `trigger.delete` |
| `API-77` | `predefinedTask.createPredefinedTask` |
| `API-78` | `predefinedTask.listPredefinedTasks` |
| `API-79` | `predefinedTask.getPredefinedTask` |
| `API-80` | `predefinedTask.updatePredefinedTask` |
| `API-81` | `predefinedTask.deletePredefinedTask` |
| `API-82` | `predefinedTask.listTriggerTasks` |
| `API-83` | `predefinedTask.createTriggerTask` |
| `API-84` | `predefinedTask.setTriggerTaskEnabled` |
| `API-85` | `predefinedTask.deleteTriggerTask` |
| `API-86` | `predefinedTask.executeTriggerTask` |
| `API-87` | `predefinedTask.listTriggerExecutions` |
| `API-88` | `run.listNodeSubagents` |
| `API-89` | `run.getNodeSubagent` |
| `API-90` | `run.getDashboardStats` |
| `API-H` | `platform.Health.check` |
| `EXE-01` | `scheduler.poll` |
| `EXE-02` | `scheduler.acceptResult` |
| `EXE-03` | `SkillPackageSource.describe` + `SkillPackageSource.open` |

- 写端点由 `http-gateway` 调用领域写方法，再用 `catalog` 回读详情；路由层不拼字段。`SKP-15` 例外：保存返回 `SaveSkillResult`，不回读整包。`SKP-16` 例外：导入返回 `ImportSkillMarkdownResult`（`id/revision/name/slug/version/updatedAt`），不回读详情或整包。`API-60` 例外：领域层返回 `created` 摘要，网关只回读工作流详情。
- `API-28` 的请求体只表达 Skill 装配顺序；`API-30` 的请求体可同时表达职责范围、人设与 Skill 装配顺序；`catalog` 负责把 `skillIds` 解析为摘要。
- 领域方法表见各组件规格的「方法契约」章节。

### 5.8 执行面 DTO

传输形状与 [`executor-http-v3`](../../contracts/executor-http-v3.md) §4–§8 一致；本节只登记与本仓库组件方法的对应关系，字段语义以契约与组件规格为准。

**`PollRequest`**（`EXE-01` 请求）

```ts
type PollRequest = {
  capacity: { free: number };
  running: { taskId: string; instanceId: string; startedAt: string; lastEventAt?: string }[];
  finished: { taskId: string; attempt: number; finishedAt: string }[];
  archivedRuns?: string[];   // v3：已成功上传归档的 runId
};
```

**`PollResponse`**（`EXE-01` 响应）：`{tasks: TaskRequest[]; stop: boolean; cancelInstances: string[]; nextPollAfterMs: number; archiveRequests?: ArchiveRequest[]}`；`tasks.length ≤ min(free, 10)`；`free=0` 时为空数组；`archiveRequests` 为 v3 电平字段。

**`TaskRequest`**（下发项）：`{taskId, instanceId, nodeId, attempt, prompt, workspacePath, timeoutMs, skillSet, taskSpacePath, resultSignal?, confirmation?, resumeSessionId?}`；`skillSet` 为 `{digest, packages: SkillPackage[]}`；`downloadUrl` 由服务端拼为 `/api/v1/executor/skill-packages/{packageId}`；启动诉求已并入 `prompt`（v3）；`resultSignal` 与 `confirmation` 为 opaque JSON（review 同时带两者，后者 `required=false`），`resumeSessionId` 用于确认点续跑。

**`TaskResult`**（`EXE-02` 请求）：`{taskId, attempt, status, sessionId?, message, truncated, stopReason, usage, error, signals?, startedAt?, finishedAt?}`；`status` 闭集 `succeeded/failed/cancelled/timeout`；`error.class` 闭集见契约 §5；`signals` 只在 `succeeded` 且采集到合法信号时出现（`TaskSignal` 见契约 §4.2）；`usage: TaskUsage | null`，`TaskUsage` 为 `{inputTokens?, outputTokens?, cacheReadTokens?, cacheWriteTokens?, totalTokens?}`（`dashboard-stats-v1` §2.1 加法可选字段；缺失/非法字段不返回 400，由调度器结果接受路径规范化/忽略并幂等写入 `task_usage`；旧 client 只发 `inputTokens`/`outputTokens` 或 `null` 兼容）。

**`ResultAck`**（`EXE-02` 响应）：`{taskId, accepted}`；`accepted=false` 表示任务已结算或结果不被接受，client 丢弃本地副本。

**`SkillPackage`**（下发项与 `P-03` 元数据）：`{packageId, name, version, digest, sizeBytes, downloadUrl, etag?}`；`ETag` 与 `etag` 同源，均来自 `SkillPackageRef.etag`。

- DTO ↔ 领域映射只在路由层完成：`PollRequest` → `ClientReport`，`PollResponse` ← `DispatchDecision` + `ArchiveRequest[]`，`TaskResult` → 领域 `TaskResult`，`SkillPackage` ← `SkillPackageRef`；`P-04`/`P-05` 以流透传给 `CMP-run-orchestrator`，网关不缓冲整包。
- 执行面 DTO 不写 `openapi.yaml`（契约由 `executor-http-v3` 文件承载）；`EXE-01`–`EXE-05` 均已实现。

### 5.9 运行编排 DTO

**`StartRunRequest`**（`API-42`）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `harnessId` | string | 是 | 目标节点；必须已绑定 `clientId` 且 `enabled` |
| `workspacePath` | string | 是 | 绝对路径；同 `clientId+workspacePath` 已有实例时复用 |
| `intentMarkdown` | string | 是 | ≤ 256 KiB；编排侧写入首节点 `prompt`，由 start 节点模型落盘 |
| `autoConfirm` | boolean | 否 | 默认 `false`；`true` 时 `confirm` 节点自动通过 |
| `inputs` | `{inputId}[]` | 否 | 0–8 个暂存初始资料（图片与通用附件共用上限：最多 8 个、单文件 8 MiB、合计 20 MiB）；顺序即 task-space 内 position；含非图片附件时要求目标 client 声明 `run-input-attachments` |

**`RunInputView`**（`API-55`/`API-57`）：`{inputId, name, mediaType, sizeBytes, sha256, createdAt}`；`mediaType` 为 7 类闭集（`image/png`、`image/jpeg`、`image/webp`、`image/gif`、`text/markdown`、`application/zip`、`application/octet-stream`），服务端判定；`API-56` 返回原始字节，`Content-Type` 等于该 `mediaType`。

**`RunSummary`**（`API-44` 列表项）：`{runId, workflowId, workflowName, workflowRevision, harnessId, harnessName, clientId, instanceId, state, outcome, interruptKind, currentNodeId, archiveState, hidden, createdAt, startedAt, finishedAt, intentPreview, initiatorType, initiatorActor, triggerId, triggerName, predefinedTaskId, predefinedTaskName, durationMs, agentRunMs, humanWaitMs, otherWaitMs}`；`interruptKind` 为 `RunInterruptKind`（`timeout`/`external`/`manual_pause`）或 `null`，仅 `state=waiting_resume` 时非空（旧/缺失归一为 `timeout`；详情复用已加载 nodes，列表仅当页内含 `waiting_resume` 时固定 +1 条批量查询，无 N+1）；`humanWaitMs` 描述含三类中断等待与未结算/多次恢复证据不足 `null` 口径；`workflowId`/`harnessId` 是启动时历史 ID，资产删除后仍保留，`workflowName`/`harnessName` 是启动时冻结名；`hidden` 表示已从默认列表隐藏，不改变运行状态与产物；`createdAt` 是运行创建时间，`startedAt` 是 `created_at` 的创建时间别名（同值）；`intentPreview` 是启动诉求原文的单行纯文本预览（≤160 个 Unicode 码点，含省略号；空/空白诉求为 `""`），完整原文仍在 `RunDetail.intentMarkdown`；`initiatorType`/`initiatorActor` 与 `triggerId`/`triggerName`/`predefinedTaskId`/`predefinedTaskName` 是发起方只读派生字段（判定与关联口径见 §4.1.1，`initiatorType` 必返非空，其余可 null；触发器/预定义任务名称为当前名称，关联缺失为 null）；`durationMs`/`agentRunMs`/`humanWaitMs`/`otherWaitMs` 是耗时只读派生字段（整数毫秒非负；`durationMs` 必返 number，其余 number|null；公式、边界与 `null` 语义见 §4.1.1，证据不足返回 `null` 不估算，`otherWaitMs` 为差额并下限 0）；`RunDetail` 经继承同时返回这些字段。

**`RunDetail`**（`API-42`/`API-43`/`API-45`/`API-46`/`API-54` 响应）：`RunSummary` + `{graph, workspacePath, taskSpacePath, intentMarkdown, autoConfirm, finalMessage, error, nodes: RunNodeView[]}`；`graph` 是启动时冻结的 `WorkflowGraph`，工作流删除后仍可展示；`intentMarkdown` 是启动诉求原文（≤ 256 KiB），只在详情返回，列表不带；`intentPreview` 由 `RunSummary` 继承，与 `intentMarkdown` 同源。

**`RunNodeView`**：`{nodeId, nodeType, visit, state, taskId, verdict, message, error, expertName, interruptKind, resumeCount, dispatchedAt, finishedAt}`；`expertName` 是启动时冻结名（`confirm` 为 null），专家删除后仍保留；`attempt` 归执行面任务，不在 run 视图重复；`state` 闭集 `queued/dispatched/waiting_confirm/waiting_resume/succeeded/rejected/failed`；`interruptKind` 仅节点 `state=waiting_resume` 时非空（旧/缺失归一 `timeout`，否则 `null`）；`resumeCount` 为 integer ≥0、默认 0（本 visit 成功派发续跑 attempt 次数）；`error` 描述含 `manual_pause`/`external_*` 错误码（`manual_pause` 为 `{code:"manual_pause",message}`，外部为原结果 `error`）。

**`RunNodePrompt` / `RunNodePromptList`**（`API-62`）：一条 item 对应一次实际下发 `{visit, taskId, attempt, state, prompt, resumePrompt, createdAt, dispatchedAt, finishedAt}`；`prompt` 是 `task.prompt` 原文，不重新组装、不因续跑提示词改写；`resumePrompt` 为当前/最近一次续跑提示词（`task.resume_prompt`，无则 `null`；`attempt` 递增且 `prompt` 不变，历史 attempt 快照留在 `task_attempt.resume_prompt` 不在此展开）；`state` 闭集 `queued/dispatched/done`，是调度器当下值；同一 `visit` 可多条（确认点续跑替换 `task_id`，旧 task 仍列出）；响应不含 `sessionId`/`attemptId`。`items` 按 `visit` 升序、同 `visit` 按 `createdAt` 升序；节点在图中但从未派发返回空列表。

**`DecisionRequest`**（`API-46`）：`{decision: "pass" | "reject", comment?: string}`；`confirm` 或 `confirmation_request` 确认点的 `waiting_confirm` 可接受，同决策重复提交幂等；确认点的 `comment` 作为人工回答注入续跑 prompt。

**`RunInterruptKind`**：`"timeout" | "external" | "manual_pause"`；`waiting_resume` 的中断原因（旧数据/缺省按 `timeout` 兼容；其他状态为 `null`）。

**`RunCancelRequest`**（`API-45` 可选请求体）：`{mode?: "pause" | "terminate"}`；缺省/`{}`/空体=`terminate`（既有彻底终止）；未知字段 400 `field="body"`；`mode` 非法 400 `field="mode"`。字段白名单 `RUN_CANCEL_FIELDS=["mode"]`（`openapi-fields.test.ts` 锁定）。

**`RunResumeRequest`**（`API-54` 可选请求体）：`{prompt?: string}`；trim 后空/纯空白=默认继续（不写提示词）；非字符串 400 `field="prompt"` `reason="必须是字符串"`；trim 后 UTF-8 >16384 字节 400 `reason="不能超过 16384 字节"`；未知字段 400 `field="body"`；字段白名单 `RUN_RESUME_FIELDS=["prompt"]`。

**`RunVisibilityPatch` / `RunVisibilityResult`**（`API-61`）：请求 `{runIds: string[], hidden: boolean}`，`runIds` 1–200 且不重复；响应 `{hidden, updated}`，`updated` 是实际变化行数，重复设置为 0。

**`ArchiveRequest`**（`EXE-01` 响应内）：`{runId, instanceId, workspacePath, taskSpacePath}`。

**`RunFileEntry` / `RunFileListing` / `RunFileContent`**：运行文件列表/内容；`path` 相对 root，`truncated` 表示 client 侧上限截断，二进制 `content=null`。

**`RunSessionView` / `RunSessionEvent` / `RunSessionEventPage`**：session 代理 DTO；不含 `sessionId`/`attemptId`。

**`RunSubagent` / `RunSubagentList` / `RunSubagentDetail` / `RunSubagentEvent` / `RunSubagentEventPage`**（`API-88`/`API-89`）：字段与值域严格按 [`subagent-observability-v1`](../../../../../docs/design/contracts/subagent-observability-v1.md) §5.3。`RunSubagent` 为 19 个白名单字段（`subagentRef/name/label/mode/provider/agentProvider/agentModel/reasoningEffort/state/endReason/availability/depth/path/parentRef/createdAt/startedAt/finishedAt/lastEventAt/turnCount`），不含 `sessionId`/`attemptId`/`childId`/cwd/路径；`RunSubagentList` 为 `{runId,nodeId,visit:number|null,sessionLinked,items,nextCursor?,truncated,fetchedAt}`，保留 client 递归发现顺序，`sessionLinked=false` 表示未关联会话空态；`RunSubagentDetail` 为 `{runId,nodeId,visit,subagent,output,error,usage,eventCount,eventsTruncated,events:{items,nextCursor?},fetchedAt}`，`output/error/usage` 无值为 `null`；`RunSubagentEvent` 仅白名单字段（`data` 仅 `turn/step`、`tool` 仅 `name/status/input/output`、`usage` 仅四 token 字段、`error` 仅 `code/message/truncated/originalBytes`）；`fetchedAt` 为编排侧响应生成时间。

**执行面 poll 头**：client 可选带 `X-Observability-Url`；网关只登记到内存目录，不改变派发。`TaskRequest.runId?` 由网关从 `run_node.task_id` 反查补齐。

- `API-47` 响应：`application/x-ndjson` + `Content-Encoding: gzip` + `Content-Length` + `X-Checksum-Sha256`；`visit`/`attempt` 缺省取最新。
- 运行编排 DTO 在实现时进入 `openapi.yaml`（`API-42`–`API-58`、`API-61`、`API-62`、`API-88`、`API-89`）；Dashboard 统计 DTO 见 §5.12；预定义任务与触发器任务绑定 DTO（`API-71`–`API-87`）进入 `openapi.yaml`；文件图片原始读取（`API-69`/`API-70`）为二进制响应，不新增 JSON schema。`x-api-count` 同步为 97。

### 5.10 客户端工作区 DTO

**`Workspace`**（`API-63`/`API-64`）：`{id, clientId, name, path, createdAt, createdBy}`；`createdBy` 可为 null；列表按 `createdAt` 升序。

**`WorkspaceList`**：`{items: Workspace[]}`。

**`WorkspaceRegister`**（`API-64` 请求）：`{name, path}`；`name` 为去首尾空白后的 1–80 字；`path` 为绝对、规范化的 POSIX 路径（≤1024）；不检查目录存在。

**`WorkspaceDirectoryListing`**（`API-66` 响应）：`{home, path, entries, truncated}`；`entries` 为一层条目 `{name, type, sizeBytes, modifiedAt}`；`home` 是 client 运行用户 home；`truncated` 是 client 2000 条上限截断。

**`WorkspaceFileContent`**（`API-67` 响应）：`{path, name, sizeBytes, modifiedAt, content, encoding, binary, truncated}`；二进制时 `content=null`、`encoding=null`；1 MiB 上限截断。

**`WorkspaceDirectoryCreate` / `WorkspaceDirectoryCreated`**（`API-68` 请求/响应）：`{path}`；201 返回创建的绝对路径；不递归、不覆盖，父目录必须存在。

- 以上 DTO 在 `openapi.yaml` 对应同名 schema；`error.code` 新增 `workspace_conflict`，client 透传错误码按 client HTTP 契约（`file_not_found`、`file_permission_denied`、`path_exists`、`unsupported_file`、`payload_too_large`、`workspace_files_disabled`、`method_not_allowed` 等；最终语义见 [`client-workspace-files-v1`](../../../../../agent-flow-client/docs/design/contracts/client-workspace-files-v1.md)）。
- `API-63`–`API-68` 已进入 OpenAPI；`API-69`/`API-70` 为二进制响应，不新增 JSON schema；`x-api-count` 同步为 97，当前 98 个 operation、72 个 path。

### 5.11 预定义任务与触发器任务 DTO

**`TriggerType`**：`"timer"`。触发器 `type` + `config` 是后续类型扩展点；本期仅 `timer`。

**`TimerRecurrence`**：`oneOf` 一次性、每天、每周、每两周、每月；一次性用 `{date,time}`，每周/每两周用 `weekdays`（1=周一至 7=周日），每两周另带 `anchorDate`，每月用 `dayOfMonth`（1–31）；时间均为触发器 IANA 时区的本地 `HH:mm` 时刻。

**`TriggerCreate` / `TriggerUpdate`**：创建必填 `name`、`type`、`config`，可选 `enabled`；更新只接受 `name`/`config`；启停走 `EnabledPatch`。`config` 为 `{timezone, recurrence}`。

**`Trigger`**（`API-71`～`API-76` 的读结果）：`{id,name,type,config,enabled,nextFireAt,revision,createdAt,updatedAt}`；`nextFireAt` 只能由服务端计算，停用或一次性完成后为 null。列表为 `{items,total,limit,offset}`。

**`PredefinedTaskCreate` / `PredefinedTaskUpdate`**：创建必填 `name`、`workflowId`、`harnessId`、`workspacePath`、`intentTemplate`；更新全部字段可选，但至少一个。不接受 `triggerId`、`enabled` 或 `autoConfirm`；定义本身不保存启停，启停属于触发器任务绑定。

**`PredefinedTaskSummary`**：`{id,name,workflowId,harnessId,workspacePath,revision,createdAt,updatedAt}`，用于 `API-78` 列表，不含 intent 模板。

**`PredefinedTaskView`**（`API-79` 详情）：Summary 加 `intentTemplate`；模板支持 `{{date}}`、`{{time}}`、`{{datetime}}`、`{{workspacePath}}` 四个宏，未识别 `{{...}}` 原样保留。一个预定义任务可被多个触发器绑定。

**`TriggerTaskCreate`**：`{predefinedTaskId, enabled?}`；`enabled` 默认 true。只引用预定义任务，不接受任何字段覆盖。

**`TriggerTaskView`**（`API-82` 列表、`API-83` 创建后可再读列表）：`{id,triggerId,predefinedTaskId,enabled,revision,createdAt,updatedAt}`。绑定不含任务名称或任务内容；名称由预定义任务列表按 `predefinedTaskId` 联查。`API-83` 重复绑定返回 400 `validation_error`，`details.field=predefinedTaskId`。

**`TriggerExecutionState` / `TriggerExecutionError`**：状态闭集 `pending` / `starting` / `started` / `failed`；错误为 `{code,message}`，`start_unknown` 表示启动结果无法确认。

**`TriggerExecutionView`**（`API-87`）：`{id,triggerTaskId,triggerId,predefinedTaskId,scheduledFor,state,attempts,runId,error,createdAt,startedAt}`。`state=started` 只表示运行已创建，结果通过 `runId` 读取 `API-43`。手动执行不产生记录。列表按 `scheduledFor` 倒序。

**`TriggerTaskExecuteRequest`**（`API-86`）：可选 `{macroTime}`；`macroTime` 为 RFC 3339 时间，只用于日期时间宏；省略时取当前时间，不延迟执行。

**创建/更新/启停结果**：`{id,revision}`（`ResourceMutationResult`）；创建 `201` + Location。`API-86` 返回 `{runId}` + 运行 Location。

- 以上 DTO 在 `openapi.yaml` 对应同名 schema；列表分页沿用 `{items,total,limit,offset}`。
- `API-71`–`API-87` 的 17 个 operation 已进入 OpenAPI；`API-88`/`API-89` 的 2 个 operation 于 2026-12-27 进入；当前共 98 个 operation、72 个 path、174 个 schema（2026-12-31 新增 `HarnessProxyInput`/`HarnessProxyView` 后为 171；2027-01-01 新增 `RunInterruptKind`/`RunCancelRequest`/`RunResumeRequest` 后为 174），`x-api-count=97`。
- `ReferenceItem.type` 新增 `predefined_task` 与 `trigger`，移除旧的 `scheduled_task`。`trigger` 类型只用于删除预定义任务时展示引用它的触发器。

### 5.12 Dashboard 统计 DTO

**`DashboardStats`**（`API-90` 响应）：冻结字段与嵌套形状见 [`dashboard-stats-v1`](../../../../../docs/design/contracts/dashboard-stats-v1.md) §4.2；OpenAPI schema `DashboardStats` 及其嵌套 schema 与响应一致，所有字段均为白名单；补充字段才允许兼容追加。顶层分组：`generatedAt`、`window:{range,from,to,bucket}`、`filters:{workflowId,harnessId}`、`overview:{runs,timing}`、`execution:{runsByState,runsByOutcome,nodeStates,taskOutcomes,trend,byWorkflow,byHarness,byExpert}`、`timing:{nodeDurationMs,taskDurationMs,trend,byWorkflow,byExpert}`、`tokens:{inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,totalTokens,coverage,collectedSince,trend,byWorkflow,byHarness,byExpert}`、`assets`、`schedule`。

- `DurationStats` 为 `{avg,p50,p90,samples}`（整数毫秒、`samples=0` 时三值为 `null`，nearest-rank 分位）；`successRate`/`coverage.ratio` 为 0..1 四位小数、分母 0 为 `null`；计数用 0、聚合值无样本用 `null`，无 `null` 混入数字。
- 分布数组固定枚举顺序（§3.2）：`runsByState` 6 项、`runsByOutcome` 3 项、`nodeStates` 7 项、`taskOutcomes` 4 项；`byWorkflow`/`byHarness`/`byExpert` 在 `execution`/`timing`/`tokens` 中最多 10 项且稳定排序；无数据返回 `[]`。
- `assets` 为 `workflows`、`experts{total,enabled}`、`skills{total,enabled}`、`harnesses{total,enabled,health{online,offline,overloaded,unknown}}`、`tools{total,available}`、`triggers{total,enabled}`、`predefinedTasks`、`workspaces`；`schedule` 为 `activeRuns{queued,running,waitingConfirm,waitingResume}`、`pendingConfirmRuns`、`queuedTasks`、`runningTasks`。
- `tokens.byWorkflow`/`byHarness`/`byExpert` 行含 `inputTokens`/`outputTokens`/`cacheReadTokens`/`totalTokens`/`tasksWithUsage`/`tasksSettled`；`tokens.trend` 含 `cacheWriteTokens`，顶层 `tokens` 含五分量合计与 `collectedSince`（全库最早有效 token 任务的完成时间，可为 `null`）。
- OpenAPI：`DashboardStats`、`DashboardWindow`、`DashboardFilters`、`DashboardOverview`、`DashboardExecution`、`DashboardTiming`、`DashboardTokens`、`DashboardAssets`、`DashboardSchedule`、`StatsDuration`、`StatsRunSummary`、`StatsTimingSummary`、`StatsRunStateCount`、`StatsRunOutcomeCount`、`StatsNodeStateCount`、`StatsTaskOutcomeCount`、`StatsExecutionTrendPoint`、`StatsWorkflowExecutionRow`、`StatsHarnessExecutionRow`、`StatsExpertExecutionRow`、`StatsTimingTrendPoint`、`StatsWorkflowTimingRow`、`StatsExpertTimingRow`、`StatsTokenCoverage`、`StatsTokenTrendPoint`、`StatsWorkflowTokensRow`、`StatsHarnessTokensRow`、`StatsExpertTokensRow`；操作 `getDashboardStats`（`API-90`）于 2026-12-29 进入；当前共 98 个 operation、72 个 path、174 个 schema，`x-api-count=97`，包/契约版本为 `0.6.14`（`API-90` 加入时为 `0.6.11`，`SKP-16` 加入后 `0.6.12`，Harness 代理字段 `HarnessProxyInput`/`HarnessProxyView` 加入后递增至 `0.6.13`，外部中断/续跑提示词/人工暂停终止字段加入后为 `0.6.14`）。

## 6 外部 UI 页面映射（参考，不属于本仓库交付与验收）

| UI 页面 / 组件 | 端点 | 说明 |
|---|---|---|
| `harnesses.html` / `CMP-harnesses` | `API-01`～`API-07` | 列表、详情、注册、编辑、启停、删除、工具引用 |
| `tools.html` / `CMP-tools` | `API-08`～`API-13` | 列表、详情、注册、编辑、删除、引用页（专家工具装配已下线，恒空）；无启停/调试 |
| `skills.html` / `CMP-skills` | `SKP-01`～`SKP-16` | 列表、详情、整包下载、启停、删除、专家引用、分类、草稿与保存、单文件 `SKILL.md` 导入 |
| `experts.html` / `CMP-experts` | `API-22`～`API-28`、`API-30` | 列表、详情、职责范围、启停、删除、Skill 装配、聚合保存 |
| 工作流定义页 | `API-31`～`API-40` | 列表、创建、详情、编辑、删除、复制、图保存/校验、DSL 导入导出 |
| 客户端工作区（新入口） | `API-63`～`API-70` | 目录浏览/文本读取、新建一级目录、工作区登记/解除与列表、图片原始字节；UI 入口由独立项目接入 |
| 预定义任务与触发器绑定（新入口） | `API-71`～`API-87` | 触发器、预定义任务与触发器任务绑定管理、手动立即执行、自动触发执行记录；结果通过运行详情读取 |
| Dashboard 统计页（新入口） | `API-90` | 只读 Dashboard 统计聚合（执行情况/耗时/token/资产调度快照）；与 mock 效能看板无关 |
| 其他页面 | 无端点 | Key、mock 效能看板不在本仓库 |

外部 UI 夹具与契约字段不同（如 `k`→`key`、`desc`→`description`、`harness`→`harnessId`/`harnessName`、`usedBy`→`usedByCount`、`CLI/MCP/脚本`→`cli/mcp/script`、中文状态→英文代码）；若接入，由该项目适配层映射，不把 `MOCK` 形状带进契约。

B1/B3 不提供的运行时字段：Harness 当前任务数/运行中任务、工具执行历史/成功率、专家工作流节点引用明细（列表可按 `workflowId` 过滤，但不返回节点名/顺序）、Skill 执行统计。外部 UI 若展示这些字段，由该项目自行标注「未接入」，本仓库不伪造；`lastHeartbeatAt` / `lastDebugAt` 只展示种子值或空值。

B1/B3 不提供的页面动作：Harness 连接测试/心跳刷新、工具调试/标记可用、Skill 版本历史/回滚、专家绑定工作流/节点引用。外部 UI 若保留这些按钮，只做展示，不接本仓库 API。

外部接入验证建议（参考）：

1. 按端点表写适配层，字段名逐一对应 DTO；不直接复用本项目类型。
2. 用 `If-Match` 验证并发：缺失 428、旧版本 409；Skill 新建保存不带，已有保存必须带。
3. 用删除引用场景验证 409 `referenced` 与 `details.references`。
4. 用 Skill 草稿验证：建草稿、上传附件、改名、删除、保存、成功后草稿 404、过期 410。
5. 用 Skill 保存验证 `version` 递增与 `SKILL.md` 16 KiB；客户端不传 `version`/`enabled`。
6. 用整包下载验证 zip、`Content-Disposition`、`ETag`/304；不提供单文件下载。
7. 用专家 Skill 装配验证顺序与 `revision`；一次保存职责范围与 Skill 装配时使用 `PATCH /experts/{id}`，确认只递增一次 `revision`。
8. 工作流验证：创建必须带合法图；保存结构/拓扑/绑定错误 400，停用专家 warning；DSL 导入允许空专家并清空缺失专家后 warning；复制/导出拒绝空图或非法图；专家删除被工作流引用 409。
9. 忽略未知字段；遇到契约缺口先改本文，不跨项目改代码。

## 7 契约测试

- 每个端点 3 正 1 反；断言具体状态码、字段值、列表顺序、错误 `code`。
- 公共：分页、筛选、排序、404、400、409、410、413、415、422、428、500、503 映射。
- Skill 包：列表不读 zip；详情 `body`/`files`；文档逐字一致；下载 zip 可解压、文件名合规；包缺失 500 `package_unavailable`；停用可读/可下载。
- Skill 草稿：建草稿（空/已有）、文件清单顺序、上传/覆盖/改名/删除、`SKILL.md` 保留、路径穿越、TTL 过期、取消、多草稿并存。
- Skill 保存：新建/更新、`If-Match` 缺失/非法/旧值、名称冲突、版本进位、`SKILL.md` 超限、文件/总量超限、打包失败、数据库失败、成功后草稿 404。
- Skill 单文件导入（`SKP-16`）：宽容解析正反例与严格解析保护、覆盖字段优先级/回落、版本保留与缺省、标签/分类校验、仅含 `SKILL.md` 包与详情/下载可读、名称/系统标识冲突 409 不覆盖、失败清理无孤儿包/记录、415/400/422/分类错误映射、非 POST 404、既有 zip 导入/草稿回归；断言见 `TC-SKL-005`–`TC-SKL-008`、`tests/components/skill/markdown-import.test.ts` 与 `tests/components/http-gateway/openapi.test.ts`（`SKP-16`/`SkillImportResult`/计数版本）。
- 删除：Harness 被工具引用、工具/Skill 被专家引用、专家被工作流引用；无引用 204。
- 节点目录：登记成功回读 `clientId` 与 `clientToken`（列表不含凭据）；同 `clientId` 或同一 token 被第二个 Harness 使用 409 `binding_conflict`；解绑清空两者且幂等；轮换后旧 token 不再可用；缺 `If-Match` 428；缺 `token` 或解绑带 `token` 400；`POST`/`PUT` 带 `clientId` 返回 400。
- Harness 代理字段（`REQ-0114`）：`HarnessProxyInput`/`HarnessProxyView` schema（required/枚举/端口范围/`passwordSet`/`writeOnly`/描述）；列表 required 含 `proxy` 且列表/详情不返回口令明文；创建/更新（`If-Match`）省略/`null`/对象、口令保留/替换/清空认证/清空代理、`/client` 拒绝 `proxy`、非法输入 400 `validation_error` 精确 field/reason 且不泄露口令、旧 revision 409；OpenAPI 精确断言由 `tests/components/http-gateway/openapi.test.ts` 维护（当前基线：版本 `0.6.14`、schemas `174`、`$ref` `991`、paths `72`/operations `98`/`x-api-count=97`；Harness 代理引入时为 `0.6.13`/`171`/`984`）；Harness 代理语义断言见 `TC-PRX-001`（`tests/components/http-gateway/harness.test.ts`）与 `common-contract.test.ts`。
- 装配：重复目标、目标不存在、旧 `revision`、顺序回读；聚合保存的省略/替换/清空语义。
- 工作流：列表/详情、复制后缀、图保存/校验、DSL JSON/YAML、导入缺失专家、revision 冲突、validate 404。
- 契约快照：响应字段集合与 DTO 表一致；新增字段必须更新本文。
- 执行面（§4.3）：协议版本闸门、Bearer → `clientId`、未知字段 400、`maxResultBytes` 413、`P-03` 的 ETag/304/`X-Checksum-Sha256`/404/500；三个已实现端点各自 3 正 1 反，断言见场景 `SCN-0201`–`SCN-0205`。
- 运行编排（`API-42`–`API-47`、`API-54`）：启动校验（含 `split`/`fanout` 拒绝）、同工作区多 run 排队与 `queued` 状态过滤、`clientId`/`workspacePath` 过滤与 `sort=queue` 真实顺序、run 详情/列表、取消幂等且只影响目标 run、决策状态校验、日志下载头；断言见场景 `SCN-0301`–`SCN-0304`、`SCN-0312`、`SCN-0316`。外部可续跑中断/续跑提示词/人工暂停与彻底终止（`REQ-0115`）：`RunInterruptKind`/`RunCancelRequest`/`RunResumeRequest` schema 与 required/nullable、`RunSummary.interruptKind`/`RunNodeView.interruptKind,resumeCount`/`RunNodePrompt.resumePrompt`；`POST /cancel` 与 `/resume` 可选体、字段白名单、400/404/409/503 错误语义；§4.1.1 状态矩阵/幂等/重启恢复/归档脱钩/计时字段由 `run-interrupt.test.ts` 覆盖；OpenAPI 精确断言版本 `0.6.14`、schemas `174`、`$ref` `991`、paths `72`/operations `98`/`x-api-count=97` 与描述/schema 校验见 `tests/components/http-gateway/openapi.test.ts`、`openapi-fields.test.ts`、`tests/components/http-gateway/run-interrupt.test.ts`。
- 初始资料（`API-55`–`API-58` 与 `API-42` 的 `inputs`）：7 类媒体类型映射（图片魔数优先；md/markdown、zip 魔数、其他/无扩展名）、名称清洗/去重/保留扩展名、空文件/超限/ZIP 魔数不匹配错误、7 类 `RunInputView` 与 `/content` 内容类型、OpenAPI 枚举/响应内容类型一致、`client_unsupported`（`run-input-attachments` 与纯图片 `run-inputs` 区分）、缺失引用行不绕过 bind 400；断言见 `tests/components/run/service.test.ts`（`TC-RUN-021`–`028`、`TC-RUN-090`–`092`）、`tests/components/http-gateway/run-inputs.test.ts`、`tests/components/run/prompt.test.ts`、`tests/components/http-gateway/openapi.test.ts` 与迁移 `tests/db/run-input-media-migration.test.ts`。
- 工作流整体包（`API-59`/`API-60`）：zip 头与 manifest/Skill 原包、空环境导入、重复导入后缀、非法包 400 与错误 Content-Type 415；断言见 `TC-WFB-001`～`004`。
- 执行面 v3（`EXE-04`/`EXE-05`）：日志先传后报、`409 session_log_missing`、`413`、归档路径安全校验；断言见场景 `SCN-0302`、`SCN-0304` 与契约 v3 §11。
- 客户端工作区（`API-63`–`API-68`）：列目录/读文本、建目录、登记/解除登记、非法路径/重复冲突、client 未连接/无能力、client 4xx 透传；断言见 `TC-CWS-001`～`TC-CWS-004` 与场景 `SCN-0310`。
- 文件图片原始读取（`API-69`/`API-70`）：能力门禁（`file-preview-images`）、原始字节与响应头、路径校验、413/415 映射、client 4xx 透传；断言见 `TC-IMG-001`～`TC-IMG-004`、`TC-PREVIEW-001`、`TC-CWS-005` 与场景 `SCN-0313`。
- 节点子代理观测（`API-88`/`API-89`）：列表/详情 DTO 白名单与内部键递归剥离、visit 窗口隔离、无 session/未派发空态、旧 client 能力门禁（409 `client_unsupported`）、client 4xx 透传与 401/5xx/超时/非法响应映射、参数校验（visit/limit/cursor/subagentRef/nodeId）与非 GET 404；断言见 `TC-RUN-059`～`TC-RUN-065` 与场景 `SCN-0317`。
- Dashboard 统计（`API-90`）：只读聚合空库/空数据、窗口闭区间（24h/7d/30d/all、统一 `now`）、UTC 小时/日桶零值补齐、筛选与隐藏/归档冻结分组、专家冻结名与 `expertId=null`、四类运行耗时与节点/任务耗时（`DurationStats` nearest-rank）、token 多 attempt/部分字段/覆盖率/`collectedSince`/趋势/排行、Top 10 稳定排序、资产与调度全库快照、参数校验/重复取最后/非 GET 404/未知 UUID 200 空聚合、只读与固定批量查询（无 N+1）、既有 API 回归；断言见 `TC-STA-001`～`TC-STA-030`、`TC-STA-040` 与场景 `SCN-0320`。
- 预定义任务与触发器绑定（`API-71`–`API-87`）：触发器/预定义任务创建与查询、跨触发器复用、任务绑定与启停、周期与下一次时间、启停与 `If-Match`、引用保护、名称冲突、非法周期/路径/模板、手动执行与宏时间、自动触发执行记录与 `runId`；断言见 `TC-SCH-001`～`TC-SCH-011` 与场景 `SCN-0314`、`SCN-0315`。
- 外部 UI 若接入，可用同一份端点/DTO 表做适配层契约测试；不共享代码。

## 8 依赖与边界

- 允许：`catalog` 读契约；四类资产写服务；工作流写服务；`bundle` 的 `exportBundle`/`importBundle`；`scheduler` 的 `poll`/`acceptResult`；`run` 的启动/推进/结果/日志/归档/统计聚合方法；`client-workspace` 的工作区登记/浏览方法；`trigger` 的触发器读写方法；`predefined-task` 的预定义任务、触发器任务绑定、手动执行与执行记录方法；`kernel` 的 `SkillPackageSource` 端口；`platform` 的 `Health`；`kernel` 的错误、分页、ID/时钟类型；Bun 的 multipart/流读取；文档子模块的 Bun 文件读取与本地静态资源。
- 禁止：导入任何 store；执行 SQL；直接使用 `FileStore` 或 Bun 文件 API 读写包/草稿；在路由层实现名称唯一、引用保护、版本递增、路径校验等业务规则；直接序列化领域实体；文档子模块接触数据库或领域服务。
- 执行面路由分工：`poll` 直连 `scheduler` 并合并 `run` 的归档电平；`result` 先经 `run`（无 run 归属时委托调度器）；`session-log`/`archive` 直接经 `run` 透传流；网关不做 verdict/task.db/解包等业务解析。
- 校验分工：HTTP 校验 multipart/JSON 形状、必填、类型、简单范围、未知字段、请求体大小；领域校验路径、文件数/总量、唯一性、引用、状态与事务不变量。
- 错误映射：领域错误 → HTTP `code`/状态码；未知异常 → 500，不泄漏 SQL/堆栈。

## 9 预算与运行

- 预算上限：源码 + 规格 + 测试 ≤120k token；当前规格约 110 KB；OpenAPI 运行时资产约 85 KB、Swagger UI 静态资源约 2.14 MB，均单独计量，不计入组件预算。
- 单独验证命令：`bun test tests/components/http-gateway`。
- 文档入口：启动后访问 `/docs`；机器可读契约：`/openapi.yaml`。OpenAPI 资产随组件发布，当前覆盖 97 个产品业务 operation 与 `/healthz`（共 98 个 operation、72 个 path、174 个 schema），`x-api-count=97`、版本 `0.6.14`。
- `API-41`（Harness 节点登记）、`clientId`/`clientToken` 字段已实现，直接改基线表结构、未做数据迁移（演示数据可丢弃）。
- 执行面 7 个端点（`EXE-01`–`EXE-07`，§4.3）已实现（2026-11-11/2026-11-19，`src/components/http-gateway/routes/executor.ts`）。
- Harness 派生态 `health`/`lastHeartbeatAt` 已实现：`catalog` 组合 `CMP-scheduler` 的 `presence` 读（`harness` §3.3），未绑定或未被观测时返回 `unknown`，观测不可用时降级 `unknown`，不伪造 `offline`。
- 当前状态：`current`；B1/B3、运行编排、客户端工作区、文件图片原始读取、预定义任务与触发器任务绑定、节点子代理观测代理、Dashboard 统计与 Skill 单文件导入端点均已实现，运行时 OpenAPI 为 72 个 path、98 个 operation（含 `/healthz`）、174 个 schema、版本 `0.6.14`；B3 验证记录见 [工作流工序 result.md](../../../history/works/2026-10-28-workflow-definition/result.md)。
- 运行编排（`API-42`–`API-47`）与执行面 v3（`EXE-04`/`EXE-05`）已实现；客户端工作区（`API-63`–`API-68`）于 2026-12-19 实现；文件图片原始读取（`API-69`/`API-70`）于 2026-12-23 实现，依赖 client 的 `O-12`/`W-04` 与 `file-preview-images` 能力；预定义任务与触发器任务绑定（`API-71`–`API-87`）于 2026-12-24 实现、2026-12-26 模型修订；节点子代理观测代理（`API-88`/`API-89`）于 2026-12-27 实现，依赖 client 的 `O-13`/`O-14` 与 `subagent-observability` 能力；Dashboard 只读统计聚合 `API-90` 于 2026-12-29 实现；Skill 单文件导入 `SKP-16`（`POST /api/v1/skills/import`、`importSkillMarkdown`、`SkillImportResult`）于 2026-12-29 实现（版本 `0.6.12`）；Harness 可选代理配置（`HarnessProxyInput`/`HarnessProxyView`、`proxy` 字段、口令保留/清空语义与 504 代理错误 details）于 2026-12-31 实现，版本 `0.6.13`（`x-api-count=97`、98 operation、72 path、171 schema）；外部可续跑中断、续跑提示词与人工暂停/彻底终止（`RunInterruptKind`/`RunCancelRequest`/`RunResumeRequest`、`interruptKind`/`resumeCount`/`resumePrompt`、`/cancel` 可选 `mode` 与 409、`/resume` 可选 `prompt` 与 400）于 2027-01-01 实现，版本 `0.6.14`（`x-api-count=97`、98 operation、72 path、174 schema、`$ref` 991）。改契约后需重启服务并验证 `/openapi.yaml` 已含新 operation。

## 10 B1/B3 实现口径与剩余问题

- `SKP-05` 保留为独立只读资源 `GET /skill-categories`，便于外部客户端下拉直接消费。
- `API-28` 保持为独立 Skill 装配入口；`API-30` 提供一次保存职责范围、人设与 Skill 装配的聚合入口，领域内仍是单事务、单 `revision`。
- `SKP-15` 的保存结果只返回 `{id,revision,version,updatedAt}`；需要详情时再 `GET /skills/{id}`，不在保存路由里回读整包。
- `SKP-16` 的导入结果只返回 `{id,revision,name,slug,version,updatedAt}`（`SkillImportResult`）；需要详情时再 `GET /skills/{id}`，不覆盖已有 Skill、不自动加后缀；解析/建包不变量见 [`../skill/spec.md`](../skill/spec.md) §3.5。
- 错误体不新增顶层 `fieldErrors`，字段级错误仍放在 `details`：单字段为 `details.field` / `details.reason`，多字段为 `details.fieldErrors` 数组。
- 本仓库不配置 CORS；外部浏览器若跨源调用，由部署层同源代理或调用方处理，不在本仓库范围。
- Swagger UI 是开发者文档，不是产品 UI；`/docs` 与 `/openapi.yaml` 不改变“只提供 HTTP API、无 CLI/库/产品 UI”的边界。
