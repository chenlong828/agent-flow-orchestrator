import {
  ClientUnsupportedError,
  NotFoundError,
  ValidationError,
  WorkspaceConflictError,
  ensureClientId,
  type ClientWorkspaceFiles,
  type Clock,
  type IdGenerator,
} from "../../core/kernel/index.ts";
import { isUniqueViolation, violationConstraint, type Db } from "../../core/platform/index.ts";
import type { HarnessRead } from "../harness/index.ts";
import type { SchedulerPresenceRead } from "../scheduler/index.ts";
import { createWorkspaceStore, toWorkspace, type WorkspaceStore } from "./store.ts";
import {
  ensureWorkspaceId,
  ensureWorkspaceName,
  ensureWorkspacePath,
} from "./validate.ts";
import type { ClientWorkspaceService, Workspace } from "./types.ts";

const CAPABILITY = "workspace-files";
const PREVIEW_IMAGE_CAPABILITY = "file-preview-images";

export type ClientWorkspaceDeps = {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  actor: string;
  /** client 注册与归属的唯一来源：Harness 的 clientId 绑定。 */
  harnessRead: Pick<HarnessRead, "getByClientId">;
  /** client 是否已 poll 与能力声明；由 scheduler 的 presence 提供。 */
  presence: Pick<SchedulerPresenceRead, "presence">;
  /** client 文件面端口；由 CMP-observability-client 实现。 */
  clientFiles: ClientWorkspaceFiles;
};

async function requireClient(deps: ClientWorkspaceDeps, clientId: string): Promise<void> {
  const harness = await deps.harnessRead.getByClientId(clientId);
  if (harness === null) throw new NotFoundError("客户端", clientId);
}

async function requireCapability(
  deps: ClientWorkspaceDeps,
  clientId: string,
  capability = CAPABILITY,
): Promise<void> {
  const [presence] = await deps.presence.presence([clientId]);
  if (presence === undefined || presence.lastPollAt === null) {
    throw new ClientUnsupportedError(capability, "client_not_seen");
  }
  if (!(presence.capabilities ?? []).includes(capability)) {
    throw new ClientUnsupportedError(capability, "capability_missing");
  }
}

function conflictFieldOf(error: unknown): "name" | "path" | null {
  if (!isUniqueViolation(error)) return null;
  const constraint = violationConstraint(error) ?? "";
  if (constraint.includes("path")) return "path";
  if (constraint.includes("name")) return "name";
  return null;
}

async function insertWorkspace(
  store: WorkspaceStore,
  deps: ClientWorkspaceDeps,
  input: { clientId: string; name: string; path: string; actor: string | undefined },
): Promise<Workspace> {
  if ((await store.findByClientAndName(input.clientId, input.name)) !== null) {
    throw new WorkspaceConflictError("name", input.name);
  }
  if ((await store.findByClientAndPath(input.clientId, input.path)) !== null) {
    throw new WorkspaceConflictError("path", input.path);
  }
  try {
    const row = await store.insert({
      id: deps.ids.next(),
      clientId: input.clientId,
      name: input.name,
      path: input.path,
      now: deps.clock.now(),
      createdBy: input.actor ?? deps.actor,
    });
    return toWorkspace(row);
  } catch (error) {
    const field = conflictFieldOf(error);
    if (field === "name") throw new WorkspaceConflictError("name", input.name);
    if (field === "path") throw new WorkspaceConflictError("path", input.path);
    throw error;
  }
}

export function createClientWorkspaceService(deps: ClientWorkspaceDeps): ClientWorkspaceService {
  const store = createWorkspaceStore(deps.db);

  return {
    list: async (clientId) => {
      const client = ensureClientId(clientId);
      await requireClient(deps, client);
      const rows = await store.listByClient(client);
      return rows.map(toWorkspace);
    },

    register: async (input) => {
      if (input === null || typeof input !== "object") {
        throw new ValidationError("body", "必须是对象");
      }
      const clientId = ensureClientId(input.clientId);
      const name = ensureWorkspaceName(input.name);
      const path = ensureWorkspacePath(input.path);
      await requireClient(deps, clientId);
      return insertWorkspace(store, deps, {
        clientId,
        name,
        path,
        actor: typeof input.actor === "string" ? input.actor : undefined,
      });
    },

    unregister: async (input) => {
      if (input === null || typeof input !== "object") {
        throw new ValidationError("body", "必须是对象");
      }
      const clientId = ensureClientId(input.clientId);
      const workspaceId = ensureWorkspaceId(input.workspaceId);
      await requireClient(deps, clientId);
      const deleted = await store.deleteByClientAndId(clientId, workspaceId);
      if (deleted === null) throw new NotFoundError("工作区", workspaceId);
    },

    listDirectory: async (input) => {
      const clientId = ensureClientId(input.clientId);
      const path = input.path === undefined || input.path === ""
        ? undefined
        : ensureWorkspacePath(input.path);
      await requireClient(deps, clientId);
      await requireCapability(deps, clientId);
      return deps.clientFiles.listDirectory(
        path === undefined ? { clientId } : { clientId, path },
      );
    },

    readFile: async (input) => {
      const clientId = ensureClientId(input.clientId);
      const path = ensureWorkspacePath(input.path);
      await requireClient(deps, clientId);
      await requireCapability(deps, clientId);
      return deps.clientFiles.readWorkspaceFile({ clientId, path });
    },

    readFileRaw: async (input) => {
      const clientId = ensureClientId(input.clientId);
      const path = ensureWorkspacePath(input.path);
      await requireClient(deps, clientId);
      await requireCapability(deps, clientId, PREVIEW_IMAGE_CAPABILITY);
      const result = await deps.clientFiles.readWorkspaceFileRaw({ clientId, path });
      return { path, name: path.split("/").at(-1) ?? "", ...result };
    },

    createDirectory: async (input) => {
      const clientId = ensureClientId(input.clientId);
      const path = ensureWorkspacePath(input.path);
      await requireClient(deps, clientId);
      await requireCapability(deps, clientId);
      return deps.clientFiles.createDirectory({ clientId, path });
    },
  };
}
