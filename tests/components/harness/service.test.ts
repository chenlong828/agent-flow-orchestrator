import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  BindingConflictError,
  NameConflictError,
  NotFoundError,
  ReferencedError,
  RevisionConflictError,
  ValidationError,
  normalizePageQuery,
} from "../../../src/core/kernel/index.ts";
import {
  createHarnessAuthenticator,
  createHarnessNodeDirectory,
  createHarnessRead,
  createHarnessService,
  type HarnessService,
} from "../../../src/components/harness/index.ts";
import { systemClock, uuidv7Ids } from "../../../src/core/platform/index.ts";
import { closeTestDb, getTestDb, resetBusinessData } from "../../helpers/test-db.ts";
import { fakeGuard } from "../../helpers/fakes.ts";

let service: HarnessService;
let read: ReturnType<typeof createHarnessRead>;
let guard = fakeGuard();

function createInput(name: string) {
  return {
    name,
    kind: "container" as const,
    address: "10.0.4.11:7801",
    accessMode: "container_registry" as const,
    description: "CI 构建容器池节点",
    concurrencyMax: 20,
    queuePolicy: "fifo" as const,
    tags: ["CICD", "构建", "测试"],
  };
}

beforeAll(async () => {
  const db = await getTestDb();
  guard = fakeGuard();
  service = createHarnessService({
    db,
    clock: systemClock,
    ids: uuidv7Ids,
    guard,
    actor: "tester",
  });
  read = createHarnessRead({ db });
});

beforeEach(async () => {
  await resetBusinessData();
  guard = fakeGuard();
  const db = await getTestDb();
  service = createHarnessService({
    db,
    clock: systemClock,
    ids: uuidv7Ids,
    guard,
    actor: "tester",
  });
});

afterAll(async () => {
  await closeTestDb();
});

describe("Harness 写入规则", () => {
  test("创建后 revision=1，运行时字段为 unknown/null，标签按输入顺序回读", async () => {
    const created = await service.create(createInput("build-01"));
    expect(created.revision).toBe(1);
    const detail = await read.get(created.id);
    expect(detail.name).toBe("build-01");
    expect(detail.enabled).toBe(true);
    expect(detail.health).toBe("unknown");
    expect(detail.lastHeartbeatAt).toBeNull();
    expect(detail.tags).toEqual(["CICD", "构建", "测试"]);
    expect(detail.revision).toBe(1);
    expect(detail.createdAt).toBe(detail.updatedAt);
  });

  test("名称大小写不敏感唯一，重复创建返回 name_conflict", async () => {
    await service.create(createInput("build-01"));
    const error = await service.create(createInput("BUILD-01")).catch((e) => e);
    expect(error).toBeInstanceOf(NameConflictError);
    expect(error.code).toBe("name_conflict");
  });

  test("非法枚举、并发上限与重复标签被拒绝", async () => {
    const badKind = await service
      .create({ ...createInput("x1"), kind: "vm" as never })
      .catch((e) => e);
    expect(badKind).toBeInstanceOf(ValidationError);
    expect(badKind.details.field).toBe("kind");

    const badAccessMode = await service
      .create({ ...createInput("x-access"), accessMode: "telnet" as never })
      .catch((e) => e);
    expect(badAccessMode).toBeInstanceOf(ValidationError);
    expect(badAccessMode.details.field).toBe("accessMode");

    const badQueuePolicy = await service
      .create({ ...createInput("x-queue"), queuePolicy: "lifo" as never })
      .catch((e) => e);
    expect(badQueuePolicy).toBeInstanceOf(ValidationError);
    expect(badQueuePolicy.details.field).toBe("queuePolicy");

    const badConcurrency = await service
      .create({ ...createInput("x2"), concurrencyMax: 0 })
      .catch((e) => e);
    expect(badConcurrency).toBeInstanceOf(ValidationError);
    expect(badConcurrency.details.field).toBe("concurrencyMax");

    const duplicateTags = await service
      .create({ ...createInput("x3"), tags: ["a", "a"] })
      .catch((e) => e);
    expect(duplicateTags).toBeInstanceOf(ValidationError);
    expect(duplicateTags.details.field).toBe("tags");
  });

  test("更新整体替换标签并递增 revision，旧 revision 返回当前值", async () => {
    const created = await service.create(createInput("build-01"));
    const result = await service.update(created.id, 1, {
      ...createInput("build-01"),
      kind: "server",
      tags: ["调试"],
    });
    expect(result.revision).toBe(2);
    const detail = await read.get(created.id);
    expect(detail.kind).toBe("server");
    expect(detail.tags).toEqual(["调试"]);

    const stale = await service
      .update(created.id, 1, createInput("build-01"))
      .catch((e) => e);
    expect(stale).toBeInstanceOf(RevisionConflictError);
    expect(stale.details.currentRevision).toBe(2);
  });

  test("启停只改 enabled 与 revision，不级联其他字段", async () => {
    const created = await service.create(createInput("build-01"));
    const result = await service.setEnabled(created.id, 1, false);
    expect(result.revision).toBe(2);
    const detail = await read.get(created.id);
    expect(detail.enabled).toBe(false);
    expect(detail.name).toBe("build-01");
    expect(detail.tags).toEqual(["CICD", "构建", "测试"]);
  });

  test("更新改名冲突返回 name_conflict，原标签与 revision 不被改写", async () => {
    const first = await service.create(createInput("build-01"));
    await service.create(createInput("build-02"));

    const error = await service
      .update(first.id, 1, createInput("BUILD-02"))
      .catch((e) => e);
    expect(error).toBeInstanceOf(NameConflictError);
    expect(error.code).toBe("name_conflict");

    const after = await read.get(first.id);
    expect(after.name).toBe("build-01");
    expect(after.revision).toBe(1);
    expect(after.tags).toEqual(["CICD", "构建", "测试"]);
  });

  test("启停拒绝非布尔值，未知资源 404，旧 revision 409", async () => {
    const badValue = await service
      .setEnabled("0191f2f0-0000-7000-8000-000000000000", 1, "false" as never)
      .catch((e) => e);
    expect(badValue).toBeInstanceOf(ValidationError);
    expect(badValue.details.field).toBe("enabled");

    const missing = await service
      .setEnabled("0191f2f0-0000-7000-8000-000000000000", 1, false)
      .catch((e) => e);
    expect(missing).toBeInstanceOf(NotFoundError);

    const created = await service.create(createInput("build-01"));
    await service.setEnabled(created.id, 1, false);
    const stale = await service.setEnabled(created.id, 1, true).catch((e) => e);
    expect(stale).toBeInstanceOf(RevisionConflictError);
    expect(stale.details.currentRevision).toBe(2);
  });

  test("删除未知资源 404，旧 revision 409", async () => {
    const missing = await service
      .delete("0191f2f0-0000-7000-8000-000000000000", 1)
      .catch((e) => e);
    expect(missing).toBeInstanceOf(NotFoundError);

    const created = await service.create(createInput("build-01"));
    const stale = await service.delete(created.id, 2).catch((e) => e);
    expect(stale).toBeInstanceOf(RevisionConflictError);
    expect(stale.details.currentRevision).toBe(1);
    expect((await read.get(created.id)).revision).toBe(1);
  });

  test("被引用时拒绝删除，并返回引用列表", async () => {
    const created = await service.create(createInput("build-01"));
    guard = fakeGuard([{ type: "tool", id: "tool-1", name: "trace_call_chain" }]);
    const db = await getTestDb();
    service = createHarnessService({
      db,
      clock: systemClock,
      ids: uuidv7Ids,
      guard,
      actor: "tester",
    });
    const error = await service.delete(created.id, 1).catch((e) => e);
    expect(error).toBeInstanceOf(ReferencedError);
    expect(error.code).toBe("referenced");
    expect(error.details.references).toEqual([
      { type: "tool", id: "tool-1", name: "trace_call_chain" },
    ]);
    expect(error.details.asset).toEqual({
      type: "harness",
      id: created.id,
      name: "build-01",
    });
    expect((await read.get(created.id)).revision).toBe(1);
  });

  test("无引用时删除成功，标签随聚合级联删除", async () => {
    const created = await service.create(createInput("build-01"));
    await service.delete(created.id, 1);
    const error = await read.get(created.id).catch((e) => e);
    expect(error).toBeInstanceOf(NotFoundError);

    const db = await getTestDb();
    const rows = await db.query("select 1 from harness_tag where harness_id = $1", [
      created.id,
    ]);
    expect(rows.length).toBe(0);
  });
});

describe("Harness 读契约", () => {
  test("列表按名称、类型、启停、健康筛选，并返回正确总数", async () => {
    const build = await service.create({ ...createInput("build-01"), kind: "container" });
    await service.create({ ...createInput("build-02"), kind: "container" });
    const agent = await service.create({ ...createInput("agent-07"), kind: "server" });
    await service.setEnabled(agent.id, 1, false);
    const db = await getTestDb();
    await db.query("update harness set health = $1 where id = $2", ["online", build.id]);

    const byKind = await read.list({
      kind: "container",
      page: normalizePageQuery(),
    });
    expect(byKind.total).toBe(2);
    expect(byKind.items.map((item) => item.name).sort()).toEqual(["build-01", "build-02"]);

    const byQuery = await read.list({ q: "AGENT", page: normalizePageQuery() });
    expect(byQuery.total).toBe(1);
    expect(byQuery.items[0]?.name).toBe("agent-07");

    const disabled = await read.list({ enabled: false, page: normalizePageQuery() });
    expect(disabled.total).toBe(1);
    expect(disabled.items[0]?.name).toBe("agent-07");

    const online = await read.list({ health: "online", page: normalizePageQuery() });
    expect(online.total).toBe(1);
    expect(online.items[0]?.name).toBe("build-01");
  });

  test("列表分页与名称排序稳定，详情不含 toolCount", async () => {
    await service.create(createInput("c"));
    await service.create(createInput("a"));
    await service.create(createInput("b"));
    const page = await read.list({ page: normalizePageQuery(2, 1), sort: "name" });
    expect(page.total).toBe(3);
    expect(page.limit).toBe(2);
    expect(page.offset).toBe(1);
    expect(page.items.map((item) => item.name)).toEqual(["b", "c"]);
    expect("toolCount" in (page.items[0] as object)).toBe(false);
  });

  test("详情返回 description 与 createdAt，不存在返回 not_found", async () => {
    const created = await service.create(createInput("build-01"));
    const detail = await read.get(created.id);
    expect(detail.description).toBe("CI 构建容器池节点");
    expect(detail.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const missing = await read.get("0191f2f0-0000-7000-8000-000000000000").catch((e) => e);
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(missing.code).toBe("not_found");
  });
});

describe("Harness 执行节点登记", () => {
  test("登记节点同时写入 clientId 与凭据，详情回读、列表不返回凭据", async () => {
    const created = await service.create(createInput("build-01"));
    const bound = await service.bindClient(created.id, 1, {
      clientId: "build-node-01",
      token: "tok-build-01",
    });
    expect(bound).toEqual({ id: created.id, revision: 2 });

    const detail = await read.get(created.id);
    expect(detail.clientId).toBe("build-node-01");
    expect(detail.clientToken).toBe("tok-build-01");
    expect(detail.revision).toBe(2);

    const page = await read.list({ page: normalizePageQuery() });
    expect(page.items[0]?.clientId).toBe("build-node-01");
    expect("clientToken" in (page.items[0] as object)).toBe(false);
  });

  test("解绑清空 clientId 与凭据；本就未绑定时解绑仍成功并递增 revision", async () => {
    const created = await service.create(createInput("build-01"));
    await service.bindClient(created.id, 1, {
      clientId: "build-node-01",
      token: "tok-build-01",
    });
    await service.unbindClient(created.id, 2);
    const unbound = await read.get(created.id);
    expect(unbound.clientId).toBeNull();
    expect(unbound.clientToken).toBeNull();
    expect(unbound.revision).toBe(3);

    await service.unbindClient(created.id, 3);
    const again = await read.get(created.id);
    expect(again.clientId).toBeNull();
    expect(again.revision).toBe(4);
  });

  test("同一 clientId 被第二个 Harness 绑定返回 binding_conflict，旧值不变", async () => {
    const first = await service.create(createInput("build-01"));
    const second = await service.create(createInput("build-02"));
    await service.bindClient(first.id, 1, { clientId: "node-a", token: "tok-a" });

    const error = await service
      .bindClient(second.id, 1, { clientId: "node-a", token: "tok-b" })
      .catch((e) => e);
    expect(error).toBeInstanceOf(BindingConflictError);
    expect(error.code).toBe("binding_conflict");
    expect(error.details).toEqual({ field: "clientId", clientId: "node-a" });
    expect((await read.get(second.id)).clientId).toBeNull();
  });

  test("凭据被第二个节点使用返回 binding_conflict，且不回显 token 值", async () => {
    const first = await service.create(createInput("build-01"));
    const second = await service.create(createInput("build-02"));
    await service.bindClient(first.id, 1, { clientId: "node-a", token: "shared-token" });

    const error = await service
      .bindClient(second.id, 1, { clientId: "node-b", token: "shared-token" })
      .catch((e) => e);
    expect(error).toBeInstanceOf(BindingConflictError);
    expect(error.details).toEqual({ field: "clientToken" });
    expect(JSON.stringify(error.details)).not.toContain("shared-token");
    expect(error.message).not.toContain("shared-token");
  });

  test("clientId 与 token 的形状校验：空白、超长、非字符串均被拒绝", async () => {
    const created = await service.create(createInput("build-01"));
    const cases: { binding: { clientId: string; token: string }; field: string }[] = [
      { binding: { clientId: "", token: "tok" }, field: "clientId" },
      { binding: { clientId: "has space", token: "tok" }, field: "clientId" },
      { binding: { clientId: "x".repeat(65), token: "tok" }, field: "clientId" },
      { binding: { clientId: "node-a", token: "" }, field: "token" },
      { binding: { clientId: "node-a", token: "has space" }, field: "token" },
      { binding: { clientId: "node-a", token: "x".repeat(129) }, field: "token" },
    ];
    for (const { binding, field } of cases) {
      const error = await service.bindClient(created.id, 1, binding).catch((e) => e);
      expect(error).toBeInstanceOf(ValidationError);
      expect(error.details.field).toBe(field);
    }
    expect((await read.get(created.id)).revision).toBe(1);
  });

  test("未知 Harness 与旧 revision 分别返回 not_found 与 revision_conflict", async () => {
    const missing = await service
      .bindClient("0191f2f0-0000-7000-8000-000000000000", 1, {
        clientId: "node-a",
        token: "tok-a",
      })
      .catch((e) => e);
    expect(missing).toBeInstanceOf(NotFoundError);

    const created = await service.create(createInput("build-01"));
    const stale = await service
      .bindClient(created.id, 9, { clientId: "node-a", token: "tok-a" })
      .catch((e) => e);
    expect(stale).toBeInstanceOf(RevisionConflictError);
    expect(stale.details.currentRevision).toBe(1);
  });

  test("getByClientId 命中已登记节点，未登记返回 null", async () => {
    const created = await service.create(createInput("build-01"));
    await service.bindClient(created.id, 1, { clientId: "node-a", token: "tok-a" });
    const found = await read.getByClientId("node-a");
    expect(found?.id).toBe(created.id);
    expect("clientToken" in (found as object)).toBe(false);
    expect(await read.getByClientId("node-missing")).toBeNull();
  });

  test("节点目录端口：启用且已绑定才可派发，停用与解绑后不可派发", async () => {
    const db = await getTestDb();
    const directory = createHarnessNodeDirectory(read);
    const created = await service.create(createInput("build-01"));
    expect(await directory.isDispatchable("node-a")).toBe(false);

    await service.bindClient(created.id, 1, { clientId: "node-a", token: "tok-a" });
    expect(await directory.isDispatchable("node-a")).toBe(true);
    expect(await directory.listClientIds()).toEqual(["node-a"]);

    await service.setEnabled(created.id, 2, false);
    expect(await directory.isDispatchable("node-a")).toBe(false);
    expect(await directory.listClientIds()).toEqual([]);

    await service.setEnabled(created.id, 3, true);
    await service.unbindClient(created.id, 4);
    expect(await directory.isDispatchable("node-a")).toBe(false);
  });

  test("凭据解析：已登记 token 返回 clientId，未知 token 与解绑后的 token 返回 null", async () => {
    const db = await getTestDb();
    const authenticate = createHarnessAuthenticator({ db });
    const created = await service.create(createInput("build-01"));
    await service.bindClient(created.id, 1, { clientId: "node-a", token: "tok-a" });

    expect(await authenticate.resolveClientId("tok-a")).toBe("node-a");
    expect(await authenticate.resolveClientId("tok-unknown")).toBeNull();

    await service.unbindClient(created.id, 2);
    expect(await authenticate.resolveClientId("tok-a")).toBeNull();
  });
});

describe("Harness 开发期自注册（ensureNode）", () => {
  test("未知 clientId 建默认节点行；重复调用幂等、不新增行", async () => {
    const first = await service.ensureNode("dev-node-01");
    expect(first.created).toBe(true);

    const detail = await read.get(first.id);
    expect(detail).toMatchObject({
      name: "dev-node-01",
      kind: "container",
      address: "auto",
      accessMode: "agent",
      concurrencyMax: 4,
      queuePolicy: "fifo",
      enabled: true,
      clientId: "dev-node-01",
      clientToken: null,
    });

    const again = await service.ensureNode("dev-node-01");
    expect(again).toEqual({ id: first.id, created: false });
    const page = await read.list({ page: normalizePageQuery() });
    expect(page.total).toBe(1);
  });

  test("上报地址写入首次登记；已存在行不被修改（含停用状态）", async () => {
    const created = await service.ensureNode("dev-node-02", {
      address: "10.0.4.13:7801",
    });
    expect((await read.get(created.id)).address).toBe("10.0.4.13:7801");

    await service.setEnabled(created.id, 1, false);
    const second = await service.ensureNode("dev-node-02", {
      address: "10.0.9.9:9000",
    });
    expect(second).toEqual({ id: created.id, created: false });
    const detail = await read.get(created.id);
    expect(detail.address).toBe("10.0.4.13:7801");
    expect(detail.enabled).toBe(false);
    expect(detail.revision).toBe(2);
  });

  test("与已有资产同名时追加后缀，不覆盖、不报错", async () => {
    const manual = await service.create(createInput("dev-node-03"));
    const enrolled = await service.ensureNode("dev-node-03");
    expect(enrolled.created).toBe(true);
    expect(enrolled.id).not.toBe(manual.id);

    const enrolledDetail = await read.get(enrolled.id);
    expect(enrolledDetail.name).toBe("dev-node-03-2");
    expect(enrolledDetail.clientId).toBe("dev-node-03");
    expect((await read.get(manual.id)).clientId).toBeNull();
  });

  test("clientId 形状非法时拒绝，不建行", async () => {
    for (const value of ["", "has space", "x".repeat(65)]) {
      const error = await service.ensureNode(value).catch((e) => e);
      expect(error).toBeInstanceOf(ValidationError);
      expect(error.details).toEqual({ field: "clientId", reason: "必须是 1–64 个非空白字符" });
    }
    const page = await read.list({ page: normalizePageQuery() });
    expect(page.total).toBe(0);
  });

  test("自动登记的节点可被派发；停用后不可派发", async () => {
    const db = await getTestDb();
    const directory = createHarnessNodeDirectory(read);
    const created = await service.ensureNode("dev-node-04");
    expect(await directory.isDispatchable("dev-node-04")).toBe(true);

    await service.setEnabled(created.id, 1, false);
    expect(await directory.isDispatchable("dev-node-04")).toBe(false);
    expect(await directory.listClientIds()).toEqual([]);
    void db;
  });
});

describe("Harness 代理配置（REQ-0114）", () => {
  const HOST_REASON =
    "必须是 1–255 个字符的主机名或 IP，且不能含空白、控制字符或 / \\ @ ? # [ ]";
  const PROXY_PASSWORD = "proxy-pass-placeholder";
  const NEW_PASSWORD = "proxy-pass-new-placeholder";

  function proxyInput(overrides: Record<string, unknown> = {}) {
    return {
      type: "socks5" as const,
      host: "127.0.0.1",
      port: 1080,
      username: "demo-user",
      password: PROXY_PASSWORD,
      ...overrides,
    };
  }

  test("TC-PRX-002 Harness 代理校验与口令设置/保留/清空语义", async () => {
    const created = await service.create({
      ...createInput("proxy-basic"),
      proxy: proxyInput(),
    });
    expect((await read.get(created.id)).proxy).toEqual({
      type: "socks5",
      host: "127.0.0.1",
      port: 1080,
      username: "demo-user",
      passwordSet: true,
    });
    const bound = await service.bindClient(created.id, 1, {
      clientId: "client-proxy-1",
      token: "token-proxy-1",
    });
    expect(bound.revision).toBe(2);
    const rawProxy = await read.clientProxy("client-proxy-1");
    expect(rawProxy).toEqual({
      type: "socks5",
      host: "127.0.0.1",
      port: 1080,
      username: "demo-user",
      password: PROXY_PASSWORD,
    });

    // 更新时省略 proxy 键：配置与原口令完全保留。
    const keep = await service.update(created.id, 2, {
      ...createInput("proxy-basic"),
      description: "保留代理",
    });
    expect(keep.revision).toBe(3);
    expect((await read.get(created.id)).proxy).toMatchObject({
      type: "socks5",
      host: "127.0.0.1",
      port: 1080,
      username: "demo-user",
      passwordSet: true,
    });
    expect(await read.clientProxy("client-proxy-1")).toEqual(rawProxy);

    // 只改 host/port，带用户名但省略口令：保留原口令。
    const hostChanged = await service.update(created.id, 3, {
      ...createInput("proxy-basic"),
      proxy: { type: "http", host: "proxy.example.com", port: 3128, username: "demo-user" },
    });
    expect(hostChanged.revision).toBe(4);
    expect(await read.clientProxy("client-proxy-1")).toEqual({
      type: "http",
      host: "proxy.example.com",
      port: 3128,
      username: "demo-user",
      password: PROXY_PASSWORD,
    });

    // 用户名变更但不提供口令：沿用原口令（编辑时留空表示不修改）。
    const userChanged = await service.update(created.id, 4, {
      ...createInput("proxy-basic"),
      proxy: {
        type: "http",
        host: "proxy.example.com",
        port: 3128,
        username: "demo-user-2",
        password: "",
      },
    });
    expect(userChanged.revision).toBe(5);
    expect(await read.clientProxy("client-proxy-1")).toEqual({
      type: "http",
      host: "proxy.example.com",
      port: 3128,
      username: "demo-user-2",
      password: PROXY_PASSWORD,
    });

    // 提供新口令：替换存储口令，响应仍只有 passwordSet。
    const rotated = await service.update(created.id, 5, {
      ...createInput("proxy-basic"),
      proxy: proxyInput({
        type: "socks5",
        host: "::1",
        port: 65535,
        username: "demo-user-2",
        password: NEW_PASSWORD,
      }),
    });
    expect(rotated.revision).toBe(6);
    const rotatedDetail = await read.get(created.id);
    expect(rotatedDetail.proxy).toEqual({
      type: "socks5",
      host: "::1",
      port: 65535,
      username: "demo-user-2",
      passwordSet: true,
    });
    expect(JSON.stringify(rotatedDetail)).not.toContain(PROXY_PASSWORD);
    expect(JSON.stringify(rotatedDetail)).not.toContain(NEW_PASSWORD);
    expect(await read.clientProxy("client-proxy-1")).toEqual({
      type: "socks5",
      host: "::1",
      port: 65535,
      username: "demo-user-2",
      password: NEW_PASSWORD,
    });

    // username 为空/null 且不提供口令：移除认证（代理类型/主机/端口保留）。
    const clearedAuth = await service.update(created.id, 6, {
      ...createInput("proxy-basic"),
      proxy: { type: "socks5", host: "::1", port: 65535, username: null },
    });
    expect(clearedAuth.revision).toBe(7);
    expect((await read.get(created.id)).proxy).toEqual({
      type: "socks5",
      host: "::1",
      port: 65535,
      username: null,
      passwordSet: false,
    });
    expect(await read.clientProxy("client-proxy-1")).toEqual({
      type: "socks5",
      host: "::1",
      port: 65535,
      username: null,
      password: null,
    });

    // 再提供用户名但不带口令（当前无已存口令）：拒绝。
    const missingPassword = await service
      .update(created.id, 7, {
        ...createInput("proxy-basic"),
        proxy: { type: "socks5", host: "::1", port: 65535, username: "demo-user" },
      })
      .catch((e) => e);
    expect(missingPassword).toBeInstanceOf(ValidationError);
    expect(missingPassword.details).toEqual({
      field: "proxy.password",
      reason: "已设置用户名时必须提供密码（编辑时留空表示保留原口令）",
    });

    // proxy: null 清空全部代理列。
    const cleared = await service.update(created.id, 7, {
      ...createInput("proxy-basic"),
      proxy: null,
    });
    expect(cleared.revision).toBe(8);
    expect((await read.get(created.id)).proxy).toBeNull();
    expect(await read.clientProxy("client-proxy-1")).toBeNull();

    // 列表视图包含代理摘要且不含口令。
    const withProxy = await service.create({
      ...createInput("proxy-list"),
      proxy: proxyInput(),
    });
    const list = await read.list({ q: "proxy-list", page: normalizePageQuery() });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]?.id).toBe(withProxy.id);
    expect(list.items[0]?.proxy).toEqual({
      type: "socks5",
      host: "127.0.0.1",
      port: 1080,
      username: "demo-user",
      passwordSet: true,
    });
    expect(JSON.stringify(list)).not.toContain(PROXY_PASSWORD);
  });

  test("代理输入校验：类型/host/port/认证字段与错误文案精确", async () => {
    const cases: { proxy: unknown; field: string; reason: string }[] = [
      { proxy: "socks5://127.0.0.1:1080", field: "proxy", reason: "必须是对象或 null" },
      { proxy: ["127.0.0.1"], field: "proxy", reason: "必须是对象或 null" },
      { proxy: { ...proxyInput(), url: "http://x" }, field: "proxy", reason: "未知字段 url" },
      { proxy: { ...proxyInput(), type: "socks4" }, field: "proxy.type", reason: "必须是 socks5 或 http" },
      { proxy: { type: "socks5", host: "", port: 1080 }, field: "proxy.host", reason: HOST_REASON },
      { proxy: { type: "socks5", host: "bad host", port: 1080 }, field: "proxy.host", reason: HOST_REASON },
      { proxy: { type: "socks5", host: "bad/host", port: 1080 }, field: "proxy.host", reason: HOST_REASON },
      { proxy: { type: "socks5", host: "[::1]", port: 1080 }, field: "proxy.host", reason: HOST_REASON },
      { proxy: { type: "socks5", host: "a:b", port: 1080 }, field: "proxy.host", reason: HOST_REASON },
      { proxy: { type: "socks5", host: 123, port: 1080 }, field: "proxy.host", reason: HOST_REASON },
      { proxy: { type: "socks5", host: "127.0.0.1", port: 0 }, field: "proxy.port", reason: "必须是 1..65535 的整数" },
      { proxy: { type: "socks5", host: "127.0.0.1", port: 65536 }, field: "proxy.port", reason: "必须是 1..65535 的整数" },
      { proxy: { type: "socks5", host: "127.0.0.1", port: 1.5 }, field: "proxy.port", reason: "必须是 1..65535 的整数" },
      { proxy: { type: "socks5", host: "127.0.0.1", port: "1080" }, field: "proxy.port", reason: "必须是 1..65535 的整数" },
      { proxy: { type: "socks5", host: "127.0.0.1" }, field: "proxy.port", reason: "必须是 1..65535 的整数" },
      { proxy: { ...proxyInput(), username: 42 }, field: "proxy.username", reason: "必须是字符串" },
      { proxy: { ...proxyInput(), password: true }, field: "proxy.password", reason: "必须是字符串" },
      { proxy: { ...proxyInput(), username: "bad\tuser" }, field: "proxy.username", reason: "必须是 1–255 字节且不含控制字符" },
      { proxy: { ...proxyInput(), username: "u".repeat(256) }, field: "proxy.username", reason: "必须是 1–255 字节且不含控制字符" },
      { proxy: { ...proxyInput(), password: "p".repeat(256) }, field: "proxy.password", reason: "必须是 1–255 字节且不含控制字符" },
      { proxy: { ...proxyInput(), password: "bad\u007fpass" }, field: "proxy.password", reason: "必须是 1–255 字节且不含控制字符" },
      { proxy: { type: "socks5", host: "127.0.0.1", port: 1080, username: "demo-user" }, field: "proxy.password", reason: "已设置用户名时必须提供密码（编辑时留空表示保留原口令）" },
      { proxy: { type: "socks5", host: "127.0.0.1", port: 1080, username: null, password: "secret-placeholder" }, field: "proxy.username", reason: "配置密码时必须提供用户名" },
    ];
    for (const [index, item] of cases.entries()) {
      const error = await service
        .create({ ...createInput(`proxy-invalid-${index}`), proxy: item.proxy as never })
        .catch((e) => e);
      expect(error).toBeInstanceOf(ValidationError);
      expect(error.details).toEqual({ field: item.field, reason: item.reason });
      expect(error.message).toBe(`字段 ${item.field} 不合法：${item.reason}`);
      expect(error.message).not.toContain("secret-placeholder");
      expect(error.message).not.toContain(PROXY_PASSWORD);
    }
    const page = await read.list({ page: normalizePageQuery() });
    expect(page.total).toBe(0);
  });

  test("代理更新在版本校验后解析：旧 revision 返回 409 而非口令校验 400", async () => {
    const created = await service.create({
      ...createInput("proxy-stale"),
      proxy: proxyInput(),
    });
    const staleValid = await service
      .update(created.id, 9, {
        ...createInput("proxy-stale"),
        proxy: proxyInput(),
      })
      .catch((e) => e);
    expect(staleValid).toBeInstanceOf(RevisionConflictError);
    expect(staleValid.details.currentRevision).toBe(1);

    // 依赖旧口令的请求（缺 password）在旧 revision 下也先返回 409。
    const staleDependent = await service
      .update(created.id, 9, {
        ...createInput("proxy-stale"),
        proxy: { type: "http", host: "127.0.0.1", port: 8080, username: "demo-user" },
      })
      .catch((e) => e);
    expect(staleDependent).toBeInstanceOf(RevisionConflictError);
    expect(staleDependent.details.currentRevision).toBe(1);
    expect(await read.clientProxy("__none__")).toBeNull();
  });

  test("clientProxy 查询：未绑定/未配置/自动登记为 null；启停与绑定不清代理", async () => {
    const noProxy = await service.create(createInput("proxy-none"));
    await service.bindClient(noProxy.id, 1, { clientId: "client-none", token: "token-none" });
    expect(await read.clientProxy("client-none")).toBeNull();
    expect(await read.clientProxy("unknown-client")).toBeNull();

    const withProxy = await service.create({
      ...createInput("proxy-bound"),
      proxy: proxyInput(),
    });
    await service.bindClient(withProxy.id, 1, {
      clientId: "client-bound",
      token: "token-bound",
    });
    const before = await read.clientProxy("client-bound");
    expect(before).toEqual({
      type: "socks5",
      host: "127.0.0.1",
      port: 1080,
      username: "demo-user",
      password: PROXY_PASSWORD,
    });

    const disabled = await service.setEnabled(withProxy.id, 2, false);
    expect(disabled.revision).toBe(3);
    expect(await read.clientProxy("client-bound")).toEqual(before);

    const unbound = await service.unbindClient(withProxy.id, 3);
    expect(unbound.revision).toBe(4);
    expect(await read.clientProxy("client-bound")).toBeNull();
    expect((await read.get(withProxy.id)).proxy).toMatchObject({
      username: "demo-user",
      passwordSet: true,
    });

    // 重新绑定后仍是原代理；自动登记节点默认无代理。
    await service.bindClient(withProxy.id, 4, {
      clientId: "client-bound-2",
      token: "token-bound-2",
    });
    expect(await read.clientProxy("client-bound-2")).toEqual(before);
    const enrolled = await service.ensureNode("client-enrolled");
    expect((await read.get(enrolled.id)).proxy).toBeNull();
    expect(await read.clientProxy("client-enrolled")).toBeNull();

    // 创建请求 proxy: null 清空语义等同未配置。
    const explicitNull = await service.create({
      ...createInput("proxy-explicit-null"),
      proxy: null,
    });
    expect((await read.get(explicitNull.id)).proxy).toBeNull();
  });
});
