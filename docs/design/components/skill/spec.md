---
layer: design
module: skill
status: current
component: CMP-skill
updated: 2026-12-29
---

# `CMP-skill` 组件规格

## 1 主目标

维护 Skill 聚合的 brief、包指针与草稿生命周期：保存时生成 `SKILL.md` 与 zip，原子切换包指针；读接口提供 brief、详情、`SKILL.md` 原文与整包下载。另提供单个 `SKILL.md` 导入（`SkillImportService.importMarkdown`）：宽容解析外部 Markdown、校验并创建新 Skill 与仅含 `SKILL.md` 的规范包，不覆盖已有 Skill。它是 `skill`、`skill_tag`、`skill_draft` 及存储根下 `packages/`、`drafts/` 的唯一写入口。

Skill 有两种消费方式：

- **管理面**：`catalog` 组合的列表/详情，给管理界面做检索、编辑与导航；详情包含 `body` 与文件清单。
- **编排面**：`getDocument` 返回包内 `SKILL.md` 原文；`getPackage` 返回完整 zip。编排器直接按整篇载入，不读数据库正文。

**不负责**：专家装配、版本历史、权限/草稿所有权、病毒扫描、运行时执行、HTTP 路由、UI 实现。

## 2 拥有的数据

| 表/存储 | 关键字段/键 | 说明 |
|---|---|---|
| `skill_category` | `code`、`label`、`position` | 参考数据，种子只读，无写接口 |
| `skill` | `id`、`name`、`slug`、`category_code`、`description`、`package_key`、`version`、`enabled`、`revision`、审计字段 | 聚合根；`package_key` 非空唯一，指向当前 zip；`name` 是展示名，`slug` 是 DSH 技能名 |
| `skill_tag` | `skill_id`、`position`、`tag` | 有序，级联删除 |
| `skill_draft` | `id`、`skill_id`、`base_revision`、`base_version`、`expires_at`、`created_at`、`created_by`、`updated_by` | 草稿元数据；目录键为 `id` |
| `packages/` | `package_key` | 已保存 zip；唯一键，数据库提交前不切换 |
| `drafts/` | `<draft_id>/` | 草稿完整包副本；不进入数据库正文 |
| `tmp/` | 临时文件 | 打包/上传中间态；失败清理 |

不变量：

- `name`（展示名，可中文）与 `slug`（系统标识）各自大小写不敏感唯一；`category_code` 必须存在；`description` 1–400 字。
- `slug` 形如 kebab-case（`^[a-z0-9]+(-[a-z0-9]+)*$`，1–64 字）；新建缺省派生为 `skill-<uuid 尾 8 位>`，显式给出时以显式值为准，更新缺省沿用原值；改名会重建包并推进 `revision`。
- `version` 形如 `vX.Y`；新建 `v1.0`；更新 minor+1，`v1.9` → `v2.0`；客户端不可写。
- **zip 是内容唯一真相**；数据库只存 brief 与当前包指针，不存五章、踩坑、引用正文，不存文件内容。
- 包根必须且只能有 `SKILL.md`；只允许 `scripts/`、`references/` 及其子目录；空目录不写入包。
- `SKILL.md` frontmatter 只允许 `name`/`description`/`version` 三键；其中 `name` 是**系统标识 `slug`**（kebab-case），不是展示名；正文是 frontmatter 结束后的原始内容，读取时不 trim。
- `SKILL.md` 含 frontmatter ≤16384 UTF-8 字节；单文件未压缩 ≤20 MiB；文件数含 `SKILL.md` ≤100（附件 ≤99）；包总量未压缩 ≤100 MiB。
- 包内条目不接受目录条目、符号链接、绝对路径、`..`、反斜杠与控制字符；路径规则见契约 §9.3。
- 草稿是服务端完整包副本：已有 Skill 创建时复制当前包，包含只读 `SKILL.md`；新建草稿为空；`SKILL.md` 只能由保存生成，不能上传、改名或删除。
- 草稿 TTL 从创建起 24 小时，不滑动；过期但未清理返回 `draft_expired`，已清理返回 `not_found`。
- 收藏/保存不推进 revision；启停推进 revision 但不重建包；保存推进 revision/version 并消费草稿。
- 保存成功即删草稿；成功后重试 404，客户端刷新 Skill；未消费的并发保存按 revision 冲突，草稿保留。
- 不建版本历史；旧包删除失败交 GC 兜底。
- 删除 Skill 前调用 `ReferenceGuard`；有专家引用则抛 `ReferencedError`；通过后删 brief、当前包与草稿。
- 读列表不读 zip；详情只读 zip 中央目录与 `SKILL.md`，不读附件内容；文档与下载只读 zip。
- 停用 Skill 仍可读、可下载、可建草稿；启停不改变包与 `SKILL.md`。
- `importPackage` 保留包内 `version`（不走 `nextVersion`），`enabled` 随输入写入；包内 slug 未变时原样保存字节，slug 被改写时按原 version/body/description/attachments 重建包。
- `importPackage` 的名称/`slug` 冲突沿用 `NameConflictError`（`field` 区分 `name` / `slug`）；导入不修改已有 Skill。
- `importMarkdown` 仅新建 Skill：宽容解析仅用于导入路径（`parseSkillMarkdownImport`），接受 UTF-8/BOM/CRLF、双引号或未加引号单行标量、空行忽略与 `version` 缺省 `v1.0`；未知或重复 frontmatter 键、单引号标量、未闭合 frontmatter/双引号标量、缺 `name`/`description`、非法 `slug`（kebab-case 1–64）/`version`（`vX.Y`）、空或超 400 描述、非 UTF-8、空文件均明确拒绝；既有 `parseSkillMarkdown`/`readSkillPackage` 对已存包与 zip 导入的严格语义不变。
- `importMarkdown` 的原始字节与生成 `SKILL.md` 均 ≤16384 字节（超限 `SkillMdTooLargeError`）；正文允许为空；生成包始终为规范三键双引号 `SKILL.md`（`name` 取有效 `slug`）且仅含 `SKILL.md`，不携带附件。
- `importMarkdown` 有效字段：`categoryCode` 必填且必须存在于 `skill_category`；非空白覆盖 `name`/`slug`/`description` 优先，否则回落 frontmatter（展示名默认取 frontmatter `name`，系统标识默认取 frontmatter `name`）；`tags` 逐项 trim、保序去重；`version` 保留/缺省且不接受覆盖；`enabled=true`、`revision=1`；`actor` 写入审计字段。
- `importMarkdown` 名称/系统标识冲突沿用 `NameConflictError`（`field` 区分 `name`/`slug`），不覆盖已有 Skill、不自动加后缀；参数/解析/分类/建包/落库失败均清理新包且不留下孤儿记录；与 zip `importPackage` 互不影响。
- 数据结构由单基线 `0001_baseline.sql` 落成；`skill.slug` 已在基线内，不再有增量迁移。

## 3 公共契约

```ts
type SkillDraftService = {
  createDraft(skillId: string | null, actor?: string | null): Promise<SkillDraft>;
  getDraft(id: string): Promise<SkillDraft>;
  uploadDraftFile(id: string, path: string, data: FileData): Promise<DraftFileResult>;
  renameDraftFile(id: string, path: string, newPath: string): Promise<DraftFileResult>;
  deleteDraftFile(id: string, path: string): Promise<void>;
  cancelDraft(id: string): Promise<void>;
  saveDraft(
    id: string,
    baseRevision: number | null,
    input: SaveSkill,
    actor?: string | null,
  ): Promise<SaveSkillResult>;
  setEnabled(
    id: string,
    revision: number,
    enabled: boolean,
    actor?: string | null,
  ): Promise<{ id: string; revision: number }>;
  delete(id: string, revision: number): Promise<void>;
  gc(graceMs?: number): Promise<{ packages: number; drafts: number }>;
};

type SkillImportService = {
  inspectPackage(data: Uint8Array): Promise<SkillPackageInfo>;
  importPackage(input: ImportSkillPackage, actor?: string | null): Promise<ImportSkillResult>;
  importMarkdown(
    input: ImportSkillMarkdown,
    actor?: string | null,
  ): Promise<ImportSkillMarkdownResult>;
};

type SkillRead = {
  list(query: SkillQuery): Promise<Page<SkillSummary>>;
  get(id: string): Promise<SkillDetail>;
  getSummary(id: string): Promise<SkillSummary>;
  getSummaries(ids: string[]): Promise<SkillSummary[]>;
  getDocument(id: string): Promise<SkillDocument>;
  getPackage(id: string): Promise<SkillPackage>;
  listCategories(): Promise<SkillCategory[]>;
};
```

- 输入/输出使用领域字段；不出现 HTTP DTO、SQL 列名、multipart 字段名。
- `saveDraft` 的新建草稿传 `baseRevision=null`；已有草稿必须传草稿的 `baseRevision`，缺省抛 `PreconditionRequiredError`；新建草稿传非 null 抛 `ValidationError`；服务端同时校验当前 `skill.revision`。
- `setEnabled` / `delete` 以 `revision` 做乐观锁；`saveDraft` 以草稿 `baseRevision` + 当前 `revision` 做闸门。
- `delete` 先 `ReferenceGuard.check("skill", id)`；有引用不删除。
- `getDocument` / `getPackage` 读取当前包；包缺失或损坏抛 `PackageUnavailableError`，不回落 brief。

### 3.1 领域类型

```ts
type SkillSummary = {
  id: string;
  name: string;
  categoryCode: string;
  description: string;
  version: string;
  enabled: boolean;
  tags: string[];
  revision: number;
  updatedAt: string;
};

type SkillFile = {
  path: string;              // 相对包根，POSIX 分隔符
  size: number;              // 未压缩字节数
  readOnly: boolean;
};

type SkillSummary = {
  id: string;
  name: string;              // 展示名
  slug: string;              // DSH 技能名（kebab-case）
  categoryCode: string;
  description: string;
  version: string;
  enabled: boolean;
  tags: string[];
  revision: number;
  updatedAt: string;
};

type SkillDetail = SkillSummary & {
  body: string;              // SKILL.md 去掉 frontmatter 后的正文
  files: SkillFile[];        // 含 SKILL.md；SKILL.md 首项
  createdAt: string;
};

type SkillDraft = {
  id: string;                    // UUID；bearer capability
  skillId: string | null;        // 新建为 null
  baseRevision: number | null;   // 新建为 null
  baseVersion: string | null;    // 新建为 null
  expiresAt: string;             // ISO-8601
  createdAt: string;
  files: SkillFile[];            // 已有 Skill 含只读 SKILL.md；新建为空
};

type DraftFile = SkillFile;

type DraftFileResult = {
  file: DraftFile;
  files: DraftFile[];
};

type SkillDocument = {
  markdown: string;              // 包内 SKILL.md 原文
  revision: number;
};

type SkillPackage = {
  stream: ReadableStream<Uint8Array>;
  size: number;                  // zip 文件字节数；下载用 content-length
  filename: string;              // <name>-<version>.zip，已清洗
  revision: number;
};

type SaveSkill = {
  name: string;                  // 展示名
  slug?: string;                 // 系统标识；缺省新建派生 skill-<id8>，更新沿用原值
  categoryCode: string;
  description: string;
  tags?: string[];
  body: string;                  // 可为空
};

type SaveSkillResult = {
  id: string;
  revision: number;
  version: string;
  updatedAt: string;
  created: boolean;              // 仅供传输层选择 201/200；不进入 REST 响应
};

type CreateDraft = {
  skillId?: string | null;
};

type SkillCategory = {
  code: string;
  label: string;
  position: number;
};

type SkillPackageFileInfo = {
  path: string;
  size: number;
};

type SkillPackageInfo = {
  slug: string;              // 包内 SKILL.md 的 name
  description: string;
  version: string;
  files: SkillPackageFileInfo[];
};

type ImportSkillPackage = {
  package: Uint8Array;       // 原 zip 字节
  name: string;              // 展示名
  slug?: string;             // 覆盖包内 slug；不同则按新 slug 重建包
  categoryCode: string;
  tags?: string[];
  enabled?: boolean;
};

type ImportSkillResult = {
  id: string;
  revision: number;
  name: string;
  slug: string;
  version: string;
};

type ImportSkillMarkdown = {
  markdown: Uint8Array;      // 单个 SKILL.md 原始字节；服务端校验空/≤16384/UTF-8
  categoryCode: string;      // 必填，存在且 1–50
  name?: string;             // 展示名覆盖；空白回落 frontmatter name
  slug?: string;             // 系统标识覆盖；空白回落 frontmatter name
  description?: string;      // 描述覆盖；空白回落 frontmatter description
  tags?: string[];           // 有序标签；trim/保序去重；缺省 []
};

type ImportSkillMarkdownResult = {
  id: string;
  revision: number;          // 恒为 1
  name: string;
  slug: string;
  version: string;
  updatedAt: string;         // ISO-8601 UTC
};

type SkillQuery = {
  q?: string;
  category?: string;
  tag?: string;
  enabled?: boolean;
  page: PageQuery;
  sort?: "name" | "-name" | "updatedAt" | "-updatedAt" | "version" | "-version";
};
```

`SkillDetail` 的 `name`、`slug`、`description`、`version` 全部来自库内行；只有 `body` 与 `files` 来自包内 `SKILL.md`。`SkillSummary` 由列表从库内行读取，不读 zip。`SkillDetail.files` 在已保存状态全部 `readOnly: true`；`SkillDraft.files` 中 `SKILL.md` 为 `true`，附件为 `false`。

`SkillPackage.size` 是包文件字节数，用于下载 `content-length`；`getPackage` 不把整包读入业务内存，返回存储流。`FileData` 来自 `kernel`：`Uint8Array | ReadableStream<Uint8Array>`。

### 3.2 方法契约

| 方法 | 目的 | 输入 | 输出 | 错误 | 事务/并发 |
|---|---|---|---|---|---|
| `createDraft` | 建空草稿或复制当前包 | `CreateDraft` | `SkillDraft` | `NotFoundError`、`PackageUnavailableError`、`ValidationError` | 先建草稿记录；复制失败清理记录/目录 |
| `getDraft` | 读草稿清单 | `id` | `SkillDraft` | `NotFoundError`、`DraftExpiredError` | 读；不返回正文 |
| `uploadDraftFile` | 上传/覆盖附件 | `id`、`path`、`FileData` | `DraftFileResult` | `NotFoundError`、`DraftExpiredError`、`ValidationError`、`PayloadTooLargeError` | 单文件写入；同路径覆盖；TTL 不变 |
| `renameDraftFile` | 附件改名/跨目录 | `id`、`path`、`newPath` | `DraftFileResult` | `NotFoundError`、`DraftExpiredError`、`FileConflictError`、`ValidationError` | 目标必须不存在；`SKILL.md` 保留 |
| `deleteDraftFile` | 删除附件 | `id`、`path` | `void` | `NotFoundError`、`DraftExpiredError`、`ValidationError` | 只删附件；不推进 revision |
| `cancelDraft` | 取消草稿 | `id` | `void` | `NotFoundError` | 删记录/目录；过期按 204 清理 |
| `saveDraft` | 生成包并保存 | `id`、`baseRevision`、`SaveSkill` | `SaveSkillResult` | `ValidationError`、`PreconditionRequiredError`、`NotFoundError`、`DraftExpiredError`、`RevisionConflictError`、`NameConflictError`、`PayloadTooLargeError`、`SkillMdTooLargeError`、`PackageUnavailableError`、`DatabaseUnavailableError` | 生成包 → fsync → 单事务切指针 → 删草稿；失败保留草稿 |
| `setEnabled` | 启停 | `id`、`revision`、`enabled` | `{ id, revision }` | `NotFoundError`、`RevisionConflictError` | 单行更新；不重建包 |
| `delete` | 删除 Skill | `id`、`revision` | `void` | `NotFoundError`、`RevisionConflictError`、`ReferencedError` | 先引用检查；删 brief/包/草稿 |
| `list` | 列表查询 | `SkillQuery` | `Page<SkillSummary>` | `ValidationError` | 读 brief，不读 zip |
| `get` | 详情 | `id` | `SkillDetail` | `NotFoundError`、`PackageUnavailableError` | 读中央目录 + `SKILL.md`；不读附件 |
| `getSummary` | 摘要，供 catalog 使用 | `id` | `SkillSummary` | `NotFoundError` | 读 brief |
| `getSummaries` | 批量摘要，供列表投影使用 | `ids` | `SkillSummary[]` | `NotFoundError`（按输入顺序第一个缺失 id） | 一条 `where id = any($1)` + 一条标签批量查询；返回与输入等长、顺序一致，未知 id 不静默跳过 |
| `getDocument` | `SKILL.md` 原文 | `id` | `SkillDocument` | `NotFoundError`、`PackageUnavailableError` | 读 zip；不缓存、不落库 |
| `getPackage` | 整包下载 | `id` | `SkillPackage` | `NotFoundError`、`PackageUnavailableError` | 读取并校验当前包；返回字节 |
| `listCategories` | 分类参考数据 | 无 | `SkillCategory[]` | 无 | 读 |
| `inspectPackage` | 校验既有包并返回元数据 | `Uint8Array` | `SkillPackageInfo` | `ValidationError`、`PayloadTooLargeError`、`SkillMdTooLargeError` | 只读，不落库 |
| `importPackage` | 按既有包新建 Skill | `ImportSkillPackage`、`actor?` | `ImportSkillResult` | `ValidationError`、`NameConflictError`、`PayloadTooLargeError`、`SkillMdTooLargeError` | 单事务插入 brief 与标签；先写包，失败清理新包 |
| `importMarkdown` | 按单个 `SKILL.md` 新建 Skill | `ImportSkillMarkdown`、`actor?` | `ImportSkillMarkdownResult` | `ValidationError`、`NameConflictError`、`SkillMdTooLargeError`、`DatabaseUnavailableError` | 校验/分类/建包后先写仅含 `SKILL.md` 的包，单事务插入 brief 与标签；失败清理新包 |

`saveDraft` 的失败边界：

- 元数据校验、名称冲突、revision 冲突、`SKILL.md` 超限、文件/总量超限、打包失败 → 草稿保留，旧包与 brief 不变。
- 新包写入成功但数据库失败 → 删除新包，旧包与 brief 不变，抛数据库错误；不产生半切换。
- 新包写入、fsync、数据库提交成功后才删草稿；删除草稿目录失败交 GC，不影响保存结果。
- 旧包删除失败交 GC；GC 只删非当前指针且超过 grace period 的包。

### 3.3 编排面制品供给

Skill 包对编排面的供给有两种既有形态（`getDocument`、`getPackage`）；执行面需要**不可变包身份**，因此另有 `SkillPackageSource` 端口（定义见 [`CMP-kernel` §3.6](../kernel/spec.md)），由本组件实现、组合根注入 `CMP-scheduler` 与 `CMP-http-gateway`。

```ts
type SkillPackageSource = {
  currentForSkill(skillId: string): Promise<SkillPackageRef>;
  describe(packageId: string): Promise<SkillPackageRef | null>;
  open(packageId: string): Promise<{ ref: SkillPackageRef; stream: ReadableStream<Uint8Array> }>;
};
```

- `packageId` 形如 `<skillId>.<revision>`，由当前包指针派生；同一 `packageId` 对应的 zip 字节不变。
- `digest` 是 zip 字节的 sha256，`etag` 为 `"sha256-<hex>"`（带引号），二者都由包字节派生，不由调用方拼装；`sizeBytes` 是 zip 文件字节数。
- 保存新版本会推进 `revision` 并切换包指针，旧 `packageId` 随即失效（当前不保留历史包）：`describe` 返回 `null`，`P-03` 按 `404 package_not_found` 处理；`open` 只对仍有效的 `packageId` 提供字节。任务进行中遇到 Skill 升级请按 [`executor-http-v3`](../../contracts/executor-http-v3.md) §4.3 处理，不在任务内改写技能集。
- 包缺失/损坏（zip 不可读、`SKILL.md` 无效）→ `open` 抛 `PackageUnavailableError`（映射 `500 package_unavailable`），不返回部分字节。
- 端口不暴露 HTTP 语义；条件请求与 304 判定在 `CMP-http-gateway` 完成。

**实现状态**：`SkillPackageSource` 与 `packageId`/`digest`/`etag` 口径已实现（2026-11-11）：`skill` 表增 `package_digest`、`package_size`，保存与种子写入时计算摘要；直接改基线、不做数据迁移。现有 `getDocument`/`getPackage` 契约不变。

### 3.4 系统标识只读端口

专家装配入口需要断言同一专家内 Skill 的 `slug` 不重复；该查询由本组件实现，通过 kernel 的 `SkillSlugReader` 端口（定义见 [`CMP-kernel` §3.3](../kernel/spec.md)）注入 `CMP-expert`，不跨组件读 `skill` 表。

```ts
type SkillSlugReader = {
  slugsFor(skillIds: string[]): Promise<Record<string, string>>;
};
```

- 只返回 `id → slug`；未知 id 不出现，存在性仍由专家装配的外键判定。
- 空输入返回空对象，不查库。
- 不返回展示名、描述、包内容或启停状态；不承担装配规则，判重由 `CMP-expert` 负责。

### 3.5 单文件 `SKILL.md` 导入

`SkillImportService.importMarkdown(input, actor?)` 面向单个 `SKILL.md` 原始字节创建新 Skill；不修改/不覆盖已有 Skill、不自动加后缀。

- **解析边界**：仅导入路径使用 `parseSkillMarkdownImport(markdown: string): ParsedSkillMarkdown`（`package.ts` 导出），先按原始字节校验空（`ValidationError("file","文件不能为空")`）与 >16384（`SkillMdTooLargeError`），再做严格 UTF-8 解码（失败 `ValidationError("SKILL.md","必须是 UTF-8")`）。解析接受首个 BOM、CRLF/CR 归一、首行 `---` 与闭合行、空行忽略、双引号标量（沿用既有转义 `\\ \" \r \n`）或未加引号单行标量（trim 后按字面）、`name : value` 键空白、`version` 缺省 `v1.0`；拒绝未知/重复键、单引号、未闭合 frontmatter/双引号标量、无法解析行、缺 `name`/`description`、`name` 非 kebab-case（1–64）、`description` trim 后非 1–400、显式非法 `version`（须 `^v[0-9]+\.[0-9]+$`）；正文去除闭合行后开头连续换行与末尾换行，允许为空。既有 `parseSkillMarkdown`（已存包/文档读取）与 `readSkillPackage`（zip 导入/读取）严格语义不变。
- **有效字段与入库**：非空白 `name.trim()`/`slug.trim()`/`description.trim()` 覆盖优先，否则回落 frontmatter（展示名与系统标识默认取 frontmatter `name`；`slug` 仍须 kebab-case 1–64，展示名 1–80，描述 1–400）；`categoryCode` 必须为字符串、trim 后 1–50 且存在于 `skill_category`；`tags` 逐项 trim、保序去重、显式空白项报错；`version` 保留 frontmatter 值（缺省 `v1.0`）且不接受覆盖；`enabled=true`、`revision=1`；`actor` 沿用 `requestActor ?? deps.actor` 写入审计字段。
- **生成与清理**：以有效 `slug` 作为包内 `SKILL.md` 的 `name`，按规范三键双引号重建 `SKILL.md`，仅含该文件（无附件）；生成字节 >16384 抛 `SkillMdTooLargeError`；写包与单事务插入 `skill`/`skill_tag` 复用既有持久化步骤（与 zip `importPackage` 共用），事务/唯一约束失败清除新包并映射 `NameConflictError`（`details.field=slug|name`），不留孤儿包/记录。
- **错误语义**：领域层错误类型/消息与 `CMP-http-gateway` §5.3 的 `SKP-16` 错误表一致；`ValidationError` 的 `field` 用于区分 `file`/`SKILL.md`/`frontmatter`/`name`/`slug`/`description`/`version`/`categoryCode`/`tags`。HTTP 传输（multipart 字段、415/404、字段字符串校验）由 `CMP-http-gateway` 负责，本组件不解析 multipart。

## 4 依赖与边界

- 允许：`platform` 的 `Db` 与 `FileStore` 实现；`kernel` 的 `Clock`、`IdGenerator`、`ReferenceGuard`、`SkillSlugReader`、`FileData`/`FileStore` 端口与错误类型；`fflate` 的 zip 编解码。
- zip 容器由 `fflate` 处理；包路径、`SKILL.md`、frontmatter、文件数/大小与分类规则仍由本组件校验。
- `importMarkdown` 复用 `normalizeSave`/`ensureCategory`/`buildSkillPackage` 与内部 `persistSkill`（与 zip `importPackage` 共用写包/入库/失败清理），不引入新依赖或 DB 迁移。
- 禁止：导入 `expert` 组件的 store/service；直接读 `expert_skill` 表；直接使用 Bun 文件 API；在组件内拼 HTTP 响应；解析 multipart。
- `skill_category` 只读；种子写入，Skill 服务不提供分类 CRUD。
- 存储键由本组件按 `packages/<package_key>`、`drafts/<draft_id>/...` 生成；`FileStore` 只接受相对键，拒绝绝对路径与 `..`。
- `SkillRead` 供 `catalog` 组合；不把领域实体直接暴露给 HTTP。
- 不维护正文/文件的第二真相：保存时从草稿包生成新包，读时从当前包读取。

## 5 验证

- 规则：名称唯一、分类存在、描述 1–400、版本进位、标签去重、`SKILL.md` 16 KiB、文件数/大小/路径限额。
- 导入：`inspectPackage` 元数据与文件清单；`importPackage` 保留版本与启停、slug 覆盖时重建包、名称/分类冲突、原包字节可下载。
- 单个 `SKILL.md` 导入：`parseSkillMarkdownImport` 宽容解析正反例（双引号/未加引号/缺省 version/BOM/CRLF/空正文/未知键/重复键/单引号/非法 slug/version/描述超长等）与严格 `parseSkillMarkdown`/`readSkillPackage` 保护；`importMarkdown` 覆盖优先级、默认展示名、版本保留/缺省、标签去重、分类校验、`enabled`/`revision`、仅含 `SKILL.md` 包、digest/size、冲突 409 与失败清理无孤儿；HTTP/OpenAPI `SKP-16` 断言见 `TC-SKL-005`–`TC-SKL-008` 与 `tests/components/skill/markdown-import.test.ts`。
- 构建：`SKILL.md` frontmatter 三键（`name` 取 `slug`）、正文归一化、最终一个换行；zip 根只有 `SKILL.md`，附件在 `scripts/`/`references/`，无目录条目/符号链接。
- 草稿：新建空草稿、已有 Skill 复制完整包、附件上传/覆盖/改名/删除、`SKILL.md` 保留、TTL 过期、取消、多个草稿并存。
- 保存：新建/更新、版本、`If-Match`/baseRevision、名称冲突、并发保存、成功后草稿 404、失败保留草稿、数据库失败清理新包。
- 读：列表不读 zip；详情 `body` 与 `files` 顺序；文档与 `SKILL.md` 逐字一致；下载 zip 可解压、文件名合规；停用可读；`getSummaries` 多 id 返回顺序与标签、未知 id 抛 `NotFoundError`。
- 持久化：原子写、fsync、包指针切换、旧包/草稿清理、GC 对账；包缺失/损坏返回 `package_unavailable`。
- 删除：引用保护、包/草稿清理、GC。
- 重建：`0001_baseline.sql` + `0002_run_hidden.sql` + `0003_workspace.sql` 后 22 张业务表、3 个迁移；种子 12 个 Skill 各有合法包与 23 条专家装配边。
- 契约：对应 REST 端点 3 正 1 反在 `http-gateway` 规格中列明。
- 制品供给（设计已定、未实现）：`packageId` 不可变、`digest`/`etag` 由字节派生、旧版本 404、包损坏 500；与 `CMP-scheduler` 的冻结口径一致。
- 系统标识读取：按 id 返回 `id → slug`；未知 id 不出现；空输入返回空对象。

## 6 预算与运行

- 预算上限：源码 + 规格 + 测试 ≤120k token；当前规格约 28 KB。
- 单独验证命令：`bun test tests/components/skill`。
- 当前状态：`current`；契约 v1 已由 T-SKP-08～T-SKP-15 实现，历史验证记录见 [工序 result.md](../../../history/works/2026-10-28-skill-package/result.md)（归档件，仅作追溯）；更早实现见 [`result.md`](../../../history/works/2026-10-24-db-backend-infra/result.md)（归档件，仅作追溯）。
- 2026-12-08：zip 编解码改为 `fflate`；新增 `inspectPackage` / `importPackage` 供工作流整体包导入，验证见 [`2026-12-08-workflow-bundle/result.md`](../../../works/2026-12-08-workflow-bundle/result.md)。
- 2026-12-29：新增单个 `SKILL.md` 导入 `parseSkillMarkdownImport`（`package.ts`）与 `SkillImportService.importMarkdown`（`import.ts`，复用 `persistSkill`）；HTTP 端点 `POST /api/v1/skills/import`（`SKP-16`）与场景 `SCN-0321` 覆盖 `TC-SKL-005`–`TC-SKL-008`，组件单测见 `tests/components/skill/markdown-import.test.ts`；既有 zip `importPackage`/草稿/读取语义不变。

## 7 B1 实现口径

- `skill_category` 固定为 `coding/retrieval/review/testing` 四个代码与中文标签。
- 种子重建 12 个 Skill：保留名称、描述、分类、标签、版本、启停与 23 条专家装配边；每个 Skill 生成合法 zip 与 `package_key`。
- 种子与保存共用同一个 `SKILL.md` 生成与打包函数，避免两种格式。
- 种子可重复执行：同名 Skill 更新包指针，旧包交 GC；不写旧子表。
- 不建版本历史；不提供单文件读取、草稿包预览、附件内联显示。
- 当前开发库是演示数据；重建直接 drop/recreate，不做升级迁移、不回填。

## 8 `SKILL.md` 与包结构

`getDocument` 返回包内 `SKILL.md` 原文；`get` 返回去掉 frontmatter 后的 `body`；两者都来自同一 zip。

```markdown
---
name: "调用链分析"
description: "基于 Call Trace 定位符号引用链，圈定影响面"
version: "v1.0"
---
## 适用场景
...
```

- frontmatter 只允许 `name`、`description`、`version` 三键，值为 YAML 双引号标量；由服务端生成，客户端不能直接写 `SKILL.md`。外部单文件导入仅在导入解析路径使用宽容解析 `parseSkillMarkdownImport`，入库仍由服务端重建为上述规范三键双引号 `SKILL.md`（`name` 取有效 `slug`）；已存包读取继续走严格 `parseSkillMarkdown`/`readSkillPackage`。
- 正文是 frontmatter 结束后的剩余字节；保存时换行统一为 `\n`，生成后保证文件以且仅以一个 `\n` 结尾。
- 保存时按 `slug`/`description`/`version` 生成 frontmatter；`description` 来自 brief，`version` 由服务端计算。
- 下载文件名使用 `slug`（`<slug>-<version>.zip`），避免中文名在 `Content-Disposition` 里被额外编码。
- 包内 `SKILL.md` 首项；附件按 `scripts/`、`references/` 存放；空目录不写入包；不写目录条目。
- 下载文件名为 `<name>-<version>.zip`，与包内路径无关；文件名清洗引号、CRLF、路径分隔符。
