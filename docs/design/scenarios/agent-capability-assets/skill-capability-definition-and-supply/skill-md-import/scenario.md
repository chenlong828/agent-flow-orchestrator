---
layer: design
module: agent-capability-assets
status: verified
updated: 2026-12-29
flow: FLOW-SKL-IMPORT-001
scenario: SCN-0321
domain: 智能体能力资产
valueStream: Skill 能力定义与供给
title: Skill 单文件 Markdown 导入
entries:
  - component: CMP-http-gateway
    path: src/components/http-gateway/app.ts
    symbol: createHttpApp
  - component: CMP-skill
    path: src/components/skill/import.ts
    symbol: createSkillImportService
  - component: CMP-skill
    path: src/components/skill/package.ts
    symbol: parseSkillMarkdownImport
  - component: CMP-catalog
    path: src/components/catalog/index.ts
    symbol: createCatalog
docs:
  - path: docs/design/components/skill/spec.md
    heading: 3.2 方法契约
  - path: docs/design/components/skill/spec.md
    heading: "3.5 单文件 `SKILL.md` 导入"
  - path: docs/design/components/http-gateway/spec.md
    heading: 5.3 Skill
  - path: docs/design/components/skill/spec.md
    heading: 5 验证
tests:
  - role: R1
    id: TC-SKL-005
  - role: R2
    id: TC-SKL-006
  - role: R3
    id: TC-SKL-007
  - role: N1
    id: TC-SKL-008
externalRefs:
  - path: src/components/http-gateway/openapi.yaml
    anchor: importSkillMarkdown
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: listSkills
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: getSkill
    kind: openapi-operation
  - path: src/components/http-gateway/openapi.yaml
    anchor: downloadSkillPackage
    kind: openapi-operation
---

# Skill 单文件 Markdown 导入

## 1 场景与价值

管理端或脚本只需提供一份外部 `SKILL.md`（YAML frontmatter + Markdown 正文），经新增的 `POST /api/v1/skills/import`（`SKP-16`）即可创建一条新的 Skill 与仅含 `SKILL.md` 的规范包，不需要先建草稿或把元数据逐项重填。结果：Skills 库多出默认启用、`revision=1` 的新记录，详情/文档/下载立即可读；随后既有的草稿编辑保存可继续修改内容并推进版本，既有 zip 包导入、整体包导入与已存包读取语义不受影响。

单文件导入与 zip 整体包导入共享写包/入库/冲突/清理路径，但导入格式与宽容解析仅作用于导入路径：外部文件接受双引号或未加引号单行标量、BOM/CRLF 与缺省 `version`，入库仍重建为规范三键双引号 `SKILL.md`。未知 frontmatter 键按校验错误拒绝（跨项目开放问题记录在工作区根 `docs/plan/open-questions.md`，不在 OpenAPI 或本场景中改变默认口径）。

本场景只覆盖后端导入写路径与管理面回读；浏览器入口/弹窗/错误映射与导入后编辑闭环见 `af-ui` 的 `SCN-0042`。既有的草稿发布路径见 `SCN-0002`，读路径见 `SCN-0003`。

## 2 入口

入口与文档锚点以本文件 frontmatter 的 `entries`、`docs`、`externalRefs` 为准，索引由这些字段生成，不在正文重复路径。

- HTTP 入口：`CMP-http-gateway` 的 `createHttpApp`，承载 `POST /api/v1/skills/import`（非 POST 返回 404，`/skills/{uuid}` 既有路由语义不变）。
- 领域入口：`CMP-skill` 的 `createSkillImportService`（`inspectPackage` / `importPackage` / `importMarkdown`）与 `parseSkillMarkdownImport`（宽容解析，仅导入路径）。
- 读模型入口：`CMP-catalog` 的 `createCatalog`，用于导入后回读列表/详情/文档/下载验证。

## 3 运行序

流程定义：`FLOW-SKL-IMPORT-001`。

1. 接收请求：`POST /api/v1/skills/import`，`content-type: multipart/form-data`（否则 415 `unsupported_media_type`）；字段 `file`（单个 `File`）、必填 `categoryCode`、可选覆盖 `name`/`slug`/`description` 与可重复 `tags`；文件名与扩展名不参与校验，未列出的字段忽略（`enabled` 恒为 true，不接受客户端覆盖）；`file` 缺失/多个、multipart 不合法均为 400 `validation_error`（`details.field` 指向对应字段）。
2. 解析与校验：对原始文件字节执行空文件检查、`≤16384` 上限检查、严格 UTF-8 解码，再用 `parseSkillMarkdownImport` 宽容解析 frontmatter 与正文：接受 BOM/CRLF、`---` 闭合 frontmatter、空行忽略、`name : value` 键空白、双引号标量（既有转义）或未加引号单行标量（trim 字面值）、`version` 缺省 `v1.0`、空正文；拒绝未知/重复键、单引号、未闭合 frontmatter/双引号标量、无法解析行、缺 `name`/`description`、非法 `name`（kebab-case 1–64）、非法 `version`（`^v[0-9]+\.[0-9]+$`）、描述空或超 400、非 UTF-8 等（`details.field` 区分 `SKILL.md`/`frontmatter`/`name`/`description`/`version` 等）。生成前正文按契约去除开头连续换行与末尾换行。
3. 有效字段：非空白 `name`/`slug`/`description` 覆盖优先于 frontmatter，空白或缺失回落 frontmatter（展示名默认取 frontmatter `name`，系统标识默认取 frontmatter `name`）；覆盖 `name` 校验 1–80、覆盖 `slug` 校验 kebab-case 1–64、覆盖 `description` 校验 1–400；`categoryCode` 必填字符串且必须存在于 `skill_category`；`tags` 逐项 trim、保序去重（显式空白/非字符串报 400 field `tags`）；`version` 保留 frontmatter 值（缺省 `v1.0`）不接受覆盖；`enabled=true`、`revision=1`；`actor` 写入 `created_by`/`updated_by`。
4. 建包与入库：以有效 `slug` 作为包内 `SKILL.md` 的 `name`，用 `buildSkillPackage` 重建规范三键双引号 `SKILL.md` 与仅含该文件的 zip（无附件）；若生成字节超 16384 返回 422 `skill_md_too_large`（`details={limitBytes:16384,actualBytes}`）；写入 `packages/<uuid>.zip` 后单事务插入 `skill` 与有序 `skill_tag`；只新建，不覆盖、不自动加后缀。
5. 成功与回读：返回 `201`、`Location: /api/v1/skills/{id}` 与 6 键响应 `{id,revision,name,slug,version,updatedAt}`（无 `created`/`body`/`files`/`categoryCode`/`enabled`/`tags`）；`GET /api/v1/skills/{id}` 返回有效元数据、`enabled=true`、`revision=1`、`body` 与 `files:[{path:"SKILL.md",size,readOnly:true}]`；`GET /api/v1/skills/{id}/document` 返回规范三键双引号原文；`GET /api/v1/skills/{id}/download` 返回仅含 `SKILL.md` 的 zip；随后经既有 `POST /skill-drafts` → `POST /skill-drafts/{id}/save`（带 `If-Match: "1"`）可保存为 `v1.1`/`revision=2` 并保留 `slug`。

失败路径：

- 请求体非 multipart（含 JSON/无 Content-Type）→ 415 `unsupported_media_type`；multipart 解析失败 → 400 field `body`；缺/多 `file` → 400 field `file`；空文件 → 400 field `file`；文件字段/标签/分类/覆盖字段非字符串 → 400 `validation_error` field 对应字段。
- 原始文件或生成 `SKILL.md` 超过 16384 字节 → 422 `skill_md_too_large`（带 `limitBytes`/`actualBytes`）；非 UTF-8 → 400 field `SKILL.md`。
- frontmatter 缺失/未闭合、未知键/重复键/单引号/未闭合双引号、无法解析行、缺 `name`/`description` → 400 `validation_error` field `frontmatter`（缺/未闭合 frontmatter 为 field `SKILL.md`）；`name`/`slug`/`version`/`description` 非法 → 400 field 对应字段；分类缺失/空白/超 50/不存在 → 400 field `categoryCode`。
- 名称或系统标识冲突（大小写不敏感）→ 409 `name_conflict`（`message` 为 `名称 <name> 已存在` 或 `系统标识 <slug> 已存在`，`details={field:"name"|"slug",value}`）；已有 Skill 的名称/版本/包/描述/标签全部不变，不自动加后缀；修改覆盖字段后重试成功。
- 上述任何失败均不得留下新包或新数据库记录（服务级测试在失败前后对比 `store.list("packages")` 与 DB 行数）；数据库不可用返回 503、内部错误返回 500（既有网关映射）。
- 既有 `parseSkillMarkdown`/`readSkillPackage` 严格语义不变：同一未加引号/缺省 `version` 文件对严格解析仍抛 `ValidationError`；既有 zip `importPackage`、整体包导入与草稿保存回归通过。

## 4 不可变引用

外部客户端把后端 REST API 视为不可变契约。本场景通过 `externalRefs` 指向实际 OpenAPI 文档的 operation：

- `importSkillMarkdown`（`SKP-16`，`POST /api/v1/skills/import`）
- `listSkills`、`getSkill`、`downloadSkillPackage`（导入后回读与下载）

引用只记录 operationId，不复制请求/响应字段；OpenAPI 的破坏性变更必须走契约决策，不能静默改。字段/错误/解析规则以 `CMP-http-gateway` §5.3 与 `CMP-skill` §3.5 为准，本文件不另行定义。

## 5 测试映射

测试 ID 在测试标题中稳定存在，索引生成器会校验：

| 角色 | 测试 ID | 断言 |
|---|---|---|
| R1 | `TC-SKL-005` | 未加引号/缺省 `version` 等合法 `SKILL.md` 经 `POST /skills/import` 创建新 Skill：201 + `Location` + 6 键响应（无 `created`）；生成包仅含 `SKILL.md` 且可严格读取；详情/文档/下载可读；导入后经既有草稿保存为 `v1.1` 并保留 `slug` |
| R2 | `TC-SKL-006` | 覆盖字段 `name`/`slug`/`description` 非空白优先与空白回落、默认展示名、版本保留与缺省 `v1.0`、标签 trim/保序去重、分类缺失/不存在与标签空白/超长字段错误映射 |
| R3 | `TC-SKL-007` | 预置 Skill 后同 `name`/同 `slug` 导入返回 409 `name_conflict` 且 `details.field` 为 `name`/`slug`、已有 Skill 全字段与包不变；失败清理无孤儿包/记录；修改覆盖字段后重试成功 |
| N1 | `TC-SKL-008` | 415/400/422（原始与生成超限）/分类/非 POST 404 与 `/skills/{uuid}` 语义不变；缺/未闭合 frontmatter、非法标量/键、非法 `name`/`version`、描述超长等错误映射；既有 zip `importPackage` 与草稿保存回归 |

R3 的冲突反例与 N1 的错误/回归反例共同保证「只新增、不破坏已有资产」；组件级解析正反例、覆盖优先级与失败清理细项另见 `tests/components/skill/markdown-import.test.ts`（无 `TC-` 前缀），OpenAPI 版本/计数/`SKP-16` 契约见 `tests/components/http-gateway/{openapi,openapi-fields}.test.ts`。

## 6 覆盖边界

- 不覆盖浏览器入口/导入弹窗/错误展示/冲突重试交互与导入后界面编辑保存：由 `af-ui` 的 `SCN-0042` 与 `tests/shared/skill-import*.test.js` 覆盖；真实浏览器/真实服务跨层链路由 T5 按隔离环境复核。
- 不覆盖未知 frontmatter 扩展键（`license`/`metadata`/`allowed-tools` 等）：当前按工作区根 `docs/plan/open-questions.md` 记录的默认口径拒绝，后续兼容需另走契约确认并同步包契约/`af-client`/OpenAPI/测试。
- 不覆盖覆盖字段 `description` 的界面输入：API 支持该覆盖并已由 R2 验证，导入弹窗按产品口径不暴露；描述非法时界面展示可读错误。
- 不覆盖 zip 整体包导入的自动加后缀策略（见 `SCN-0104`），也不覆盖版本历史/回滚（当前不存在）、附件随 `SKILL.md` 单文件一并通过导入（当前不支持）、并发导入竞争（唯一约束保证冲突 409 且不覆盖）。
- 不覆盖真实文件上传的网络层/代理超限行为：请求体大小与 multipart 解析由 HTTP 测试覆盖，部署层 BFF/反向代理限制不在本场景范围。
