import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  ClientObservabilityHttpError,
  ClientObservabilityProxyError,
  ClientObservabilityUnavailableError,
  type ClientWorkspaceFiles,
} from "../../../src/core/kernel/index.ts";
import { createHealth, systemClock, uuidv7Ids } from "../../../src/core/platform/index.ts";
import { createClientWorkspaceService } from "../../../src/components/client-workspace/index.ts";
import { createHttpApp } from "../../../src/components/http-gateway/index.ts";
import type { ClientPresenceView, SchedulerPresenceRead } from "../../../src/components/scheduler/index.ts";
import { call, callRaw, createTestContext, type TestContext } from "../../helpers/app.ts";
import { closeTestDb, resetBusinessData } from "../../helpers/test-db.ts";

const CLIENT_ID = "client-workspace-test";
const HOME = "/Users/tester";
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let ctx: TestContext;

type Calls = {
  list: { clientId: string; path?: string }[];
  read: { clientId: string; path: string }[];
  raw: { clientId: string; path: string }[];
  create: { clientId: string; path: string }[];
};

function makeFiles(): { files: ClientWorkspaceFiles; calls: Calls } {
  const calls: Calls = { list: [], read: [], raw: [], create: [] };
  return {
    calls,
    files: {
      listDirectory: async (input) => {
        calls.list.push({ ...input });
        return {
          home: HOME,
          path: input.path ?? HOME,
          entries: [{ name: "projects", type: "dir", sizeBytes: null, modifiedAt: "2026-12-19T00:00:00Z" }],
          truncated: false,
        };
      },
      readWorkspaceFile: async (input) => {
        calls.read.push({ ...input });
        return {
          path: input.path,
          name: "readme.md",
          sizeBytes: 3,
          modifiedAt: "2026-12-19T00:00:00Z",
          content: "hi\n",
          encoding: "utf-8",
          binary: false,
          truncated: false,
        };
      },
      readWorkspaceFileRaw: async (input) => {
        calls.raw.push({ ...input });
        const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        return {
          stream: new Response(bytes).body as ReadableStream<Uint8Array>,
          sizeBytes: bytes.byteLength,
          mediaType: "image/png",
        };
      },
      createDirectory: async (input) => {
        calls.create.push({ ...input });
        return { path: input.path };
      },
    },
  };
}

function seenPresence(
  capabilities: string[] = ["workspace-files"],
): Pick<SchedulerPresenceRead, "presence"> {
  return {
    presence: async (clientIds) =>
      clientIds.map((clientId) => ({
        clientId,
        lastPollAt: "2026-12-19T00:00:00Z",
        free: 1,
        running: 0,
        capabilities,
      })),
  };
}

function makeApp(input: {
  files: ClientWorkspaceFiles;
  presence: Pick<SchedulerPresenceRead, "presence">;
}) {
  const clientWorkspaceService = createClientWorkspaceService({
    db: ctx.db,
    clock: systemClock,
    ids: uuidv7Ids,
    actor: "tester",
    harnessRead: ctx.harnessRead,
    presence: input.presence,
    clientFiles: input.files,
  });
  return createHttpApp({
    catalog: ctx.catalog,
    backend: ctx.backend,
    harnessService: ctx.harnessService,
    toolService: ctx.toolService,
    skillDraftService: ctx.skillDraftService,
    skillImportService: ctx.skillImportService,
    expertService: ctx.expertService,
    workflowService: ctx.workflowService,
    bundleService: ctx.bundleService,
    runService: ctx.runService,
    clientWorkspaceService,
    health: createHealth(ctx.db),
    actor: "tester",
  });
}

beforeAll(async () => {
  ctx = await createTestContext();
});

beforeEach(async () => {
  await resetBusinessData();
  const created = await ctx.harnessService.create({
    name: "workspace-node",
    kind: "container",
    address: "127.0.0.1:17890",
    accessMode: "agent",
    concurrencyMax: 1,
    queuePolicy: "fifo",
  });
  await ctx.harnessService.bindClient(created.id, created.revision, {
    clientId: CLIENT_ID,
    token: "token-workspace-test",
  });
});

afterAll(async () => {
  await closeTestDb();
});

describe("SCN-0310 客户端工作区发现与登记", () => {
  test("TC-CWS-001 从 home 列目录、按绝对路径列目录并读取文本", async () => {
    const { files, calls } = makeFiles();
    const app = makeApp({ files, presence: seenPresence() });

    const home = await call(app, "GET", `/api/v1/clients/${CLIENT_ID}/files`);
    expect(home.status).toBe(200);
    expect(home.body).toEqual({
      home: HOME,
      path: HOME,
      entries: [
        { name: "projects", type: "dir", sizeBytes: null, modifiedAt: "2026-12-19T00:00:00Z" },
      ],
      truncated: false,
    });
    expect(calls.list).toEqual([{ clientId: CLIENT_ID }]);

    const dir = await call(
      app,
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files?path=${encodeURIComponent("/Users/tester/projects")}`,
    );
    expect(dir.status).toBe(200);
    expect(dir.body.path).toBe("/Users/tester/projects");
    expect(calls.list[1]).toEqual({
      clientId: CLIENT_ID,
      path: "/Users/tester/projects",
    });

    const content = await call(
      app,
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files/content?path=${encodeURIComponent("/Users/tester/projects/readme.md")}`,
    );
    expect(content.status).toBe(200);
    expect(content.body).toMatchObject({
      path: "/Users/tester/projects/readme.md",
      name: "readme.md",
      content: "hi\n",
      encoding: "utf-8",
      binary: false,
      truncated: false,
    });
    expect(calls.read).toEqual([
      { clientId: CLIENT_ID, path: "/Users/tester/projects/readme.md" },
    ]);
  });

  test("TC-CWS-002 建目录、登记、列出与解除登记都不删目录", async () => {
    const { files, calls } = makeFiles();
    const app = makeApp({ files, presence: seenPresence() });
    const path = "/Users/tester/new-workspace";

    const made = await call(app, "POST", `/api/v1/clients/${CLIENT_ID}/directories`, {
      body: { path },
    });
    expect(made.status).toBe(201);
    expect(made.body).toEqual({ path });
    expect(calls.create).toEqual([{ clientId: CLIENT_ID, path }]);

    const registered = await call(app, "POST", `/api/v1/clients/${CLIENT_ID}/workspaces`, {
      body: { name: "新工作区", path },
    });
    expect(registered.status).toBe(201);
    expect(registered.body).toMatchObject({
      clientId: CLIENT_ID,
      name: "新工作区",
      path,
      createdBy: "tester",
    });
    expect(registered.body.id).toMatch(UUID_PATTERN);
    expect(registered.body.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const listed = await call(app, "GET", `/api/v1/clients/${CLIENT_ID}/workspaces`);
    expect(listed.status).toBe(200);
    expect(listed.body.items).toHaveLength(1);
    expect(listed.body.items[0]).toMatchObject({
      id: registered.body.id,
      name: "新工作区",
      path,
    });
    expect(calls.create).toHaveLength(1);
    expect(calls.list).toHaveLength(0);
    expect(calls.read).toHaveLength(0);

    const removed = await call(
      app,
      "DELETE",
      `/api/v1/clients/${CLIENT_ID}/workspaces/${registered.body.id}`,
    );
    expect(removed.status).toBe(204);
    const after = await call(app, "GET", `/api/v1/clients/${CLIENT_ID}/workspaces`);
    expect(after.body).toEqual({ items: [] });
    expect(calls.create).toHaveLength(1);
  });

  test("TC-CWS-003 登记只存元数据；client 未连接/无能力时目录操作被拒", async () => {
    const { files, calls } = makeFiles();
    let seen = false;
    let capabilities: string[] = [];
    const presence: Pick<SchedulerPresenceRead, "presence"> = {
      presence: async (clientIds) =>
        clientIds.map((clientId): ClientPresenceView => ({
          clientId,
          lastPollAt: seen ? "2026-12-19T00:00:00Z" : null,
          free: 1,
          running: 0,
          capabilities,
        })),
    };
    const app = makeApp({ files, presence });

    const registered = await call(app, "POST", `/api/v1/clients/${CLIENT_ID}/workspaces`, {
      body: { name: "离线工作区", path: "/Users/tester/offline" },
    });
    expect(registered.status).toBe(201);
    expect(calls.list).toHaveLength(0);
    expect(calls.read).toHaveLength(0);
    expect(calls.create).toHaveLength(0);

    const listed = await call(app, "GET", `/api/v1/clients/${CLIENT_ID}/workspaces`);
    expect(listed.status).toBe(200);
    expect(listed.body.items[0].path).toBe("/Users/tester/offline");

    const notSeen = await call(app, "GET", `/api/v1/clients/${CLIENT_ID}/files`);
    expect(notSeen.status).toBe(409);
    expect(notSeen.body.error).toMatchObject({
      code: "client_unsupported",
      details: { capability: "workspace-files", reason: "client_not_seen" },
    });

    seen = true;
    const noCapability = await call(app, "GET", `/api/v1/clients/${CLIENT_ID}/files`);
    expect(noCapability.status).toBe(409);
    expect(noCapability.body.error.details).toMatchObject({
      capability: "workspace-files",
      reason: "capability_missing",
    });

    capabilities = ["workspace-files"];
    const ok = await call(app, "GET", `/api/v1/clients/${CLIENT_ID}/files`);
    expect(ok.status).toBe(200);
    expect(calls.list).toHaveLength(1);
  });

  test("TC-CWS-005 API-70 图片原始字节、能力门禁与 client 错误映射", async () => {
    const path = "/Users/tester/picture.png";
    const expected = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const { files, calls } = makeFiles();
    const app = makeApp({
      files,
      presence: seenPresence(["workspace-files", "file-preview-images"]),
    });

    const response = await callRaw(
      app,
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files/raw?path=${encodeURIComponent(path)}`,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-length")).toBe("8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toBe(
      `inline; filename*=UTF-8''picture.png`,
    );
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual(expected);
    expect(calls.raw).toEqual([{ clientId: CLIENT_ID, path }]);

    // 只声明 file-preview-images 时也可读取；不额外要求 workspace-files。
    const previewOnly = makeApp({
      files: makeFiles().files,
      presence: seenPresence(["file-preview-images"]),
    });
    const previewOnlyResponse = await callRaw(
      previewOnly,
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files/raw?path=${encodeURIComponent(path)}`,
    );
    expect(previewOnlyResponse.status).toBe(200);

    const missing = makeApp({
      files: makeFiles().files,
      presence: seenPresence(["workspace-files"]),
    });
    const noCapability = await call(
      missing,
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files/raw?path=${encodeURIComponent(path)}`,
    );
    expect(noCapability.status).toBe(409);
    expect(noCapability.body.error).toMatchObject({
      code: "client_unsupported",
      details: { capability: "file-preview-images", reason: "capability_missing" },
    });

    const notSeen = makeApp({
      files: makeFiles().files,
      presence: {
        presence: async (clientIds) =>
          clientIds.map((clientId) => ({
            clientId,
            lastPollAt: null,
            free: 1,
            running: 0,
            capabilities: [],
          })),
      },
    });
    const unseen = await call(
      notSeen,
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files/raw?path=${encodeURIComponent(path)}`,
    );
    expect(unseen.status).toBe(409);
    expect(unseen.body.error.details).toMatchObject({
      capability: "file-preview-images",
      reason: "client_not_seen",
    });

    const missingPath = await call(
      app,
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files/raw`,
    );
    expect(missingPath.status).toBe(400);
    expect(missingPath.body.error.code).toBe("validation_error");

    const unsupportedFiles = makeFiles().files;
    unsupportedFiles.readWorkspaceFileRaw = async () => {
      throw new ClientObservabilityHttpError(415, "unsupported_file", "不支持的图片类型");
    };
    const unsupported = await call(
      makeApp({
        files: unsupportedFiles,
        presence: seenPresence(["workspace-files", "file-preview-images"]),
      }),
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files/raw?path=${encodeURIComponent(path)}`,
    );
    expect(unsupported.status).toBe(415);
    expect(unsupported.body.error.code).toBe("unsupported_file");

    const tooLargeFiles = makeFiles().files;
    tooLargeFiles.readWorkspaceFileRaw = async () => {
      throw new ClientObservabilityHttpError(413, "payload_too_large", "图片过大");
    };
    const tooLarge = await call(
      makeApp({
        files: tooLargeFiles,
        presence: seenPresence(["workspace-files", "file-preview-images"]),
      }),
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files/raw?path=${encodeURIComponent(path)}`,
    );
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body.error.code).toBe("payload_too_large");
  });

  test("TC-CWS-004 未知 client、非法输入、重复与 client 错误映射", async () => {
    const { files } = makeFiles();
    const app = makeApp({ files, presence: seenPresence() });

    const unknown = await call(app, "GET", "/api/v1/clients/client-missing/workspaces");
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe("not_found");

    const relative = await call(
      app,
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files?path=relative`,
    );
    expect(relative.status).toBe(400);
    expect(relative.body.error.code).toBe("validation_error");
    expect(relative.body.error.details.field).toBe("path");

    const noContentPath = await call(
      app,
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files/content`,
    );
    expect(noContentPath.status).toBe(400);
    expect(noContentPath.body.error.code).toBe("validation_error");

    const blankName = await call(app, "POST", `/api/v1/clients/${CLIENT_ID}/workspaces`, {
      body: { name: "   ", path: "/Users/tester/x" },
    });
    expect(blankName.status).toBe(400);
    expect(blankName.body.error.details.field).toBe("name");

    const unnormalized = await call(app, "POST", `/api/v1/clients/${CLIENT_ID}/workspaces`, {
      body: { name: "ok", path: "/Users/tester/../x" },
    });
    expect(unnormalized.status).toBe(400);
    expect(unnormalized.body.error.details.field).toBe("path");

    const unknownField = await call(app, "POST", `/api/v1/clients/${CLIENT_ID}/workspaces`, {
      body: { name: "ok", path: "/Users/tester/x", extra: true },
    });
    expect(unknownField.status).toBe(400);
    expect(unknownField.body.error.code).toBe("validation_error");

    const first = await call(app, "POST", `/api/v1/clients/${CLIENT_ID}/workspaces`, {
      body: { name: "repeat", path: "/Users/tester/repeat" },
    });
    expect(first.status).toBe(201);
    const duplicateName = await call(app, "POST", `/api/v1/clients/${CLIENT_ID}/workspaces`, {
      body: { name: "repeat", path: "/Users/tester/other" },
    });
    expect(duplicateName.status).toBe(409);
    expect(duplicateName.body.error).toMatchObject({
      code: "workspace_conflict",
      details: { field: "name" },
    });
    const duplicatePath = await call(app, "POST", `/api/v1/clients/${CLIENT_ID}/workspaces`, {
      body: { name: "other", path: "/Users/tester/repeat" },
    });
    expect(duplicatePath.status).toBe(409);
    expect(duplicatePath.body.error).toMatchObject({
      code: "workspace_conflict",
      details: { field: "path" },
    });

    const missingWorkspace = await call(
      app,
      "DELETE",
      `/api/v1/clients/${CLIENT_ID}/workspaces/0191f2f0-0000-7000-8000-000000000999`,
    );
    expect(missingWorkspace.status).toBe(404);
    expect(missingWorkspace.body.error.code).toBe("not_found");

    files.listDirectory = async () => {
      throw new ClientObservabilityHttpError(403, "file_permission_denied", "无读权限");
    };
    const denied = await call(app, "GET", `/api/v1/clients/${CLIENT_ID}/files`);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("file_permission_denied");

    files.readWorkspaceFile = async () => {
      throw new ClientObservabilityHttpError(404, "file_not_found", "文件不存在");
    };
    const missingFile = await call(
      app,
      "GET",
      `/api/v1/clients/${CLIENT_ID}/files/content?path=${encodeURIComponent("/Users/tester/missing.md")}`,
    );
    expect(missingFile.status).toBe(404);
    expect(missingFile.body.error.code).toBe("file_not_found");

    files.createDirectory = async () => {
      throw new ClientObservabilityHttpError(409, "path_exists", "目录已存在");
    };
    const exists = await call(app, "POST", `/api/v1/clients/${CLIENT_ID}/directories`, {
      body: { path: "/Users/tester/existing" },
    });
    expect(exists.status).toBe(409);
    expect(exists.body.error.code).toBe("path_exists");

    files.listDirectory = async () => {
      throw new ClientObservabilityUnavailableError("client 不可达");
    };
    const unavailable = await call(app, "GET", `/api/v1/clients/${CLIENT_ID}/files`);
    expect(unavailable.status).toBe(504);
    expect(unavailable.body.error.code).toBe("client_observability_unavailable");

    files.listDirectory = async () => {
      throw new ClientObservabilityProxyError(
        "代理不可达（socks5 127.0.0.1:1080，ECONNREFUSED）",
        { type: "socks5", host: "127.0.0.1", port: 1080, stage: "proxy_unreachable" },
      );
    };
    const proxyFailed = await call(app, "GET", `/api/v1/clients/${CLIENT_ID}/files`);
    expect(proxyFailed.status).toBe(504);
    expect(proxyFailed.body.error).toMatchObject({
      code: "client_observability_unavailable",
      message: "代理不可达（socks5 127.0.0.1:1080，ECONNREFUSED）",
      details: {
        proxy: {
          type: "socks5",
          host: "127.0.0.1",
          port: 1080,
          stage: "proxy_unreachable",
        },
      },
    });
  });
});
