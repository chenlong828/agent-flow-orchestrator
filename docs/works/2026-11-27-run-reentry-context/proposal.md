---
layer: works
module: run
status: active
updated: 2026-11-27
procedure: 2026-11-27-run-reentry-context
level: P2
---

# 设计提案：回退重跑的进入上下文收敛（P2）

## 1 问题复述

当前一条被驳回的运行会这样重跑：

```text
review fail / confirm reject
  → advance.stepRejected：回退路径每个节点建 visit+1 新行，enter_reason 只存指针
  → advance.stepNode：queued → dispatch(run, node, row)          // 无 resumeSessionId
  → dispatch-ops.dispatchNode：
       composeNodePrompt = 任务头 + [初始资料] + [确认通道] + [本次进入] + [专家]
       scheduler.enqueue({ skillIds: expert.skillIds })          // 新建 session
```

结果：每个重跑节点都重新收到自己的 `[专家]` 块（名称、角色、性格、职责范围），并新建 session；Skill 集本来就按 `skillIds` 下发。这与确认点续跑不同——确认点续跑复用 `run_node.session_id`，模型在同一 session 内继续。

用户要求：驳回后的重新进入**不再带入全部专家上下文，只注入 Skill 与驳回原因**，并与「人工选择决策后重新进入」一致。

## 2 目标行为

把「重新进入」分成两类，并让第二类向第一类看齐：

| 进入方式 | 是否新 session | prompt 增量 | 专家块 |
|---|---|---|---|
| 首次进入（`visit=1`） | 是 | 无 | 保留 |
| 人工确认点决策后继续 | 否，`resumeSessionId` | `[人工确认]` | 本次拟去掉 |
| 驳回后回退重跑（`visit>1` 且 `enter_reason` 非空） | 否，`resumeSessionId` | `[本次进入]` | 本次拟去掉 |

定义：

- **同一 session 继续**：复用该节点上一轮 `run_node.session_id` 作为 `TaskRequest.resumeSessionId`；client 走 `session/resume`，不新建。
- **只注入 Skill 与驳回原因**：任务仍下发该节点专家的 `skillIds`（Skill 集不变）；prompt 保留固定任务头（task-space、intent、输出要求、确认通道、初始资料）与 `[本次进入]`，去掉 `[专家]` 块。

## 3 方案对比

### 方案 A（推荐）：续跑同一 session + 去掉专家块

- 回退重跑为每个重跑节点解析其上一轮 `session_id`，作为 `resumeSessionId` 入队；prompt 在 `entry` 存在时跳过 `[专家]` 块。
- 与确认点续跑同构：同一 session、只追加本次原因；Skill 集照常下发；专家块不再重复。
- 上一轮无 `session_id`：不传 `resumeSessionId`（新建 session），prompt 仍不带专家块，满足「只 Skill + 原因」。
- 代价/风险：session 内是重跑前的旧上下文；上游节点重跑后 task-space 已变化时，需以 task-space 当前文件为准。

### 方案 B：不续跑，只去掉专家块

- 仍新建 session，只把 `[专家]` 块从回退 prompt 中去掉；Skill 与原因照常。
- 满足字面「只注入 Skill + 原因」，实现最小、无 session 陈旧问题。
- 但没有实现「和人工决策后重新进入一样」的上下文连续性，模型仍从零开始。

### 方案 C：只续跑，不改 prompt

- 回退重跑复用上一轮 session，prompt 保持现状（仍含 `[专家]`）。
- 机制上与确认点续跑完全一致，改动最小；但 prompt 仍重复注入专家块，不满足「只会注入 Skill + 原因」的字面要求。

**推荐 A**：它同时满足用户的两句要求（不重复带入专家上下文、与人工决策续跑一致），且不新增协议字段、不改 schema；代价是引入 session 陈旧风险与 resume 失败的失败语义，见 §7。

## 4 推荐方案的数据流与契约

### 4.1 回退重跑

```text
stepRejected（不变）
  → 新行 visit = n，enter_reason = {kind, from, fromVisit}
stepNode: queued
  → dispatch(run, node, row)
       ├─ resolveEntry：仍按指针回查被驳回行 verdict 得理由
       ├─ resolveReentrySession：查同节点 visit-1 行的 session_id
       │    · 非空 → resumeSessionId = 该值
       │    · 空   → 不传 resumeSessionId（新建 session）
       ├─ composeNodePrompt({entry})：跳过 [专家] 块
       └─ scheduler.enqueue({ prompt, skillIds: expert.skillIds, resumeSessionId? })
```

### 4.2 契约 diff

| 位置 | 当前 | 变更后 |
|---|---|---|
| `TaskRequest.resumeSessionId` 语义 | 确认点或超时续跑 | 增加「驳回回退重跑」：编排侧用同节点上一轮 `session_id` 续跑 |
| `TaskRequest` 字段/协议版本 | `resumeSessionId?` 已存在 | 不变，不升 `X-Executor-Protocol` |
| `composeNodePrompt` | 始终输出 `[专家]` | `entry !== undefined` 时跳过 `[专家]`；确认块同理（若拍板统一） |
| `run_node.session_id` | 结果回传时落库，供确认点续跑 | 增加「回退重跑续跑来源」，语义不变 |
| 数据库 / HTTP 产品面 / 调度器 schema | — | 不变 |
| 回退轮次、`enter_reason` 指针、理由 300 字截断 | — | 不变 |

### 4.3 prompt 变化

回退重跑（`entry` 存在）从：

```text
[agent-flow工作流任务]
…任务头…
[本次进入] 节点「审核」判定 fail，本节点被回退重跑。
驳回理由：…
[专家]
名称：…
角色：…
性格：…
职责范围：…
```

变为：

```text
[agent-flow工作流任务]
…任务头…
[本次进入] 节点「审核」判定 fail，本节点被回退重跑。
驳回理由：…
```

首次进入不变，仍输出 `[专家]`。

## 5 改动点

| 文件 | 改动 |
|---|---|
| `src/components/run/entry.ts` | 增加解析上一轮 session 的函数（或与 `resolveEntry` 同文件的小函数），只读 `run_node` |
| `src/components/run/dispatch-ops.ts` | `dispatchNode` 在无显式 `resumeSessionId` 且 `row.enter_reason` 非空时使用解析结果；把 `entry` 传给 prompt |
| `src/components/run/prompt.ts` | `composeNodePrompt` 在 `entry` 存在时跳过 `expertBlock`；更新注释 |
| `src/components/run/commands.ts` | 若拍板统一，确认点续跑同样跳过专家块（只影响 prompt 组装，不影响续跑） |
| `src/components/run/advance.ts` | 无需改回退建行逻辑；`dispatch` 调用签名不变 |
| `tests/components/run/prompt.test.ts` | 新增：带 `entry` 的 prompt 无 `[专家]`、有 `[本次进入]`；首轮仍有 `[专家]` |
| `tests/components/run/service.test.ts` | 回退：断言 `resumeSessionId` 等于上一轮 session、prompt 无 `[专家]`、`skillIds` 不变；无 session 时不传；confirm 驳回同理 |
| `tests/components/http-gateway/run-signals.test.ts` | 若统一：确认续跑 prompt 不含 `[专家]`，仍含 `[人工确认]` |
| `docs/design/components/run/spec.md` | §2 不变量、§4.4 prompt 组成、§4.5 判定与回退、§4.9 确认点 |
| `docs/design/contracts/executor-http-v3.md` | `TaskRequest.resumeSessionId` 语义、`C-15` 说明 |
| `SCN-0302` / `SCN-0303` | 运行序与测试断言：回退续跑、prompt 无专家块、无 session 降级 |

## 6 兼容与回滚

- 只使用既有可选字段 `resumeSessionId`，不改协议版本、不改 `TaskRequest` 字段、不改调度器与数据库。
- 旧 run 的 `run_node.session_id` 可能为空：走「新建 session + 无专家块」的降级，不阻断回退。
- 回滚本次改动：去掉 `resumeSessionId` 解析、恢复 `expertBlock` 输出即可；无数据迁移需要回退。
- 对旧 client：`resumeSessionId` 已按 v3 实现（确认点续跑在用），无需新能力协商。

## 7 风险与失败语义

| 风险 | 影响 | 处理 |
|---|---|---|
| session 陈旧：上游节点重跑后，下游 session 里的旧输出与 task-space 当前文件不一致 | 模型可能基于旧结论继续 | `[本次进入]` 保留「本节点被回退重跑」；建议补一句「以 task-space 当前文件为准」（待拍板） |
| resume 失败（session 过期/丢失/cwd 不符） | client 按 `protocol_error` 上报，节点 failed、run failed；比现状多一个失败面 | 沿用 `C-15`：不静默降级新建；文档与测试显式覆盖 |
| 上一轮 `session_id` 为空 | 无法续跑 | 新建 session，prompt 仍不含专家块；Skill 照常 |
| `review` 节点自身重入 | 其 `enter_reason` 指向自己上一行，prompt 文案为「本节点被回退重跑」 | 保持现有指针语义；只改 session 与专家块 |
| 确认点续跑去掉专家块（若统一） | 已交付场景的 prompt 文本变化 | 属于兼容性文本变化，只有断言需同步；模型仍在同一 session |

## 8 测试计划

| 层 | 用例 |
|---|---|
| `CMP-run` prompt | 带 `entry` → 无 `[专家]`、有 `[本次进入]`；无 `entry` → 有 `[专家]`；确认块（若统一）→ 无 `[专家]` |
| `CMP-run` 回退 | review fail：目标/中间节点 `resumeSessionId` = 各自 `visit-1` session；prompt 无专家块；`skillIds` 不变 |
| `CMP-run` 确认驳回 | confirm reject：同上，`[本次进入]` 为人工驳回文案 |
| `CMP-run` 降级 | 上一轮无 session：不传 `resumeSessionId`，prompt 仍无专家块 |
| `CMP-run` 首次进入 | 回归：首轮 prompt 仍含 `[专家]`，无 `[本次进入]` |
| HTTP/场景 | `TC-RUN-006`/`TC-RUN-011` 增加续跑与 prompt 断言；`docs:check` 通过 |

## 9 待拍板

1. 采用方案 A / B / C？
2. 人工确认点续跑是否同步去掉 `[专家]` 块（推荐是，保持「一样」）？
3. 上一轮无 session 时，是「新建 session + 无专家块」（推荐）还是回退旧行为（带专家块）？
4. 是否在 `[本次进入]` 增加「以 task-space 当前文件为准」的提示（推荐加，缓解 session 陈旧）？
5. 回退路径上的 `review` 节点自身是否同样续跑（推荐是）？
6. 是否新建 `REQ-0005` 并把本次登记进 `SCN-0302`/`SCN-0303`？

## 10 分级与确认

- 定级：**P2**。理由：跨文件、改运行编排行为与执行面契约的既有字段语义，但不改 schema、数据所有权、模块切分或热路径依赖；无不可逆迁移。
- 若拍板「resume 失败直接失败、不做降级」并视为执行面核心失败语义变更，可按 **P1** 处理，需要用户在契约阶段参与确认。
- 本提案为设计评审稿，未写实现代码；P2 实现前需用户最终确认。

## 11 确认记录

| 日期 | 决定 |
|---|---|
| 2026-11-27 | 采用方案 A（续跑同一 session + 去专家块） |
| 2026-11-27 | 人工确认续跑也去掉专家块，保持两条路径一致 |
| 2026-11-27 | 上一轮没有 session 视为不变量破坏，run 直接失败（`session_missing`），不降级新建 |
| 2026-11-27 | 进入块不加 task-space 提示，直接写「第 N 次进入」 |
| 2026-11-27 | 回退路径上的 review 节点同样续跑自己的上一轮 session |
