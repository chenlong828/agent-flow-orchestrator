---
layer: design
module: bundle
status: active
component: CMP-bundle
updated: 2026-12-27
---

# `CMP-bundle` 组件规格

> 范围：按一条工作流导出/导入其运行闭包（工作流图、节点绑定的专家、专家装配的 Skill）。只做包格式、映射与导入编排；不拥有业务表，不改变各领域组件的写规则。

## 1 主目标

把一条工作流及其闭包打成一个可迁移的 zip，并在目标环境按包重建资产：Skill → 专家 → 工作流。它是 bundle 格式与导入顺序的唯一 owner，也是唯一同时依赖 `workflow`、`expert`、`skill` 写契约的编排组件。

**不负责**：Skill 包结构校验与包写入（归 `CMP-skill`）、专家字段规则（归 `CMP-expert`）、工作流图校验与落库（归 `CMP-workflow`）、HTTP 协议与 multipart（归 `CMP-http-gateway`）、运行历史/产物、Harness/工具、覆盖或复用已有资产、失败回滚/导入任务表、UI。

## 2 拥有的数据

- 无表、无存储根、无缓存。
- 导出在内存中构建 zip，不落盘；导入从内存字节解析，不落盘。
- 业务数据所有权不变：`skill` / `expert` / `workflow` 仍由各自组件唯一写入。

## 3 公共契约

```ts
type BundleExportResult = {
  fileName: string;
  data: Uint8Array;
  bundleVersion: 1;
  workflowName: string;
};

type BundleCreatedSkill = {
  key: string;
  id: string;
  name: string;
  slug: string;
};

type BundleCreatedExpert = {
  key: string;
  id: string;
  name: string;
};

type BundleImportResult = {
  workflowId: string;
  workflowName: string;
  created: {
    skills: BundleCreatedSkill[];
    experts: BundleCreatedExpert[];
  };
  warnings: ValidationIssue[];
};

type WorkflowBundleService = {
  exportBundle(workflowId: string): Promise<BundleExportResult>;
  importBundle(data: Uint8Array, actor?: string): Promise<BundleImportResult>;
};
```

### 3.1 方法契约

| 方法 | 目的 | 输入 | 输出 | 错误 | 事务/并发 |
|---|---|---|---|---|---|
| `exportBundle` | 读取工作流闭包并生成 bundle zip | `workflowId` | `BundleExportResult` | `NotFoundError`、`MultiFieldValidationError`（图/专家）、`PackageUnavailableError` | 只读；不改变状态 |
| `importBundle` | 解析 zip、预检、顺序创建资产 | `Uint8Array`、`actor?` | `BundleImportResult` | `MultiFieldValidationError`（bundle/图）、`NameConflictError`、`PayloadTooLargeError` | 跨组件顺序写；失败不回滚 |

### 3.2 领域类型：bundle v1

```ts
type BundleManifest = {
  bundleVersion: 1;
  exportedAt: string;
  workflow: {
    name: string;
    type: string;
    description: string;
    graph: BundleGraph;
  };
  experts: BundleExpert[];
  skills: BundleSkill[];
};

type BundleGraph = {
  stages: Stage[];
  nodes: BundleNode[];
  edges: WorkflowEdge[];
  viewport?: Viewport;
};

type BundleNode = Omit<WorkflowNode, "expertId"> & {
  /** 包内专家键；confirm 必须为 null。 */
  expertKey: string | null;
};

type BundleExpert = {
  key: string;
  name: string;
  color: string;
  role: string;
  enabled: boolean;
  duty: string;
  persona: string[];
  /** 顺序即装配顺序；引用 BundleSkill.key。 */
  skillKeys: string[];
};

type BundleSkill = {
  key: string;
  name: string;
  slug: string;
  categoryCode: string;
  tags: string[];
  enabled: boolean;
  /** 固定为 skills/<key>.zip。 */
  package: string;
};
```

- `BundleGraph` 是 `WorkflowGraph` 把 `expertId` 换成 `expertKey` 的形态；不是 DSL v1，也不改变 DSL v1。
- key 为包内稳定键：专家 `e1…`，Skill `s1…`；按首次出现顺序分配，包内唯一。
- Skill 的 `description` 与 `version` 不在 manifest 中，统一以包内 `SKILL.md` 为准；manifest 只存 brief 中不在包内的字段。
- 包内不写源库 UUID、审计字段、`revision`。

### 3.3 限制

| 项 | 上限 | 说明 |
|---|---|---|
| bundle 字节 | 512 MiB | 请求内存缓冲安全上限；超出 413 |
| 专家 | 200 | 闭包去重后的数量 |
| Skill | 500 | 闭包去重后的数量 |
| zip 条目 | 1 + 500 | `manifest.json` + 每个 Skill 一个包 |

单 Skill 包的 100 MiB、100 文件等限制仍由 `CMP-skill` 校验，bundle 不重复定义。

## 4 依赖与边界

允许依赖：

- `workflow`：`exportDsl`、`validate`、`importDsl`；
- `expert`：`get`、`create`；
- `skill`：`getSummary`、`getPackage`、`listCategories`、`inspectPackage`、`importPackage`；
- `kernel`：错误类型、`ValidationIssue`；
- `fflate`：zip 读写。

禁止依赖：

- 任何 `store`、`Db`、`FileStore`、`Bun.sql`；
- `http-gateway`、`catalog` 的内部实现或 DTO；
- 直接读写 `skill` / `expert` / `workflow` 表或存储根；
- 在组件内拼 HTTP 响应、解析 multipart。

`CMP-workflow` / `CMP-expert` / `CMP-skill` 不感知 `CMP-bundle`，也不反向依赖。

## 5 领域不变量

- `bundleVersion` 固定 `1`；manifest 顶层与子对象未知字段拒绝。
- 图节点只认 `expertKey`；`confirm` 节点必须 `null`；阶段/节点/边 ID、布局、viewport 原样保留。
- 节点可选字段 `resetContextOnReentry` 随图透传（`BundleNode` 继承 `WorkflowNode`，缺省归一化为 `false`）；旧包缺字段按 `false` 导入，非布尔值或 `confirm` 节点为 `true` 被拒绝。
- 每个图引用的 `expertKey` 必须在 `experts` 中存在；每个 `skillKeys` 元素必须在 `skills` 中存在；每个 `skills[].package` 必须存在。
- 专家名称、Skill `name`/`slug` 在包内唯一（大小写不敏感）；导入目标库冲突时一律新建并加后缀，不修改已有资产。
- 导出保留专家 `enabled`、persona 顺序、duty、Skill `enabled`、tags、categoryCode、name、slug；同一 Skill 被多个专家引用只导出一次。
- 导入顺序固定 Skill → 专家 → 工作流；工作流创建前用 `workflow.validate` 复核映射后的图。
- 导入只新建，不更新；重复导入产生副本。
- 导入失败不回滚：已创建的资产保留，错误直接向上抛；调用方按列表清理。
- 导出不修改任何状态；导入中途不向外暴露半套数据（HTTP 只在完成后返回）。

## 6 导入顺序与失败语义

1. 解析 zip 与 manifest，做闭包、字段、key、分类与包结构预检；失败不写入。
2. 逐 Skill `importPackage`；冲突按名称/`slug` 加后缀重试，记录 `created`。
3. 逐专家 `create`；Skill ID 按包内顺序映射；冲突按名称加后缀重试，记录 `created`。
4. 图映射 `expertKey → expertId`，`workflow.validate`；有 errors 则直接返回 400，已创建资产保留。
5. `workflow.importDsl`；名称冲突加后缀重试；成功回读详情。
6. 任一写入步骤失败：不删除已创建资产，原错误直接向上抛。

限制：跨组件无共享事务；进程崩溃同样可能留下部分资产，v1 不引入导入任务表。

## 7 验证

```bash
bun test tests/components/bundle
bun test tests/components/http-gateway/workflow-bundle.test.ts
bunx tsc --noEmit
```

- 导出：闭包去重、顺序、启停、viewport、节点 `resetContextOnReentry`、原包字节、缺失包/缺失专家失败。
- 导入：空环境往返、节点 `resetContextOnReentry` 保留与旧包缺字段按 `false` 导入、共享 Skill、专家顺序、冲突后缀、重复导入、分类不存在、包损坏、未知字段、路径越界。
- 失败：图校验失败或创建中途失败时，原错误返回，已创建资产保留（不做回滚断言）。
- 架构：依赖白名单、无 store/Db/FileStore 导入。
- 契约：`API-59` / `API-60` 的 3 正 1 反已由 `TC-WFB-001`～`004` 覆盖。

## 8 预算与运行

- 预算上限：源码 + 规格 + 测试 ≤120k token；单任务装载 ≤250k。
- 单独验证命令：`bun test tests/components/bundle`。
- 当前状态：`active`（2026-12-08）：组件、HTTP 端点、OpenAPI 与测试已实现；`bun test` 全量通过。

## 9 与既有 DSL 的关系

- DSL v1 是“只换图”的轻量交换：`GET /workflows/{id}/dsl` / `POST /workflows/import`，节点用专家 UUID，缺失专家清空并 warning。
- bundle v1 是“换图 + 专家 + Skill 包”的整体迁移：节点用包内 `expertKey`，导入按包重建资产。
- 两者并存，互不替代；bundle 不改变 DSL v1 的字段、端点与错误语义。
