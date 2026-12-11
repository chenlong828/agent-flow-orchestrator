import { NotFoundError, toIso, type Page } from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";
import { expertStore, type ExpertRootRow } from "./store.ts";
import type {
  ExpertDetail,
  ExpertQuery,
  ExpertRead,
  ExpertReference,
  ExpertSummary,
} from "./types.ts";

function toSummary(row: ExpertRootRow, persona: string[], skillIds: string[]): ExpertSummary {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    role: row.role,
    enabled: row.enabled,
    persona,
    duty: row.duty,
    skillCount: row.skill_count,
    refCount: 0,
    skillIds,
    revision: row.revision,
    updatedAt: toIso(row.updated_at),
  };
}

export function createExpertRead(deps: { db: Db }): ExpertRead {
  const { db } = deps;

  return {
    async list(query: ExpertQuery): Promise<Page<ExpertSummary>> {
      const { rows, total } = await expertStore.listRoots(db, query);
      const [persona, skillIds] = await Promise.all([
        expertStore.personaForExperts(
          db,
          rows.map((row) => row.id),
        ),
        expertStore.skillIdsForExperts(
          db,
          rows.map((row) => row.id),
        ),
      ]);
      return {
        items: rows.map((row) =>
          toSummary(row, persona.get(row.id) ?? [], skillIds.get(row.id) ?? []),
        ),
        total,
        limit: query.page.limit,
        offset: query.page.offset,
      };
    },

    async get(id): Promise<ExpertDetail> {
      const [row, persona, skillIds] = await Promise.all([
        expertStore.findRoot(db, id),
        expertStore.personaFor(db, id),
        expertStore.skillIdsFor(db, id),
      ]);
      if (row === null) throw new NotFoundError("专家", id);
      return {
        ...toSummary(row, persona, skillIds),
        createdAt: toIso(row.created_at),
      };
    },

    async listExpertsUsingSkill(skillId): Promise<ExpertReference[]> {
      return expertStore.listUsingSkill(db, skillId);
    },

    async listExpertsUsingSkills(skillIds): Promise<Map<string, ExpertReference[]>> {
      return expertStore.listUsingSkills(db, skillIds);
    },

    async statuses(expertIds): Promise<Record<string, boolean>> {
      return expertStore.statuses(db, expertIds);
    },
  };
}
