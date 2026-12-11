---
layer: works
module: global
status: frozen
updated: 2026-12-11
procedure: 2026-12-11-oq-cleanup
level: P1
---

# 工序：开放问题清理与执行面契约对齐

## 1 背景

用户要求核对 `plan/open-questions.md` 中积累的开放问题是否仍然存在，并逐条交互确认。2026-12-11 逐条核查代码、契约与文档后，26 条未关闭条目（24 条待定 + 2 条部分关闭）全部确认了口径：

- 9 条已解决/失效，关闭；
- 10 条当前不再跟踪，关闭；
- 7 条需要定方案，用户已选择具体方向，其中 OQ-7 与 OQ-29 要在本轮落地，OQ-12/14/15/16 要改契约。

核对与逐条确认记录见本工序 `design.md` §9 与本轮对话；开放问题表见 [`open-questions.md`](../../../plan/open-questions.md)。

## 2 范围

| 做 | 不做 |
|---|---|
| 重写 `open-questions.md` 全部条目状态与摘要 | 新建 `REQ` / 场景；本轮是技术债与契约口径，无用户旅程 |
| 修正 `roadmap.md` 过期计数与状态描述 | 改 client 仓库代码或契约副本同步 |
| 修订 `executor-http-v3` 的 C-05、§4.2 超时码、§4.3 摘要重试与 `downloadUrl` | 改 wire 协议版本或字段形状 |
| 更新 scheduler / skill / expert / catalog 组件规格 | 改数据库 schema、数据所有权、模块切分 |
| 实现 catalog 列表批量化（OQ-7） | 改产品 REST 响应形状或分页语义 |
| 实现调度器取消超时结算（OQ-29） | 改 client 取消实现或执行面契约的取消字段 |

## 3 定级

**P1**：修订执行面核心契约的终止语义、制品获取承诺与超时错误码；跨 `CMP-scheduler`、`CMP-catalog`、`CMP-skill`、`CMP-expert` 四个组件。

- 用户已逐条确认方案（2026-12-11），确认记录见 `design.md` §9；契约 diff 与测试计划见 `design.md`。
- 子任务 T-OQ-03/T-OQ-04 本身为 P2 实现改动，随本工序按 P1 记录评审。

## 4 验收标准

1. `open-questions.md` 26 条未关闭条目全部有结论与去向；摘要不再声称还有 hold/待定；已关闭条目不删除。
2. `roadmap.md` 不再出现「6 项 hold 与 10 项待定」等过期计数；本工序登记到「近期完成」。
3. 契约 v3：C-05 明确「只终止该 session，实例无其它 session 时才回收进程组」；§4.2 接受 `timeout` 为总超时；§4.3 不再要求摘要不匹配重试；`downloadUrl` 明确仅描述、client 只走 `P-03`。
4. `CMP-scheduler` 规格记录取消超时结算：`cancel_requested_at` 超过 `cancelSettleMs` 仍 `dispatched` → `done(cancelled)`；取消中的任务不再重发、不占容量。
5. catalog 列表输出与现在一致，但不再逐条查询：`SkillRead.getSummaries`、`ExpertRead.listExpertsUsingSkills`、skill 标签、expert persona/skillIds 均按页批量。
6. 测试覆盖：列表结果与引用计数不变；取消未回报任务在阈值后结算、阈值前不结算且不重发。
7. `bun run typecheck`、`bun test --max-concurrency=1`、`bun run docs:check`、`bun run quality:report` 通过。

## 5 任务表

| ID | 类型 | 组件 | 内容 | 状态 |
|---|---|---|---|---|
| T-OQ-01 | docs | global | 重写 `open-questions.md`、修正 `roadmap.md` 计数 | 完成 |
| T-OQ-02 | docs | executor-contract / scheduler / skill / expert / catalog | 修订契约与组件规格 | 完成 |
| T-OQ-03 | change | CMP-skill / CMP-expert / CMP-catalog | 列表读模型批量化（OQ-7）与测试 | 完成 |
| T-OQ-04 | change | CMP-scheduler / CMP-kernel | 取消超时结算（OQ-29）与测试 | 完成 |
| T-OQ-05 | docs | global | 全量验证、评审、`result.md`、决策记录、提交 | 完成 |

## 6 领取的开放问题

OQ-5、OQ-6、OQ-7、OQ-9、OQ-10、OQ-11、OQ-12、OQ-13、OQ-14、OQ-15、OQ-16、OQ-19、OQ-21、OQ-26、OQ-27、OQ-28、OQ-29、OQ-34、OQ-35、OQ-36、OQ-37、OQ-38、OQ-39、OQ-41、OQ-42、OQ-43。
