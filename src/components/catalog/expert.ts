import { NotFoundError, type Page, type Reference } from "../../core/kernel/index.ts";
import type { ExpertSummary } from "../expert/index.ts";
import { toReferences } from "./context.ts";
import type {
  CatalogDeps,
  ExpertDetailView,
  ExpertListItem,
  ExpertListQuery,
  ExpertSkillPreviewView,
  ExpertSkillSummaryView,
} from "./types.ts";
import { categoryMap, requireCategoryLabel } from "./skill.ts";

export async function listExpertsUsingSkillReferences(
  ctx: CatalogDeps,
  skillId: string,
): Promise<Reference[]> {
  const experts = await ctx.expertRead.listExpertsUsingSkill(skillId);
  return toReferences("expert", experts);
}

function projectExpertCore(expert: ExpertSummary, refCount: number) {
  return {
    id: expert.id,
    name: expert.name,
    color: expert.color,
    role: expert.role,
    enabled: expert.enabled,
    persona: expert.persona,
    skillCount: expert.skillCount,
    refCount,
  };
}

function previewSkillIds(experts: ExpertSummary[]): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const expert of experts) {
    for (const skillId of expert.skillIds.slice(0, 3)) {
      if (seen.has(skillId)) continue;
      seen.add(skillId);
      ids.push(skillId);
    }
  }
  return ids;
}

function skillPreviews(
  skillIds: string[],
  summaries: Map<string, { id: string; name: string }>,
): ExpertSkillPreviewView[] {
  return skillIds.slice(0, 3).map((skillId) => {
    const skill = summaries.get(skillId);
    if (skill === undefined) throw new NotFoundError("Skill", skillId);
    return { id: skill.id, name: skill.name };
  });
}

async function skillSummaries(
  ctx: CatalogDeps,
  labels: Map<string, string>,
  skillIds: string[],
): Promise<ExpertSkillSummaryView[]> {
  const skills = await ctx.skillRead.getSummaries(skillIds);
  return skills.map((skill) => ({
    id: skill.id,
    name: skill.name,
    categoryCode: skill.categoryCode,
    categoryLabel: requireCategoryLabel(labels, skill.categoryCode),
    description: skill.description,
  }));
}

export async function listExperts(
  ctx: CatalogDeps,
  query: ExpertListQuery,
): Promise<Page<ExpertListItem>> {
  const { workflowIds, ...filters } = query;
  const expertIds =
    workflowIds === undefined || workflowIds.length === 0
      ? undefined
      : await ctx.workflowRead.listExpertIdsByWorkflows(workflowIds);
  if (expertIds !== undefined && expertIds.length === 0) {
    return {
      items: [],
      total: 0,
      limit: query.page.limit,
      offset: query.page.offset,
    };
  }
  const page = await ctx.expertRead.list(
    expertIds === undefined ? filters : { ...filters, ids: expertIds },
  );
  const [counts, previews] = await Promise.all([
    ctx.workflowRead.countByExperts(page.items.map((expert) => expert.id)),
    ctx.skillRead.getSummaries(previewSkillIds(page.items)),
  ]);
  const previewById = new Map(previews.map((skill) => [skill.id, skill]));
  const items: ExpertListItem[] = page.items.map((expert) => ({
    ...projectExpertCore(expert, counts[expert.id] ?? 0),
    skills: skillPreviews(expert.skillIds, previewById),
    revision: expert.revision,
    updatedAt: expert.updatedAt,
  }));
  return { ...page, items };
}

export async function getExpert(ctx: CatalogDeps, id: string): Promise<ExpertDetailView> {
  const [expert, categories, counts] = await Promise.all([
    ctx.expertRead.get(id),
    ctx.skillRead.listCategories(),
    ctx.workflowRead.countByExperts([id]),
  ]);
  const labels = categoryMap(categories);
  const skills = await skillSummaries(ctx, labels, expert.skillIds);
  return {
    ...projectExpertCore(expert, counts[id] ?? 0),
    revision: expert.revision,
    updatedAt: expert.updatedAt,
    duty: expert.duty,
    skills,
    createdAt: expert.createdAt,
  };
}
