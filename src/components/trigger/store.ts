import { buildWhere, toIso, toIsoOrNull } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import type {
  TimerConfig,
  Trigger,
  TriggerOccurrence,
  TriggerQuery,
  TriggerType,
} from "./types.ts";

export type TriggerRootRow = {
  id: string;
  name: string;
  type: TriggerType;
  config: TimerConfig;
  enabled: boolean;
  next_fire_at: Date | string | null;
  revision: number;
  created_at: Date | string;
  updated_at: Date | string;
  created_by: string | null;
  updated_by: string | null;
};

export type TriggerRootWrite = {
  id: string;
  name: string;
  type: TriggerType;
  config: TimerConfig;
  enabled: boolean;
  nextFireAt: Date | null;
  now: Date;
  actor: string | null;
};

export type TriggerOccurrenceRow = {
  id: string;
  trigger_id: string;
  scheduled_for: Date | string;
  timezone: string;
  created_at: Date | string;
  processed_at: Date | string | null;
};

type TriggerOccurrenceWrite = {
  id: string;
  triggerId: string;
  scheduledFor: Date;
  timezone: string;
  now: Date;
};

const COLUMNS = `id, name, "type", config, enabled, next_fire_at, revision,
  created_at, updated_at, created_by, updated_by`;

function toTrigger(row: TriggerRootRow): Trigger {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    config: row.config,
    enabled: row.enabled,
    nextFireAt: toIsoOrNull(row.next_fire_at),
    revision: row.revision,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function toOccurrence(row: TriggerOccurrenceRow): TriggerOccurrence {
  return {
    id: row.id,
    triggerId: row.trigger_id,
    scheduledFor: toIso(row.scheduled_for),
    timezone: row.timezone,
    createdAt: toIso(row.created_at),
  };
}

export type TriggerStore = {
  insertRoot(tx: Db, input: TriggerRootWrite): Promise<void>;
  updateRoot(tx: Db, input: TriggerRootWrite & { revision: number }): Promise<number>;
  setEnabled(
    tx: Db,
    input: {
      id: string;
      revision: number;
      enabled: boolean;
      nextFireAt: Date | null;
      now: Date;
      actor: string | null;
    },
  ): Promise<number>;
  deleteRoot(tx: Db, id: string, revision: number): Promise<number>;
  findRoot(tx: Db, id: string, forUpdate?: boolean): Promise<TriggerRootRow | null>;
  listRoots(tx: Db, query: TriggerQuery): Promise<{ rows: TriggerRootRow[]; total: number }>;
  listDue(tx: Db, now: Date, limit: number): Promise<TriggerRootRow[]>;
  listOverdue(tx: Db, now: Date): Promise<TriggerRootRow[]>;
  advanceSchedule(
    tx: Db,
    input: { id: string; enabled: boolean; nextFireAt: Date | null },
  ): Promise<void>;
  insertOccurrence(tx: Db, input: TriggerOccurrenceWrite): Promise<void>;
  listPendingOccurrences(tx: Db, limit: number): Promise<TriggerOccurrenceRow[]>;
  markOccurrenceProcessed(tx: Db, id: string, now: Date): Promise<void>;
};

type TriggerWriteStore = Pick<
  TriggerStore,
  "insertRoot" | "updateRoot" | "setEnabled" | "deleteRoot"
>;

function createTriggerWriteStore(): TriggerWriteStore {
  return {
    insertRoot: async (tx, input) => {
      await tx.query(
        `insert into trigger_definition
           (id, name, "type", config, enabled, next_fire_at, revision,
            created_at, updated_at, created_by, updated_by)
         values ($1, $2, $3, $4::text::jsonb, $5, $6, 1, $7, $7, $8, $8)`,
        [
          input.id,
          input.name,
          input.type,
          JSON.stringify(input.config),
          input.enabled,
          input.nextFireAt,
          input.now,
          input.actor,
        ],
      );
    },
    updateRoot: async (tx, input) => {
      const rows = await tx.query<{ id: string }>(
        `update trigger_definition
            set name = $1, "type" = $2, config = $3::text::jsonb, enabled = $4,
                next_fire_at = $5, revision = revision + 1,
                updated_at = $6, updated_by = $7
          where id = $8 and revision = $9
          returning id`,
        [
          input.name,
          input.type,
          JSON.stringify(input.config),
          input.enabled,
          input.nextFireAt,
          input.now,
          input.actor,
          input.id,
          input.revision,
        ],
      );
      return rows.length;
    },
    setEnabled: async (tx, input) => {
      const rows = await tx.query<{ id: string }>(
        `update trigger_definition
            set enabled = $1, next_fire_at = $2, revision = revision + 1,
                updated_at = $3, updated_by = $4
          where id = $5 and revision = $6
          returning id`,
        [input.enabled, input.nextFireAt, input.now, input.actor, input.id, input.revision],
      );
      return rows.length;
    },
    deleteRoot: async (tx, id, revision) => {
      const rows = await tx.query<{ id: string }>(
        "delete from trigger_definition where id = $1 and revision = $2 returning id",
        [id, revision],
      );
      return rows.length;
    },
  };
}

type TriggerScheduleStore = Pick<
  TriggerStore,
  "findRoot" | "listRoots" | "listDue" | "listOverdue" | "advanceSchedule"
>;

function createTriggerScheduleStore(): TriggerScheduleStore {
  return {
    findRoot: async (tx, id, forUpdate = false) =>
      tx.one<TriggerRootRow>(
        `select ${COLUMNS} from trigger_definition where id = $1${forUpdate ? " for update" : ""}`,
        [id],
      ),
    listRoots: async (tx, query) => {
      const { where, params } = buildWhere(query, [{ key: "enabled", column: "enabled" }]);
      const count = await tx.one<{ total: number }>(
        `select count(*)::int as total from trigger_definition ${where}`,
        params,
      );
      const rows = await tx.query<TriggerRootRow>(
        `select ${COLUMNS} from trigger_definition ${where}
          order by updated_at desc, id asc
          limit $${params.length + 1} offset $${params.length + 2}`,
        [...params, query.page.limit, query.page.offset],
      );
      return { rows, total: count?.total ?? 0 };
    },
    listDue: (tx, now, limit) =>
      tx.query<TriggerRootRow>(
        `select ${COLUMNS} from trigger_definition
          where enabled and next_fire_at is not null and next_fire_at <= $1
          order by next_fire_at asc, id asc
          limit $2`,
        [now, limit],
      ),
    listOverdue: (tx, now) =>
      tx.query<TriggerRootRow>(
        `select ${COLUMNS} from trigger_definition
          where next_fire_at is not null and next_fire_at <= $1
          order by next_fire_at asc, id asc`,
        [now],
      ),
    advanceSchedule: async (tx, input) => {
      await tx.query(
        "update trigger_definition set enabled = $1, next_fire_at = $2 where id = $3",
        [input.enabled, input.nextFireAt, input.id],
      );
    },
  };
}

type TriggerOccurrenceStore = Pick<
  TriggerStore,
  "insertOccurrence" | "listPendingOccurrences" | "markOccurrenceProcessed"
>;

function createTriggerOccurrenceStore(): TriggerOccurrenceStore {
  return {
    insertOccurrence: async (tx, input) => {
      await tx.query(
        `insert into trigger_occurrence
           (id, trigger_id, scheduled_for, timezone, created_at)
         values ($1, $2, $3, $4, $5)
         on conflict (trigger_id, scheduled_for) do nothing`,
        [input.id, input.triggerId, input.scheduledFor, input.timezone, input.now],
      );
    },
    listPendingOccurrences: (tx, limit) =>
      tx.query<TriggerOccurrenceRow>(
        `select id, trigger_id, scheduled_for, timezone, created_at, processed_at
           from trigger_occurrence
          where processed_at is null
          order by created_at asc, id asc
          limit $1`,
        [limit],
      ),
    markOccurrenceProcessed: async (tx, id, now) => {
      await tx.query(
        "update trigger_occurrence set processed_at = $1 where id = $2 and processed_at is null",
        [now, id],
      );
    },
  };
}

export function createTriggerStore(): TriggerStore {
  return {
    ...createTriggerWriteStore(),
    ...createTriggerScheduleStore(),
    ...createTriggerOccurrenceStore(),
  };
}

export { toTrigger, toOccurrence };
