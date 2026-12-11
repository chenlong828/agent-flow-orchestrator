---
layer: works
module: global
status: frozen
updated: 2026-12-11
---

# P1 影响规格：开放问题清理与执行面契约对齐

> 定级：P1（执行面核心契约语义修订 + 跨四个组件）。用户 2026-12-11 逐条确认方案；确认记录见 §9。
> 权威落点：契约以 [`executor-http-v3.md`](../../../design/contracts/executor-http-v3.md) 为准；组件行为以 `scheduler` / `skill` / `expert` / `catalog` 规格为准；本文只记录本次变更的取舍与 diff。

## 1 业务能力与约束

| 能力 | 本次变化 | 不变量 |
|---|---|---|
| 执行面任务终止与取消 | 契约与调度器对「取消」的收口更明确：只终止目标 session；取消未回报任务可自行结算 | 任务状态机仍是 `queued → dispatched → done`；首份结果为准；不自动重派已回报失败 |
| 执行面超时语义 | `timeout` 与 `prompt_timeout` 同为总超时合法值；`idle_timeout` 仍是看门狗 | `error.code` 仍保留原值；`class=timeout` 仍触发人工续跑 |
| 制品获取 | `downloadUrl` 只作描述，client 只按 `packageId` 走 `P-03`；摘要不符不重试 | 包不可变；`packageId` 是唯一下载键 |
| 目录列表读取 | 列表投影由逐条查询改为按页批量查询 | 响应字段、排序、计数、引用摘要不变 |

## 2 模块地图与依赖

| 组件 | 本次职责 | 依赖变化 |
|---|---|---|
| `CMP-scheduler` | 取消超时结算；取消中的任务不重发 | 新增 `CANCEL_SETTLE_MS` 常量依赖（kernel） |
| `CMP-kernel` | 新增执行面常量 `CANCEL_SETTLE_MS = 60000` | 无 |
| `CMP-skill` | 新增 `SkillRead.getSummaries(ids)`；列表标签批量查询 | 无新增组件依赖 |
| `CMP-expert` | 新增 `ExpertRead.listExpertsUsingSkills(ids)`；列表 persona/skillIds 批量查询 | 无新增组件依赖 |
| `CMP-catalog` | 列表改用批量读端口 | 依赖 `CMP-skill` / `CMP-expert` 的新读方法 |
| `CMP-http-gateway` | 无代码变化 | 无 |

依赖方向不变：`catalog → skill/expert` 读契约；`scheduler → kernel/platform/instance`；无新增反向或同层横向调用。

## 3 契约 diff（`executor-http-v3`）

| 项 | 现状 | 改为 |
|---|---|---|
| `C-05` 终止 | `session/cancel` → `session/close` → `SIGKILL` 进程组 | `session/cancel` → `session/close`；**该实例已无其它 session 时**才回收进程组；有其它 session 时不杀组 |
| §4.2 超时码 | 只约定 `prompt_timeout`（总超时） | `timeout` 与 `prompt_timeout` 同为总超时合法值；`idle_timeout` 不变 |
| §4.3 #2 摘要校验 | 不匹配「重试一次」，仍失败 `failed(asset)` | 不匹配直接 `failed(asset)`，不重试；不自动重派 |
| §4.3 #6 `downloadUrl` | 允许绝对 URL；第三方 host 用签名 URL，client 不发 `Authorization` | 仅作描述；client 只按 `packageId` 走 `P-03`，不直取该 URL |
| `SkillPackage.downloadUrl` 类型注释 | 「相对路径或绝对 URL」 | 「相对路径或绝对 URL；仅描述，client 不直取」 |

不升协议版本：无字段新增/删除/必填性变化，属于对既有实现的口径对齐（OQ-12/14/15/16 均为 P2 语义澄清）。

## 4 OQ-7：列表读模型批量化

### 4.1 端口新增

```ts
// CMP-skill
getSummaries(ids: string[]): Promise<SkillSummary[]>;

// CMP-expert
listExpertsUsingSkills(skillIds: string[]): Promise<Map<string, ExpertReference[]>>;
```

- `getSummaries`：返回与输入等长、顺序一致的数组；重复 id 不去重；未知 id 抛 `NotFoundError("Skill", id)`。标签一次批量取。
- `listExpertsUsingSkills`：返回包含全部输入 key 的 `Map`；无引用为空数组；顺序与单条查询一致（`lower(name)`、`id`）。

### 4.2 查询形状

| 读取 | 现状 | 改为 |
|---|---|---|
| `listSkills` 标签 | 每 skill 一次 `skill_tag` | 一次 `where skill_id = any($1)` |
| `listSkills` 引用计数（catalog） | 每 skill 一次 `listExpertsUsingSkill` | 一次 `listExpertsUsingSkills(page ids)` |
| `listExperts` persona/skillIds（expert read） | 每 expert 各两次 | 各一次 `where expert_id = any($1)` |
| `listExperts` 技能预览（catalog） | 每 expert 最多 3 次 `getSummary` | 一次 `getSummaries(全页唯一 skillIds)` |
| `getExpert` 技能摘要（catalog） | 每 skill 一次 | 一次 `getSummaries` |

索引不变：`skill_tag(skill_id, position)`、`expert_persona(expert_id, position)`、`expert_skill(expert_id, position)`、`expert_skill(skill_id)` 已存在；本次只改查询次数。

### 4.3 兼容性

- 产品 REST 响应、排序、分页、计数不变；不新增公开端点。
- `SkillRead` / `ExpertRead` 是内部端口；新增方法后 `bundle` 的 `Pick` 不受影响。
- 失败语义：未知 id 仍 404；批量查询中任一行缺失按第一个缺失 id 抛错，不静默跳过。

## 5 OQ-29：取消超时结算

### 5.1 规则

1. `cancelInstances(instanceIds)` 仍只置 `cancel_requested_at`；未下发任务立即 `done(cancelled)`。
2. 已下发任务在 `cancel_requested_at` 非空时**不再进入 `tasks` 重发**，也不计入 `S-04` 容量。
3. `reconcileUnreported` 每轮先判取消：`now - cancel_requested_at > cancelSettleMs` → `done(cancelled)`；不再走静默/超时回队。
4. 阈值 `cancelSettleMs` 固定常量 **60000ms**。理由：client 长轮询 30s，60s 至少覆盖一个完整 poll 周期加处理时间；远低于联调观察到的约 30 分钟阻塞。若真实环境出现「client 仍在正常取消但被提前结算」，再评估调大或改配置。
5. 已结算后 client 再报 `cancelled` 走既有「任务已 `done` → `accepted=false`」，不重复结算。

### 5.2 事务与并发

- 每个任务的结算沿用 `reconcileUnreported` 现有 `db.transaction`；`settle` 只对 `state <> 'done'` 生效，天然幂等。
- `decideDispatch` 与 reconcile 都在同一 client 的单飞 poll 内执行，无新增锁。
- 取消中的任务被过滤后，`activeDigest` 只看未取消的 `dispatched`；不影响 `S-06`。

## 6 冷热、数据与审计

- 列表读模型属于冷路径（管理面列表），批量查询减少的是 N 次往返，不改变延迟目标。
- 取消结算在每次 poll 的对账中执行，属于执行面热路径；只多一次 `cancel_requested_at` 比较，不增加查询。
- 无 schema 变更、无数据所有权变更、无迁移。

## 7 测试计划

| 范围 | 用例 |
|---|---|
| `CMP-skill` | `getSummaries` 多 id 返回顺序与标签；未知 id 抛 `NotFoundError` |
| `CMP-expert` | `listExpertsUsingSkills` 返回全部 key、空数组与排序；列表输出与逐条读取一致 |
| `CMP-catalog` | 既有列表/详情断言保持；多 skill 引用计数正确；专家列表预览仍只取前 3 个 |
| `CMP-scheduler` | `TC-EXC-005`：取消后阈值前不结算、不重发、容量可继续派发；阈值后自行 `done(cancelled)`；迟到结果 `accepted=false` |
| 契约/规格 | 文档 diff 与实现一致；`docs:check` 通过 |

## 8 回滚

- 契约/规格为文档改动，回滚 = 恢复原段落并重开 OQ。
- OQ-7 保留单条读方法，批量方法可独立回滚；回滚后调用方改回逐条。
- OQ-29 回滚 = 删除 reconcile 的取消分支与 dispatch 过滤；取消中的任务恢复按 `S-02` 超时回队。

## 9 确认记录（2026-12-11，用户逐条选择）

| OQ | 确认结论 |
|---|---|
| OQ-5 | 不设业务上限，沿用 Bun 默认 128 MB |
| OQ-6 | 不建 store，`createSkillRead` 作为读模型边界 |
| OQ-7 | 现在处理：批量化 |
| OQ-9 | 关闭，拆分已完成 |
| OQ-10 | 关闭，当前不做 |
| OQ-11 | 关闭，转 409 不重试 |
| OQ-12 | 改契约：只终止该 session |
| OQ-13 | 关闭，400 双语义已消除 |
| OQ-14 | 契约收紧：client 只用 `P-03` |
| OQ-15 | 契约接受 `timeout` |
| OQ-16 | 契约改为不重试，直接 `failed(asset)` |
| OQ-19 | 关闭，非 loopback 强制 token |
| OQ-21 | 关闭，无当前需求 |
| OQ-26 | 关闭，二期启动时决定 |
| OQ-27 | 关闭，接受现状 |
| OQ-28 | 关闭，不做失败重试 |
| OQ-29 | 调度器超时结算 |
| OQ-34 | 关闭，当前不做归档浏览 |
| OQ-35 | 关闭，不做快照 |
| OQ-36 | 关闭，等未来处理 |
| OQ-37 | 关闭，接受自报 + 校验 |
| OQ-38 | 接受当前 token 语义 |
| OQ-39 | 关闭，接受同机/同网段 |
| OQ-41 | 关闭，历史数据已过期 |
| OQ-42 | 关闭，无历史数据 |
| OQ-43 | 关闭，续跑旧 session，不加提示、不登记风险 |
