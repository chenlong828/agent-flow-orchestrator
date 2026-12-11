import type { Clock, IdGenerator, NodeDirectory, SkillPackageSource } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import type { InstanceService } from "../instance/index.ts";

export type SchedulerDeps = {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  /** 入队前校验实例存在；不再用于「失败摘除实例」。 */
  instance: InstanceService;
  packages: SkillPackageSource;
  node: NodeDirectory;
  /** 未回报重派上限（含首次下发）；默认来自 CMP-config。 */
  maxAttempts: number;
  /** 未回报回队后的退避毫秒。 */
  retryDelayMs: number;
  silentMs?: number;
  resultGraceMs?: number;
  /** 取消请求后等待 client 回报的上界；默认来自 CMP-kernel。 */
  cancelSettleMs?: number;
  maxTasksPerPoll?: number;
};
