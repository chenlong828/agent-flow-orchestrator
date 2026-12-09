---
layer: works
module: bundle
status: closed
updated: 2026-12-08
---

# 工作流整体导出与导入 · 设计提案

## 1 目标与现状

把一条工作流及其运行闭包打成一个 zip，在另一个环境导入后得到等价、可直接运行的工作流：

```
workflow
  └── graph.nodes[].expertId  →  节点绑定的专家（去重）
        └── expert_skill       →  专家装配的 Skill（去重）
              └── packages/*.zip → Skill 包字节
```

可复用的部分：

- [`CMP-workflow`](../../design/components/workflow/spec.md) 的 `exportDsl` / `validate` / `importDsl`；
- [`CMP-expert`](../../design/components/expert/spec.md) 的 `get` / `create`；
- [`CMP-skill`](../../design/components/skill/spec.md) 的 `getSummary` / `getPackage` / `listCategories`。

缺口：

1. 现有 DSL v1 只交换图，专家以 UUID 表示，跨库不可用；没有资产闭包。
2. Skill 没有“按既有包导入”的写路径；`saveDraft` 新建固定 `v1.0` 并按 body 重新打包，无法保留版本。
3. 导出/导入跨三个领域且有写操作，按现有架构需要一个 L2 用例编排组件。
4. Skill 的 zip 是手写实现，bundle 不能直接复用；本工序统一换到 `fflate`。

## 2 已确认口径

| 问题 | 结论 |
|---|---|
| 范围 | 只做按工作流的整体包 |
| 组件 | 新增 `CMP-bundle`（L2 编排，无表） |
| Skill 导入 | 新增 `inspectPackage` / `importPackage`，保留包内版本与包字节 |
| 包内引用 | 包内键 `e1` / `s1`，不写源库 UUID |
| 冲突 | 一律新建；名称/`slug` 冲突加后缀；slug 冲突时按新 slug 重建包 |
| zip 实现 | 引入 `fflate`；Skill 包与 bundle 读写都换 |
| 失败 | 不回滚；直接返回原错误，已创建资产保留 |
| 端点 | `GET /workflows/{id}/bundle`、`POST /workflows/import-bundle` |
| 限额 | bundle 512 MiB、专家 200、Skill 500 |

## 3 方案选择

### 3.1 组件落点

| 候选 | 结论 | 理由与后果 |
|---|---|---|
| **新增 `CMP-bundle`（采用）** | L2 编排组件，只做格式、映射与顺序写 | 跨域写只发生在 L2，三个领域组件保持唯一写入口；代价是组件数 +1、新增依赖边 |
| 扩展现有 `CMP-workflow` | 否决 | workflow 要依赖 expert/skill 写服务，破坏依赖方向与数据单家 |
| 在 `http-gateway` 内编排 | 否决 | 网关开始承载业务规则，测试与复用变差 |
| 让 `catalog` 兼管写侧 | 否决 | catalog 从只读变读写，读模型边界破裂 |

### 3.2 Skill 写路径

| 候选 | 结论 | 理由与后果 |
|---|---|---|
| **新增 `inspectPackage` + `importPackage`（采用）** | 由 skill 校验并写入既有包，保留版本 | 包规则仍归 skill；代价是新写契约与测试，且“导入保留版本”与 `saveDraft` 的版本递增不同 |
| 复用 `saveDraft` | 否决 | 版本被重置为 `v1.0`，包被重建；还要先拆包逐文件上传 |
| bundle 直接写 skill 表/存储 | 否决 | 绕开校验与单写入口，后续 skill 规则变化会漏掉导入路径 |

### 3.3 zip 实现

| 候选 | 结论 | 理由与后果 |
|---|---|---|
| **引入 `fflate`，Skill 包读写一并重构（采用）** | MIT、纯 JS、体积小；同步 API 足够；支持逐条目压缩级别 | 消掉手写 zip 编解码；代价是新增一个运行时依赖，且要补 Skill 包回归测试 |
| 抽通用编解码到 `platform` | 否决 | 无新依赖，但要走一次重构，且仍是手写实现 |
| bundle 内复制一份 | 否决 | 两套行为容易分叉 |

重构边界：`fflate` 负责 zip 容器；**路径规则、`SKILL.md` 必填、文件数/大小限额、frontmatter 解析仍由 `CMP-skill` 负责**。不再自定义检查 data descriptor、声明大小或重复条目——这些交给库处理，属于可接受的放宽。

### 3.4 失败语义

- 导入按 Skill → 专家 → 工作流顺序写；任一步失败**直接返回原错误**。
- 不回滚、不补偿、不做导入任务表；已创建的资产保留，调用方按列表清理。
- 这是本机小规模文件与数据库读写，不按大数据导入/导出的范式设计。

## 4 组件与依赖

| 组件 | 一句话主目标 | 拥有的数据 | 依赖 |
|---|---|---|---|
| `CMP-bundle` | 把一条工作流及其专家/Skill 闭包打成一个 zip，并按包重建资产 | 无 | `workflow`（读/写）、`expert`（读/写）、`skill`（读/写）、`kernel`、`fflate` |

```
http-gateway
  └── bundle（新增：exportBundle / importBundle）

bundle
  ├── workflow   （exportDsl / validate / importDsl）
  ├── expert     （get / create）
  ├── skill      （getSummary / getPackage / listCategories / inspectPackage / importPackage）
  ├── kernel     （错误类型、ValidationIssue）
  └── fflate     （zip 读写）
```

禁止：`bundle` 导入任何 `store`、`Db`、`FileStore`、`http-gateway`；领域组件反向依赖 `bundle`。

## 5 契约 diff

### 5.1 新增 `CMP-bundle`

```ts
type BundleExportResult = {
  fileName: string;
  data: Uint8Array;
  bundleVersion: 1;
  workflowName: string;
};

type BundleCreatedSkill = { key: string; id: string; name: string; slug: string };
type BundleCreatedExpert = { key: string; id: string; name: string };

type BundleImportResult = {
  workflowId: string;
  workflowName: string;
  created: { skills: BundleCreatedSkill[]; experts: BundleCreatedExpert[] };
  warnings: ValidationIssue[];
};

type WorkflowBundleService = {
  exportBundle(workflowId: string): Promise<BundleExportResult>;
  importBundle(data: Uint8Array, actor?: string): Promise<BundleImportResult>;
};
```

完整规格见 [`CMP-bundle`](../../design/components/bundle/spec.md)。

### 5.2 `CMP-skill` 增量

```ts
type SkillPackageInfo = {
  slug: string;
  description: string;
  version: string;
  files: { path: string; size: number }[];
};

type ImportSkillPackage = {
  package: Uint8Array;
  name: string;
  /** 覆盖包内 slug；与包内不同则按新 slug 重建包。 */
  slug?: string;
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

type SkillImportService = {
  inspectPackage(data: Uint8Array): Promise<SkillPackageInfo>;
  importPackage(input: ImportSkillPackage, actor?: string | null): Promise<ImportSkillResult>;
};
```

- `inspectPackage` 只读校验，供导入预检。
- `importPackage` 在包内 slug 未变时原样存字节；slug 被改写时按原 version/body/description/attachments 重建包。
- 名称冲突仍抛 `NameConflictError`，`field` 区分 `name` / `slug`；bundle 据此加后缀重试。

### 5.3 复用而不改动的契约

- `CMP-workflow`：`exportDsl`、`validate`、`importDsl` 签名与语义不变；bundle 先把 `expertKey` 映射成新 UUID，再调用。
- `CMP-expert`：`get`、`create` 不变；`create` 已支持 `enabled` 与有序 `skillIds`。
- 现有 DSL v1 端点不动。

### 5.4 REST 端点

| ID（暂定） | 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|---|
| `API-59` | GET | `/api/v1/workflows/{id}/bundle` | 无 | 200 `application/zip` + `Content-Disposition` |
| `API-60` | POST | `/api/v1/workflows/import-bundle` | multipart，字段 `file` | 201 `{workflow, created, warnings}` + `Location` |

- 导出头：`Content-Type: application/zip`、`Content-Length`、`Content-Disposition: attachment`、`Cache-Control: no-cache`、`X-Content-Type-Options: nosniff`。
- 导入响应中的 `workflow` 由 `catalog.getWorkflow` 回读，形状与现有 `API-33` 一致。
- 不接受 `If-Match`；导入总是新建。
- 限额：bundle 512 MiB、专家 200、Skill 500；超出 413 `payload_too_large`。

### 5.5 错误映射

| 场景 | HTTP | code |
|---|---|---|
| zip/manifest/闭包/图校验失败 | 400 | `validation_error`（`details.issues`） |
| 分类不存在、包内容非法 | 400 | `validation_error` |
| 工作流不存在（导出） | 404 | `not_found` |
| 后缀用尽或并发抢占 | 409 | `name_conflict` |
| 超过大小/数量限制 | 413 | `payload_too_large` |
| 非 multipart | 415 | `unsupported_media_type` |
| Skill 包缺失/损坏（导出） | 500 | `package_unavailable` |

- 中途失败不改变错误码；已创建资产保留，不额外包装成 `import_failed`。

## 6 包格式 v1

```
workflow-bundle.zip
├── manifest.json
└── skills/
    ├── s1.zip
    └── s2.zip
```

`manifest.json`：

```json
{
  "bundleVersion": 1,
  "exportedAt": "2026-12-08T00:00:00.000Z",
  "workflow": {
    "name": "需求评审流程",
    "type": "研发",
    "description": "",
    "graph": {
      "stages": [{ "id": "st1", "name": "准备" }],
      "nodes": [
        { "id": "n1", "type": "start", "name": "开始", "stageId": "st1", "expertKey": "e1" },
        { "id": "n2", "type": "end", "name": "结束", "stageId": "st1", "expertKey": "e2" }
      ],
      "edges": [{ "id": "ed1", "from": "n1", "to": "n2", "kind": "seq" }],
      "viewport": { "x": 0, "y": 0, "zoom": 1 }
    }
  },
  "experts": [
    {
      "key": "e1",
      "name": "需求分析专家",
      "color": "#3B82F6",
      "role": "负责需求澄清与拆解",
      "enabled": true,
      "duty": "## 主要职责\n…",
      "persona": ["严谨", "先问后做"],
      "skillKeys": ["s1"]
    }
  ],
  "skills": [
    {
      "key": "s1",
      "name": "需求拆解",
      "slug": "requirement-breakdown",
      "categoryCode": "coding",
      "tags": ["需求"],
      "enabled": true,
      "package": "skills/s1.zip"
    }
  ]
}
```

规则：

- `bundleVersion` 固定 `1`；未知顶层/子对象字段拒绝。
- 图节点用 `expertKey: string | null`，**不出现 `expertId`**；`confirm` 节点必须为 `null`。阶段、节点、边 ID、布局、viewport 原样保留。
- `experts[].key` / `skills[].key` 为包内稳定键（`e1`、`s1`…），包内唯一；导入只认 key。
- `experts[].skillKeys` 顺序即装配顺序；同一个 Skill 可被多个专家引用，只导出一次。
- Skill 的 `description` 与 `version` 不从 manifest 读，统一以包内 `SKILL.md` 为准；manifest 只存 brief 中不在包内的字段。
- 包内条目只允许 `manifest.json` 与 `skills/<key>.zip`；路径必须是相对 POSIX 路径，拒绝绝对路径、`..`、反斜杠与控制字符。
- 原样保留：专家 `enabled`、persona 顺序、duty、Skill `enabled`、tags、categoryCode、name、slug。

## 7 导出流程

1. `workflow.exportDsl(id)` 取元数据与图；它已校验图、拓扑与专家存在性。
2. 收集节点上非空 `expertId`，去重，按节点出现顺序编号 `e1…`。
3. 对每个专家 `expert.get(id)`，取字段与有序 `skillIds`；跨专家按 Skill ID 去重，按首次出现顺序编号 `s1…`。
4. 对每个 Skill `skill.getSummary(id)` + `skill.getPackage(id)`；把包字节登记为 `skills/<key>.zip`。
5. 把图节点 `expertId` 换成 `expertKey`，组装 manifest。
6. `fflate.zipSync` 生成 `manifest.json` + 包字节；嵌套包用 `level: 0` 存储，避免二次压缩。
7. 失败：图/专家问题沿用 `exportDsl` 的错误；包缺失抛 `PackageUnavailableError`。

## 8 导入流程

### 8.1 预检（不写任何资产）

1. `fflate.unzipSync` 解包；拒绝 `manifest.json` 与 `skills/<key>.zip` 之外的条目，拒绝非法路径与超限大小。
2. 严格解析 manifest：`bundleVersion=1`、未知字段拒绝、key 唯一、专家名称唯一（大小写不敏感）、Skill `slug` 唯一、图引用的 `expertKey` 存在、专家 `skillKeys` 存在、`confirm` 节点无绑定。
3. 逐包 `skill.inspectPackage`：包结构、`SKILL.md`、frontmatter、限额；manifest 的 `slug` 与包内 `name` 一致。
4. `skill.listCategories()` 校验每个 `categoryCode` 存在。
5. 任一步失败 → 400，且不写任何资产。

### 8.2 顺序写入

1. 创建 Skill（包内顺序）：`skill.importPackage`；记录 `key → {id, name, slug}`。名称/slug 冲突按 §8.3 加后缀重试。
2. 创建专家（manifest 顺序）：`expert.create`，`skillIds` 按包内顺序映射；记录 `key → {id, name}`；名称冲突同样加后缀重试。
3. 映射图：`expertKey → expertId`（未绑定为 `null`），其余字段原样。
4. `workflow.validate(graph)`：只校验不写入；有 errors 则直接返回 400。
5. `workflow.importDsl({dslVersion:1, metadata, stages, nodes, edges, layout})`：名称冲突加后缀重试；成功后回读详情。
6. 合并 `importDsl` 的 warnings（如停用专家）与本次重命名 warning，返回 201。

> 图结构/拓扑校验只能在专家创建之后做，因为 `workflow.validate` 需要真实专家 UUID。此时若失败，已创建的 Skill/专家会保留（见 §8.4）。

### 8.3 冲突后缀

- 名称（工作流/专家/Skill 展示名）：`name` → `name (2)` … `name (99)`；按 80 字上限截断基础名。
- Skill `slug`：`slug` → `slug-2` … `slug-99`；按 64 字上限截断并去掉尾部 `-`，保持 kebab-case；按新 slug 重建包。
- 只对 `NameConflictError` 重试；其它错误立即失败。
- 成功响应的 `created` 列出最终名称与 slug；重命名通过 warning 报告。

### 8.4 失败语义

- 不回滚、不补偿、不做导入任务表。
- 任一写入步骤失败：直接抛出原错误；此前已创建的 Skill/专家保留。
- 调用方通过列表看到残留资产，按名称自行清理；重复导入仍按后缀新建。
- 进程崩溃同样可能留下部分资产；这是本机小规模导入可接受的限制。

## 9 安全与并发

- zip：只允许 `manifest.json` 与 `skills/<key>.zip`；拒绝绝对路径、`..`、反斜杠、控制字符；限制条目数、单条大小与总大小。
- manifest：严格字段校验；不接受源库 UUID、token、Harness/工具等闭包外数据。
- 导入只新建：重复导入产生副本，不做幂等键；并发导入各自创建，名称冲突靠唯一约束 + 后缀重试。
- 导出是只读，不改变任何状态；不缓存包字节。
- 包内不写 `createdAt`/`updatedAt`/`revision`/`createdBy`，避免把源库审计信息带入目标库。

## 10 验证计划

| 层 | 用例 |
|---|---|
| Skill 回归 | 草稿上传/保存/详情/文档/下载/种子；新包读写与旧包兼容；路径与限额拒绝 |
| 单元 | manifest 严格解析、key 分配、闭包校验、冲突后缀、图映射 |
| 组件 | 导出闭包（共享 Skill 去重、顺序、启停、版本）；导入空环境往返；重复导入后缀；分类不存在；包损坏 |
| HTTP | `API-59` 头与 zip 可解压；`API-60` 201 响应、415、413、400、409；OpenAPI 字段白名单 |
| 往返 | 导出 → 导入 → 再导出，manifest 除 `exportedAt` 外等价（key 由顺序决定，稳定） |
| 架构 | `bundle` 不导入 store/Db/FileStore/http-gateway；依赖边白名单 |
| 回归 | 现有 DSL v1 端点不变 |

计划测试 ID：`TC-WFB-001`（导出闭包）、`TC-WFB-002`（导入往返）、`TC-WFB-003`（冲突后缀与重复导入）、`TC-WFB-004`（非法包零写入）。

## 11 风险与待定

| 项 | 影响 | 处理 |
|---|---|---|
| 大包内存 | 导出/导入都把整包读入内存 | 512 MiB 上限；后续按需流式 |
| 失败残留 | 不回滚，已创建资产保留 | 已知并接受；调用方按列表清理 |
| Skill 版本语义 | `importPackage` 保留版本，不走 `nextVersion` | 在 skill 规格与测试中显式写明；导入后再次编辑才按 `saveDraft` 递增 |
| slug 后缀改名 | 冲突时 Skill 系统标识变化 | 响应列出最终 slug；由使用方决定是否接受 |
| fflate 依赖 | 新增运行时依赖 | 选 MIT、纯 JS、无原生依赖；锁定版本并过 `bun install` |
| Skill zip 行为放宽 | data descriptor 等旧实现拒绝的合法 zip 会被接受 | 在 skill 规格记录；路径/限额/`SKILL.md`/frontmatter 仍严格 |

## 12 确认状态

P1 口径已确认（2026-12-08）：组件、Skill 写路径、zip 库、包内引用、冲突、失败语义、端点与限额。确认记录以本提案与 [`brief.md`](brief.md) 为准；实现完成后更新组件规格、架构与场景状态。
