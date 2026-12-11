---
layer: works
module: global
status: frozen
updated: 2026-12-11
---

# P1 评审：开放问题清理与执行面契约对齐

> 定级：P1；评审对象为本次 diff。裁决档位定义见 `arch-design-spec` 第 8 步。

## 1 结论

**通过**。blocker 0；decision 5 已落契约/规格与 pinning 测试；hold 2 已转后续/边界说明。

## 2 Blocker

无。

## 3 Decision now

| ID | 决策 | 备选与否决理由 | 落点 |
|---|---|---|---|
| `D-01` | `C-05` 只终止目标 session；实例无其它 session 时才回收进程组 | 保留「无条件杀组」会连带终止同实例兄弟 session；无条件不杀组会在实例回收时留下孤儿进程 | `executor-http-v3` §11.8、`C-05`、`TC-EXC-002` |
| `D-02` | 契约接受 `timeout` 与 `prompt_timeout` 同为总超时合法值，client 不改 | 只保留 `prompt_timeout` 需要改 client 且没有语义收益；调度器续跑条件已同时接受两者 | `executor-http-v3` §4.2 #4、§11.8 |
| `D-03` | 摘要不匹配不重试，直接 `failed(asset)`；调度器不自动重派 | 保留「重试一次」与 client 实现不一致；改成调度器重派会与「已回报失败不自动重派」的既有裁决冲突 | `executor-http-v3` §4.3 #2、§11.8、`SCN-0203` |
| `D-04` | `downloadUrl` 仅作描述，client 只走 `P-03` | 保留第三方签名 URL 直取是没有实现与需求的空承诺；收紧后契约与 client 行为一致 | `executor-http-v3` §4.3 #6、§5、§11.8、`SCN-0203` |
| `D-05` | 取消中的任务不重发、不占容量，但仍参与 digest 门禁；`cancelSettleMs=60000` 后自行结算 | 只靠 client 回报在重启/丢 in-flight 时失效；30 分钟阈值不可接受；完全不参与 digest 会与仍在运行的旧任务产生不同技能集并发 | `CMP-scheduler` §4.3/§4.6、`TC-EXC-005` |

## 4 Verified sound

| 检查 | 证据 | 结果 |
|---|---|---|
| catalog 列表行为不变 | `tests/components/catalog/read-model.test.ts` 新增多 Skill `usedByCount`、专家前 3 个预览；既有 7 条断言未改，全部通过 | 通过 |
| 批量读端口契约 | `tests/components/skill/read.test.ts` 覆盖顺序、重复、标签 position、未知 id；`tests/components/expert/service.test.ts` 覆盖全部 key、空数组、名称排序与单条一致 | 通过 |
| 取消结算语义 | `TC-EXC-005`：阈值前不重发、不占容量、仍 `dispatched`；同实例新任务可派发；60001ms 后 `done(cancelled)`；迟到结果 `accepted=false` | 通过 |
| 旧取消路径不回归 | 既有 `TC-EXC-001`–`004` 全部通过 | 通过 |
| 无 schema/迁移 | 本次无迁移；测试库由迁移基线创建，`485 pass / 1 skip` | 通过 |
| 契约与实现一致 | 契约 §11.8 四项与 client 实际行为一致；scheduler/skill/expert/catalog 规格同步 | 通过 |
| 文档门禁 | `bun run docs:check` 通过；场景索引重新生成 | 通过 |
| 质量门禁 | `bun run quality:report`：违规 0、工具健康 8/8、类型错误 0 | 通过 |

## 5 Hold

| ID | 事项 | 不阻塞理由 | 去向 |
|---|---|---|---|
| `H-01` | client 仓库的 `executor-http-v3` 契约副本未同步 | 本次四项都是客户端已有行为的澄清，client 代码无需改；副本同步是独立仓库的文档工作 | 另开 client 文档工序 |
| `H-02` | 归档浏览、confirm 快照、fan-out 行为 | 用户已明确当前不做或二期决定；不影响本轮契约与代码 | 分别见 `open-questions.md` OQ-34/35/26 的关闭结论 |

## 6 评审清单

- [x] 契约 diff 已写：`C-05`、§4.2 #4、§4.3 #2/#6、§5 注释、§11.8。
- [x] 组件规格已同步：scheduler、skill、expert、catalog。
- [x] 场景与测试已同步：SCN-0203/0204、`TC-EXC-005`、catalog/skill/expert 契约测试。
- [x] 无新增组件、无 schema、无数据所有权、无分层依赖变化、无新第三方依赖。
- [x] 默认行为变化已写明：取消中的任务不再重发；catalog 输出不变。
