---
layer: works
module: expert
status: active
updated: 2026-11-26
procedure: 2026-11-26-expert-tool-refs-cleanup
level: P2
---

# 评审：专家工具与参考知识字段整体下线

## 1 改动级别

P2：破坏性契约变更（删除专家 DTO 字段与 `PUT /experts/{id}/tools` 端点）、数据库对象删除（两表三列，不可回滚）、跨组件改动（expert / catalog / http-gateway / 工具引用语义 / 场景）。不触碰模块切分与依赖方向。

## 2 四档裁决

### Blocker（0）

无。删表删列前已核对：两表 0 行、三列全空、无视图/索引/外部外键依赖；迁移与 seed 均通过，专家数据完整保留。

### Decision now（3，已随本轮落地）

| 决定 | 选项与代价 | 落点 |
|---|---|---|
| 清理范围 | 完整下线（删库 + 删 API） vs 只删库保留兼容字段 | 用户选择完整下线；[`0016_drop_expert_tools_refs.sql`](../../../db/migrations/0016_drop_expert_tools_refs.sql) 与网关字段白名单 |
| 工具 `usedByCount` | 保留恒 0 vs 删除字段（会波及工具页契约） | 保留恒 0，见 [`catalog/tool.ts`](../../../src/components/catalog/tool.ts) |
| 工具引用页 | 保留恒空 vs 删除端点 | 保留端点，见 [`catalog/references.ts`](../../../src/components/catalog/references.ts) |

### Verified sound（已查、无需改动）

- UI：仓库 HEAD `c55522b` 的专家页只读写 `name/color/role/persona/duty/skillIds`，不引用 `tools/refs/toolIds/skillOrder/verifyOrder/notes/toolCount`；保存载荷与详情渲染均已收敛为两区。
- 删除前置：`expert_tool` / `expert_ref` 各 0 行，`expert` 三列全空；无视图、无索引、无外部外键引用这三列或两表。
- 测试：`bun run typecheck` 通过；`bun test --max-concurrency=1` 455 pass / 1 skip / 0 fail，覆盖专家读写、catalog 投影、工具引用页恒空、HTTP 字段拒绝与旧端点 404、迁移与 seed。
- 契约：OpenAPI 48 path / 65 operation / 94 schema / 610 ref 自洽，所有 `$ref` 可解析。
- 运行验证：开发实例 `3101` 的 `/openapi.yaml` 已无旧字段与旧端点，专家详情字段集合只剩新契约。

### Hold（2，转后续）

- UI 仓库 `tools/import-experts.mjs`、`tools/demo-seed.mjs` 仍提交旧字段，后端现在会以未知字段 400 拒绝；由 UI 侧更新脚本，不阻塞产品页面。
- 本机 `3100` 的 0.6.5 release 进程未替换；发布新构建时自然带上本次清理，开发库迁移不影响该进程独立数据库。

## 3 结论

**通过（P2）**。Blocker 0；Decision now 3 已落文档与测试；Hold 2 已记录并转 UI 仓库/发布流程。用户已确认完整下线范围。
