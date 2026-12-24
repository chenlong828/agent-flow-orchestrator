import type { Page, PageQuery } from "../../core/kernel/index.ts";

export type DayOfWeek = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export type TimerRecurrence =
  | { kind: "once"; date: string; time: string }
  | { kind: "daily"; time: string }
  | { kind: "weekly"; weekdays: DayOfWeek[]; time: string }
  | { kind: "biweekly"; weekdays: DayOfWeek[]; time: string; anchorDate: string }
  | { kind: "monthly"; dayOfMonth: number; time: string };

export type TimerConfig = {
  timezone: string;
  recurrence: TimerRecurrence;
};

export type TriggerType = "timer";

export type Trigger = {
  id: string;
  name: string;
  type: TriggerType;
  config: TimerConfig;
  enabled: boolean;
  nextFireAt: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
};

export type CreateTrigger = {
  name: string;
  type: TriggerType;
  config: TimerConfig;
  enabled?: boolean;
};

export type UpdateTrigger = {
  name?: string;
  config?: TimerConfig;
};

export type TriggerQuery = {
  enabled?: boolean;
  page: PageQuery;
};

export type TriggerOccurrence = {
  id: string;
  triggerId: string;
  scheduledFor: string;
  timezone: string;
  createdAt: string;
};

export type TriggerService = {
  create(input: CreateTrigger, actor?: string): Promise<{ id: string; revision: number }>;
  update(id: string, revision: number, input: UpdateTrigger, actor?: string): Promise<{ id: string; revision: number }>;
  setEnabled(id: string, revision: number, enabled: boolean, actor?: string): Promise<{ id: string; revision: number }>;
  delete(id: string, revision: number): Promise<void>;
  get(id: string): Promise<Trigger>;
  list(query: TriggerQuery): Promise<Page<Trigger>>;
  listPendingOccurrences(input: { limit: number }): Promise<TriggerOccurrence[]>;
  markOccurrenceProcessed(id: string): Promise<void>;
  /** 服务启动：跳过已过期触发并启动定时循环。 */
  start(): Promise<void>;
  stop(): void;
  /** 定时循环的一次处理；测试可显式调用。 */
  tick(): Promise<void>;
};
