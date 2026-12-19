import { toIso } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import type { Workspace } from "./types.ts";

export type WorkspaceRow = {
  id: string;
  client_id: string;
  name: string;
  path: string;
  created_at: Date | string;
  created_by: string | null;
};

export type InsertWorkspaceRow = {
  id: string;
  clientId: string;
  name: string;
  path: string;
  now: Date;
  createdBy: string | null;
};

const COLUMNS = "id, client_id, name, path, created_at, created_by";

export function toWorkspace(row: WorkspaceRow): Workspace {
  return {
    id: row.id,
    clientId: row.client_id,
    name: row.name,
    path: row.path,
    createdAt: toIso(row.created_at),
    createdBy: row.created_by,
  };
}

export type WorkspaceStore = {
  findByClientAndName(clientId: string, name: string): Promise<WorkspaceRow | null>;
  findByClientAndPath(clientId: string, path: string): Promise<WorkspaceRow | null>;
  listByClient(clientId: string): Promise<WorkspaceRow[]>;
  insert(input: InsertWorkspaceRow): Promise<WorkspaceRow>;
  deleteByClientAndId(clientId: string, id: string): Promise<string | null>;
};

export function createWorkspaceStore(db: Db): WorkspaceStore {
  return {
    findByClientAndName: (clientId, name) =>
      db.one<WorkspaceRow>(
        `select ${COLUMNS} from workspace where client_id = $1 and name = $2`,
        [clientId, name],
      ),
    findByClientAndPath: (clientId, path) =>
      db.one<WorkspaceRow>(
        `select ${COLUMNS} from workspace where client_id = $1 and path = $2`,
        [clientId, path],
      ),
    listByClient: (clientId) =>
      db.query<WorkspaceRow>(
        `select ${COLUMNS} from workspace
          where client_id = $1
          order by created_at asc, id asc`,
        [clientId],
      ),
    insert: (input) =>
      db.one<WorkspaceRow>(
        `insert into workspace (id, client_id, name, path, created_at, created_by)
         values ($1, $2, $3, $4, $5, $6)
         returning ${COLUMNS}`,
        [input.id, input.clientId, input.name, input.path, input.now, input.createdBy],
      ) as Promise<WorkspaceRow>,
    deleteByClientAndId: async (clientId, id) => {
      const row = await db.one<{ id: string }>(
        `delete from workspace where client_id = $1 and id = $2 returning id`,
        [clientId, id],
      );
      return row === null ? null : row.id;
    },
  };
}
