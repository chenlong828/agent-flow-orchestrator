import {
  BindingConflictError,
  PROXY_HOST_INVALID_REASON,
  ensureBoolean,
  toIso,
  toIsoOrNull,
  ensureEnum,
  ensureOptionalText,
  ensureText,
  isValidProxyCredential,
  isValidProxyHost,
  NameConflictError,
  NotFoundError,
  ReferencedError,
  RevisionConflictError,
  ValidationError,
  type ClientProxyConfig,
  type Clock,
  type ExecutorAuthenticator,
  type IdGenerator,
  type NodeDirectory,
  type Page,
  type ReferenceGuard,
} from "../../core/kernel/index.ts";
import {
  isReferenceViolation,
  isUniqueViolation,
  violationConstraint,
  type Db,
} from "../../core/platform/index.ts";
import { createHarnessStore, type HarnessRootRow, type HarnessStore } from "./store.ts";
import type {
  CreateHarness,
  HarnessClientBinding,
  HarnessDetail,
  HarnessProxy,
  HarnessProxyType,
  HarnessProxyView,
  HarnessQuery,
  HarnessRead,
  HarnessService,
  HarnessSummary,
  UpdateHarness,
} from "./types.ts";

export type HarnessDeps = {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  guard: ReferenceGuard;
  actor: string;
};

function proxyViewOf(row: HarnessRootRow): HarnessProxyView | null {
  if (row.proxy_type === null) return null;
  return {
    type: row.proxy_type,
    host: row.proxy_host as string,
    port: row.proxy_port as number,
    username: row.proxy_username,
    passwordSet: row.proxy_password !== null,
  };
}

function proxyOfRow(row: HarnessRootRow): HarnessProxy | null {
  if (row.proxy_type === null) return null;
  return {
    type: row.proxy_type,
    host: row.proxy_host as string,
    port: row.proxy_port as number,
    username: row.proxy_username,
    password: row.proxy_password,
  };
}

function toSummary(row: HarnessRootRow, tags: string[]): HarnessSummary {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    address: row.address,
    accessMode: row.access_mode,
    enabled: row.enabled,
    clientId: row.client_id,
    health: row.health,
    lastHeartbeatAt: toIsoOrNull(row.last_heartbeat_at),
    concurrencyMax: row.concurrency_max,
    queuePolicy: row.queue_policy,
    tags,
    proxy: proxyViewOf(row),
    revision: row.revision,
    updatedAt: toIso(row.updated_at),
  };
}

function toDetail(row: HarnessRootRow, tags: string[]): HarnessDetail {
  return {
    ...toSummary(row, tags),
    description: row.description,
    clientToken: row.client_token,
    createdAt: toIso(row.created_at),
  };
}

function ensureTags(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ValidationError("tags", "必须是字符串数组");
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") throw new ValidationError("tags", "必须是字符串数组");
    const tag = item.trim();
    if (tag.length === 0) throw new ValidationError("tags", "标签不能为空");
    if (seen.has(tag)) throw new ValidationError("tags", `标签 ${tag} 重复`);
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

const PROXY_INPUT_FIELDS = ["type", "host", "port", "username", "password"] as const;

type NormalizedProxyValue = {
  type: HarnessProxyType;
  host: string;
  port: number;
  username: string | null;
  /** null 表示请求未提供新口令（省略/null/空字符串）。 */
  password: string | null;
};

type NormalizedProxy =
  | { kind: "absent" }
  | { kind: "clear" }
  | { kind: "set"; value: NormalizedProxyValue };

function normalizeProxyCredential(
  value: unknown,
  field: "proxy.username" | "proxy.password",
): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new ValidationError(field, "必须是字符串");
  if (!isValidProxyCredential(value)) {
    throw new ValidationError(field, "必须是 1–255 字节且不含控制字符");
  }
  return value;
}

function normalizeProxyInput(value: unknown): NormalizedProxy {
  if (value === undefined) return { kind: "absent" };
  if (value === null) return { kind: "clear" };
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError("proxy", "必须是对象或 null");
  }
  const record = value as Record<string, unknown>;
  const unknown = Object.keys(record).filter(
    (key) => !(PROXY_INPUT_FIELDS as readonly string[]).includes(key),
  );
  if (unknown.length > 0) {
    throw new ValidationError("proxy", `未知字段 ${unknown.join(", ")}`);
  }
  if (record.type !== "socks5" && record.type !== "http") {
    throw new ValidationError("proxy.type", "必须是 socks5 或 http");
  }
  if (!isValidProxyHost(record.host)) {
    throw new ValidationError("proxy.host", PROXY_HOST_INVALID_REASON);
  }
  const port = record.port;
  if (
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new ValidationError("proxy.port", "必须是 1..65535 的整数");
  }
  const username = normalizeProxyCredential(record.username, "proxy.username");
  const password = normalizeProxyCredential(record.password, "proxy.password");
  return {
    kind: "set",
    value: {
      type: record.type,
      host: record.host,
      port,
      username,
      password,
    },
  };
}

function resolveProxyValue(
  value: NormalizedProxyValue,
  existingPassword: string | null,
): HarnessProxy {
  if (value.username === null) {
    if (value.password !== null) {
      throw new ValidationError("proxy.username", "配置密码时必须提供用户名");
    }
    return {
      type: value.type,
      host: value.host,
      port: value.port,
      username: null,
      password: null,
    };
  }
  let password = value.password;
  if (password === null) {
    if (existingPassword === null) {
      throw new ValidationError(
        "proxy.password",
        "已设置用户名时必须提供密码（编辑时留空表示保留原口令）",
      );
    }
    password = existingPassword;
  }
  return {
    type: value.type,
    host: value.host,
    port: value.port,
    username: value.username,
    password,
  };
}

function resolveCreateProxy(normalized: NormalizedProxy): HarnessProxy | null {
  if (normalized.kind !== "set") return null;
  return resolveProxyValue(normalized.value, null);
}

function resolveUpdateProxy(
  normalized: NormalizedProxy,
  current: HarnessRootRow,
): HarnessProxy | null {
  if (normalized.kind === "absent") return proxyOfRow(current);
  if (normalized.kind === "clear") return null;
  return resolveProxyValue(normalized.value, current.proxy_password);
}

type NormalizedWrite = {
  name: string;
  kind: CreateHarness["kind"];
  address: string;
  accessMode: CreateHarness["accessMode"];
  description: string;
  concurrencyMax: number;
  queuePolicy: CreateHarness["queuePolicy"];
  tags: string[];
  proxy: NormalizedProxy;
};

function normalizeWrite(input: CreateHarness): NormalizedWrite {
  if (input === null || typeof input !== "object") {
    throw new ValidationError("body", "必须是对象");
  }
  const name = ensureText(input.name, "name", 80);
  const kind = ensureEnum(input.kind, "kind", ["container", "server", "desktop", "laptop"]);
  const address = ensureText(input.address, "address", 200);
  const accessMode = ensureEnum(input.accessMode, "accessMode", [
    "agent",
    "ssh",
    "container_registry",
  ]);
  const description = ensureOptionalText(input.description, "description", 500);
  if (
    typeof input.concurrencyMax !== "number" ||
    !Number.isInteger(input.concurrencyMax) ||
    input.concurrencyMax < 1
  ) {
    throw new ValidationError("concurrencyMax", "必须是不小于 1 的整数");
  }
  const queuePolicy = ensureEnum(input.queuePolicy, "queuePolicy", ["fifo", "priority"]);
  const tags = ensureTags(input.tags);
  const proxy = normalizeProxyInput(input.proxy);
  return {
    name,
    kind,
    address,
    accessMode,
    description,
    concurrencyMax: input.concurrencyMax,
    queuePolicy,
    tags,
    proxy,
  };
}

function normalizeEnabled(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new ValidationError("enabled", "必须是布尔值");
  return value;
}

type HarnessServiceContext = {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  guard: ReferenceGuard;
  actor: string;
  store: HarnessStore;
};

async function createHarness(
  ctx: HarnessServiceContext,
  input: CreateHarness,
  requestActor?: string,
  /** 仅开发期自注册在插入时带上 clientId；管理面 create 不传。 */
  clientId?: string,
): Promise<{ id: string; revision: number }> {
  const normalized = normalizeWrite(input);
  const enabled = normalizeEnabled(input.enabled) ?? true;
  const { proxy: normalizedProxy, ...write } = normalized;
  const proxy = resolveCreateProxy(normalizedProxy);
  const id = ctx.ids.next();
  const now = ctx.clock.now();
  const actorValue = requestActor ?? ctx.actor;
  try {
    await ctx.db.transaction(async (tx) => {
      await ctx.store.insertRoot(tx, {
        ...write,
        proxy,
        enabled,
        id,
        clientId: clientId ?? null,
        now,
        actor: actorValue,
      });
      await ctx.store.replaceTags(tx, id, normalized.tags);
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new NameConflictError(normalized.name);
    throw error;
  }
  return { id, revision: 1 };
}

async function updateHarness(
  ctx: HarnessServiceContext,
  id: string,
  revision: number,
  input: UpdateHarness,
  requestActor?: string,
): Promise<{ id: string; revision: number }> {
  const normalized = normalizeWrite(input);
  const { proxy: normalizedProxy, ...write } = normalized;
  const actorValue = requestActor ?? ctx.actor;
  const now = ctx.clock.now();
  try {
    return await ctx.db.transaction(async (tx) => {
      const current = await ctx.store.findRoot(tx, id, true);
      if (current === null) throw new NotFoundError("Harness", id);
      if (current.revision !== revision) {
        throw new RevisionConflictError(current.revision);
      }
      // 依赖旧口令的保留/清空语义在版本校验之后解析；旧 revision 始终返回 409。
      const proxy = resolveUpdateProxy(normalizedProxy, current);
      const changed = await ctx.store.updateRoot(tx, {
        ...write,
        proxy,
        id,
        revision,
        now,
        actor: actorValue,
      });
      if (changed === 0) {
        const latest = await ctx.store.findRoot(tx, id);
        throw new RevisionConflictError(latest?.revision ?? revision);
      }
      await ctx.store.replaceTags(tx, id, normalized.tags);
      return { id, revision: revision + 1 };
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new NameConflictError(normalized.name);
    throw error;
  }
}

/** 单行乐观锁写：写返回 0 时按「不存在」或「revision 过期」抛出。 */
async function applyRevisioned(
  ctx: HarnessServiceContext,
  id: string,
  revision: number,
  write: (tx: Db) => Promise<number>,
): Promise<{ id: string; revision: number }> {
  return ctx.db.transaction(async (tx) => {
    const changed = await write(tx);
    if (changed === 0) {
      const latest = await ctx.store.findRoot(tx, id);
      if (latest === null) throw new NotFoundError("Harness", id);
      throw new RevisionConflictError(latest.revision);
    }
    return { id, revision: revision + 1 };
  });
}

async function setHarnessEnabled(
  ctx: HarnessServiceContext,
  id: string,
  revision: number,
  enabled: boolean,
  requestActor?: string,
): Promise<{ id: string; revision: number }> {
  const enabledValue = ensureBoolean(enabled, "enabled");
  const now = ctx.clock.now();
  return applyRevisioned(ctx, id, revision, (tx) =>
    ctx.store.setEnabled({
      tx,
      id,
      revision,
      enabled: enabledValue,
      now,
      actor: requestActor ?? ctx.actor,
    }),
  );
}

const CLIENT_ID_PATTERN = /^[^\s\u0000-\u001f\u007f]{1,64}$/;
const CLIENT_TOKEN_PATTERN = /^[^\s\u0000-\u001f\u007f]{1,128}$/;

function ensureClientId(value: unknown): string {
  if (typeof value !== "string") throw new ValidationError("clientId", "必须是字符串");
  if (!CLIENT_ID_PATTERN.test(value)) {
    throw new ValidationError("clientId", "必须是 1–64 个非空白字符");
  }
  return value;
}

function ensureClientToken(value: unknown): string {
  if (typeof value !== "string") throw new ValidationError("token", "必须是字符串");
  if (!CLIENT_TOKEN_PATTERN.test(value)) {
    throw new ValidationError("token", "必须是 1–128 个非空白字符");
  }
  return value;
}

/** 唯一约束冲突按约束名分派：clientId 与 token 各有独立索引，名称冲突不在此路径。 */
function throwClientConflict(error: unknown, clientId: string): never {
  const constraint = isUniqueViolation(error) ? violationConstraint(error) : null;
  if (constraint === "harness_client_token_key") {
    throw new BindingConflictError("clientToken");
  }
  if (constraint === "harness_client_id_key") {
    throw new BindingConflictError("clientId", clientId);
  }
  throw error;
}

async function bindHarnessClient(
  ctx: HarnessServiceContext,
  id: string,
  revision: number,
  binding: HarnessClientBinding,
  requestActor?: string,
): Promise<{ id: string; revision: number }> {
  const clientId = ensureClientId(binding?.clientId);
  const token = ensureClientToken(binding?.token);
  const now = ctx.clock.now();
  try {
    return await applyRevisioned(ctx, id, revision, (tx) =>
      ctx.store.bindClient({
        tx,
        id,
        revision,
        clientId,
        token,
        now,
        actor: requestActor ?? ctx.actor,
      }),
    );
  } catch (error) {
    return throwClientConflict(error, clientId);
  }
}

async function unbindHarnessClient(
  ctx: HarnessServiceContext,
  id: string,
  revision: number,
  requestActor?: string,
): Promise<{ id: string; revision: number }> {
  const now = ctx.clock.now();
  return applyRevisioned(ctx, id, revision, (tx) =>
    ctx.store.unbindClient({
      tx,
      id,
      revision,
      now,
      actor: requestActor ?? ctx.actor,
    }),
  );
}

const AUTO_ENROLL_ACTOR = "auto-enroll";
const AUTO_ENROLL_ADDRESS = "auto";
const AUTO_ENROLL_DESCRIPTION = "执行面自动登记（开发期身份旁路）";
const AUTO_ENROLL_CONCURRENCY = 4;
const AUTO_ENROLL_NAME_ATTEMPTS = 5;

/** 自动登记用的名称：`clientId` 超长截断；冲突时追加 `-2`、`-3`…（`name` 唯一索引，上限 80 字）。 */
function autoEnrollName(base: string, attempt: number): string {
  if (attempt === 1) return base.slice(0, 80);
  const suffix = `-${attempt}`;
  return `${base.slice(0, 80 - suffix.length)}${suffix}`;
}

async function ensureHarnessNode(
  ctx: HarnessServiceContext,
  clientId: string,
  input: { address?: string; actor?: string } | undefined,
): Promise<{ id: string; created: boolean }> {
  const value = ensureClientId(clientId);
  const existing = await ctx.store.findByClientId(ctx.db, value);
  if (existing !== null) return { id: existing.id, created: false };

  const address = input?.address ?? AUTO_ENROLL_ADDRESS;
  const actor = input?.actor ?? AUTO_ENROLL_ACTOR;
  for (let attempt = 1; attempt <= AUTO_ENROLL_NAME_ATTEMPTS; attempt += 1) {
    try {
      const created = await createHarness(
        ctx,
        {
          name: autoEnrollName(value, attempt),
          kind: "container",
          address,
          accessMode: "agent",
          concurrencyMax: AUTO_ENROLL_CONCURRENCY,
          queuePolicy: "fifo",
          description: AUTO_ENROLL_DESCRIPTION,
        },
        actor,
        value,
      );
      return { id: created.id, created: true };
    } catch (error) {
      if (!(error instanceof NameConflictError)) throw error;
      // 并发登记：另一个请求刚写入同一 clientId，直接复用它。
      const raced = await ctx.store.findByClientId(ctx.db, value);
      if (raced !== null) return { id: raced.id, created: false };
    }
  }
  throw new NameConflictError(autoEnrollName(value, 1));
}

async function deleteHarness(
  ctx: HarnessServiceContext,
  id: string,
  revision: number,
): Promise<void> {
  const current = await ctx.store.findRoot(ctx.db, id);
  if (current === null) throw new NotFoundError("Harness", id);
  if (current.revision !== revision) throw new RevisionConflictError(current.revision);

  const references = await ctx.guard.check("harness", id);
  if (references.length > 0) {
    throw new ReferencedError({ type: "harness", id, name: current.name }, references);
  }
  try {
    await ctx.db.transaction(async (tx) => {
      const changed = await ctx.store.deleteRoot(tx, id, revision);
      if (changed === 0) {
        const latest = await ctx.store.findRoot(tx, id);
        if (latest === null) throw new NotFoundError("Harness", id);
        throw new RevisionConflictError(latest.revision);
      }
    });
  } catch (error) {
    if (isReferenceViolation(error)) {
      const latestReferences = await ctx.guard.check("harness", id);
      throw new ReferencedError(
        { type: "harness", id, name: current.name },
        latestReferences,
      );
    }
    throw error;
  }
}

export function createHarnessService(deps: HarnessDeps): HarnessService {
  const ctx: HarnessServiceContext = { ...deps, store: createHarnessStore() };

  return {
    create: (input, requestActor) => createHarness(ctx, input, requestActor),
    update: (id, revision, input, requestActor) =>
      updateHarness(ctx, id, revision, input, requestActor),
    setEnabled: (id, revision, enabled, requestActor) =>
      setHarnessEnabled(ctx, id, revision, enabled, requestActor),
    bindClient: (id, revision, binding, requestActor) =>
      bindHarnessClient(ctx, id, revision, binding, requestActor),
    unbindClient: (id, revision, requestActor) =>
      unbindHarnessClient(ctx, id, revision, requestActor),
    ensureNode: (clientId, input) => ensureHarnessNode(ctx, clientId, input),
    delete: (id, revision) => deleteHarness(ctx, id, revision),
  };
}

export function createHarnessRead(deps: { db: Db }): HarnessRead {
  const { db } = deps;
  const store = createHarnessStore();
  return {
    async list(query): Promise<Page<HarnessSummary>> {
      const { rows, total } = await store.listRoots(db, query);
      const items: HarnessSummary[] = [];
      for (const row of rows) {
        const tags = await store.tagsFor(db, row.id);
        items.push(toSummary(row, tags));
      }
      return {
        items,
        total,
        limit: query.page.limit,
        offset: query.page.offset,
      };
    },

    async get(id): Promise<HarnessDetail> {
      const row = await store.findRoot(db, id);
      if (row === null) throw new NotFoundError("Harness", id);
      const tags = await store.tagsFor(db, id);
      return toDetail(row, tags);
    },

    async getByClientId(clientId): Promise<HarnessSummary | null> {
      const row = await store.findByClientId(db, clientId);
      if (row === null) return null;
      const tags = await store.tagsFor(db, row.id);
      return toSummary(row, tags);
    },

    async listClientIds(): Promise<string[]> {
      return store.listDispatchableClientIds(db);
    },
    async clientToken(clientId): Promise<string | null> {
      const row = await db.one<{ client_token: string | null }>("select client_token from harness where client_id = $1", [clientId]);
      return row?.client_token ?? null;
    },
    async clientProxy(clientId): Promise<ClientProxyConfig | null> {
      return store.findProxyByClientId(db, clientId);
    },
  };
}

/** 节点目录端口实现；组合根注入 scheduler。 */
export function createHarnessNodeDirectory(read: HarnessRead): NodeDirectory {
  return {
    async isDispatchable(clientId) {
      const harness = await read.getByClientId(clientId);
      return harness !== null && harness.enabled;
    },
    async listClientIds() {
      return read.listClientIds();
    },
  };
}

/** 执行面凭据解析；组合根注入执行端端点。 */
export function createHarnessAuthenticator(deps: { db: Db }): ExecutorAuthenticator {
  const store = createHarnessStore();
  return {
    resolveClientId: (token) => store.findClientIdByToken(deps.db, token),
  };
}
