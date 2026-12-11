---
layer: history
module: global
status: frozen
updated: 2026-12-11
decision: 2026-12-11-oq-cleanup-decisions
---

# 决策：开放问题清理中的执行面契约与取消结算

> 背景：2026-12-11 核对 `plan/open-questions.md` 的 26 条未关闭条目，逐条确认口径。其中 OQ-12/14/15/16 涉及执行面契约文本，OQ-29 涉及调度器取消语义；用户确认「全部落地」（清理 + 改契约 + 代码）。
> 工序：[`2026-12-11-oq-cleanup`](../works/2026-12-11-oq-cleanup/brief.md)；影响规格见同目录 `design.md`。

## 1 契约口径（OQ-12/14/15/16）

| 项 | 决定 | 理由 |
|---|---|---|
| OQ-12 终止范围 | `C-05` 改为只终止目标 session；该实例已无其它 session 时才回收进程组 | 同实例允许多 session 并发；杀组会连带终止兄弟任务。client 已按「无其它 session 才杀组」实现，契约向实现对齐 |
| OQ-14 `downloadUrl` | 仅作描述；client 只按 `packageId` 走 `P-03`，不直取 | client 当前完全忽略该字段；对象存储直链没有实际需求，保留仅描述可避免「第三方签名 URL」的空承诺 |
| OQ-15 总超时码 | `timeout` 与 `prompt_timeout` 同为总超时合法值；client 不改 | 调度器已同时接受两者（`scheduler/store.ts` 的续跑条件）；client 用 `timeout` 表达总超时，语义清楚，不必为改字符串动 client |
| OQ-16 摘要重试 | 摘要不匹配不重试，直接 `failed(asset)`；调度器不自动重派 | 调度器对已回报失败结果本就不自动重派（2026-11-11 裁决）；原「重试一次」要求与 client 实现不一致，改为承认现状 |

- 不升协议版本：无 wire 字段增删或必填性变化，属于既有实现口径的澄清；见 `executor-http-v3` §11.8。
- client 仓库的契约副本未在本工序同步；需要另开 client 工序更新文本，行为无需改。

## 2 取消结算（OQ-29）

**决定**：调度器在 `cancel_requested_at` 超过 `CANCEL_SETTLE_MS`（60000）后，对仍 `dispatched` 的任务自行 `done(cancelled)`，不依赖 client 回报；取消中的任务不再重发、不占 `S-04` 容量，但仍参与同实例 digest 门禁。

**理由**：
- 联调实测：run 取消后 client 重启丢弃 in-flight，按 `cancelInstances` 跳过不回报，任务停在 `dispatched`，同实例新任务受容量阻塞约 30 分钟直到 `S-02` 超时。
- client 回报路径不可靠（重启/丢状态），调度器必须有自兜底。
- 60s 覆盖 client 长轮询 30s 的一个完整周期加处理时间，远低于原阻塞时长；阈值固定为常量，避免新增配置面。若真实环境出现提前结算，再评估调大或改配置。
- digest 门禁继续看全部 `dispatched`（含取消中）：任务可能仍在本机运行，放宽门禁会允许不同技能集并发，违反 `S-06`。

**被否决方案**：
- 只让 client 回报 `cancelled`：client 重启/丢 in-flight 时不回报，问题仍在。
- 阈值设 30 分钟（复用 `S-02`）：阻塞时间不可接受。
- 取消中的任务完全不参与 digest：可能与仍在运行的旧任务产生不同技能集并发。

## 3 影响与后续

- 契约文本、scheduler/skill/expert/catalog 规格与三个执行面场景已同步。
- 调度器与 catalog 代码已改并补测试；无 schema、无数据所有权、无新依赖。
- 后续单独事项：client 仓库契约副本同步；`OQ-26` 的 fan-out 行为在二期项目启动时决定。
