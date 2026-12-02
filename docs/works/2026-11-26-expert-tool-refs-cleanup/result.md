---
layer: works
module: expert
status: active
updated: 2026-11-26
procedure: 2026-11-26-expert-tool-refs-cleanup
level: P2
---

# 结果：专家工具与参考知识字段整体下线

## 1 结论

- 迁移 0016 已删除 `expert_tool`、`expert_ref` 表与 `expert.skill_order`、`verify_order`、`notes` 三列；执行前三列全空、两表 0 行，无数据丢失。
- 专家领域只保留 `name/color/role/enabled/persona/duty` 与有序 `skillIds`；`setTools`、`listExpertsUsingTool`、`toolCount`、`toolIds`、`refs`、`skillOrder`、`verifyOrder`、`notes` 已从类型、读写与投影中移除。
- HTTP：`PUT /experts/{id}/tools` 下线为 404；`POST/PATCH/PUT /experts` 不再接受旧字段（未知字段 400）。专家详情只剩共享字段 + `duty` + `skills` + `createdAt`。
- 工具侧保留 `usedByCount` 字段（恒为 0）与工具引用页（恒空），避免工具页跟着改契约；Skill 的引用专家仍正常返回。
- OpenAPI：48 个 path、65 个 operation、`x-api-count=64`、94 个 schema、610 个 `$ref`；`ExpertDetail`、`ExpertCreate/Update/AggregatePatch` 已去掉相关字段。

## 2 落点

| 内容 | 文件 |
|---|---|
| 迁移 | [`0016_drop_expert_tools_refs.sql`](../../../db/migrations/0016_drop_expert_tools_refs.sql) |
| 专家领域 | [`types.ts`](../../../src/components/expert/types.ts)、[`normalize.ts`](../../../src/components/expert/normalize.ts)、[`write.ts`](../../../src/components/expert/write.ts)、[`read.ts`](../../../src/components/expert/read.ts)、[`store.ts`](../../../src/components/expert/store.ts) |
| catalog | [`expert.ts`](../../../src/components/catalog/expert.ts)、[`tool.ts`](../../../src/components/catalog/tool.ts)、[`references.ts`](../../../src/components/catalog/references.ts)、[`types.ts`](../../../src/components/catalog/types.ts) |
| 网关与契约 | [`fields.ts`](../../../src/components/http-gateway/fields.ts)、[`dto.ts`](../../../src/components/http-gateway/dto.ts)、[`routes/expert.ts`](../../../src/components/http-gateway/routes/expert.ts)、[`openapi.yaml`](../../../src/components/http-gateway/openapi.yaml) |
| 规格与场景 | [`expert/spec.md`](../../design/components/expert/spec.md)、[`catalog/spec.md`](../../design/components/catalog/spec.md)、[`http-gateway/spec.md`](../../design/components/http-gateway/spec.md)、[`tool/spec.md`](../../design/components/tool/spec.md)、[`architecture.md`](../../design/architecture.md)、[专家定义与装配场景](../../design/scenarios/agent-capability-assets/expert-capability-definition-and-assembly/expert-definition-and-assembly-management/scenario.md) |

## 3 验证

```text
$ bun run db:migrate
迁移完成：applied=1 skipped=15
  + 0016_drop_expert_tools_refs.sql

$ bun run db:seed
种子完成：Skill 16、专家 17、流程 5；专家技能装配 65 条（不预置 Harness/工具）
```

迁移后数据库核对：

```json
{"leftoverTables":[],"leftoverColumns":[],"experts":18}
```

（18 个专家 = 17 个种子专家 + 1 个本地手工专家；内容未受影响。）

自动化门禁：

```text
$ bun run typecheck                  通过
$ bun test --max-concurrency=1       455 pass / 1 skip / 0 fail（456 tests）
```

开发实例（`start-dev` 监督进程，`127.0.0.1:3101`）：

```text
$ curl -s http://127.0.0.1:3101/healthz
{"status":"ok","database":"up"}
$ curl -s http://127.0.0.1:3101/openapi.yaml | grep -c 'ExpertToolSummary\|/experts/{id}/tools\|skillOrder'
0
$ GET /api/v1/experts/{id} 的字段
color,createdAt,duty,enabled,id,name,persona,refCount,revision,role,skillCount,skills,updatedAt
```

说明：本机 `3100` 是独立的 0.6.5 release 进程（工作目录不在本仓库），未由本次改动重启或替换；开发验证以 `3101` 为准。

## 4 未做 / 交付注意

- 未改 UI 仓库。其 `tools/import-experts.mjs`、`tools/demo-seed.mjs` 仍会提交 `skillOrder/verifyOrder/notes/refs/toolIds`，现在会被后端以未知字段 400 拒绝；需 UI 侧另行调整（不阻塞产品页面，产品页面已不提交这些字段）。
- 未替换 `3100` 的 release 进程：新构建发布前，release 继续使用自己的数据库与旧代码，不受本仓库开发库迁移影响。
- 历史归档件中的「五区」「expert_tool/expert_ref」表述保持原样。
