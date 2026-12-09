import {
  MultiFieldValidationError,
  NameConflictError,
  ValidationError,
} from "../../core/kernel/index.ts";
import type {
  ValidationIssue,
  WorkflowDsl,
  WorkflowGraph,
  WorkflowNode,
} from "../workflow/index.ts";
import type { ExpertDetail } from "../expert/index.ts";
import type { SkillImportService, SkillSummary } from "../skill/index.ts";
import { parseManifest } from "./manifest.ts";
import { readArchive, writeArchive, type BundleArchive } from "./zip.ts";
import type {
  BundleCreatedExpert,
  BundleCreatedSkill,
  BundleDeps,
  BundleExportResult,
  BundleExpert,
  BundleGraph,
  BundleImportResult,
  BundleManifest,
  BundleNode,
  BundleSkill,
  WorkflowBundleService,
} from "./types.ts";

export function createWorkflowBundleService(deps: BundleDeps): WorkflowBundleService {
  return {
    exportBundle: (workflowId) => exportBundle(deps, workflowId),
    importBundle: (data, actor) => importBundle(deps, data, actor),
  };
}

type SkillClosure = {
  skills: BundleSkill[];
  packages: Map<string, Uint8Array>;
  keyById: Map<string, string>;
};

type ExpertClosure = {
  experts: BundleExpert[];
  keyById: Map<string, string>;
};

async function exportBundle(
  deps: BundleDeps,
  workflowId: string,
): Promise<BundleExportResult> {
  const dsl = await deps.workflow.exportDsl(workflowId);
  const closure = await collectClosure(deps, dsl.nodes);
  const skillClosure = await collectSkills(deps, closure.skillIds);
  const expertClosure = buildExperts(closure.experts, skillClosure.keyById);
  const graph = buildExportGraph(dsl, expertClosure.keyById);
  const manifest: BundleManifest = {
    bundleVersion: 1,
    exportedAt: deps.clock.now().toISOString(),
    workflow: {
      name: dsl.metadata.name,
      type: dsl.metadata.type,
      description: dsl.metadata.description,
      graph,
    },
    experts: expertClosure.experts,
    skills: skillClosure.skills,
  };
  return {
    fileName: `workflow-${workflowId}.zip`,
    data: writeArchive(manifest, skillClosure.packages),
    bundleVersion: 1,
    workflowName: dsl.metadata.name,
  };
}

async function collectClosure(
  deps: BundleDeps,
  nodes: WorkflowDsl["nodes"],
): Promise<{ experts: ExpertDetail[]; skillIds: string[] }> {
  const expertIds: string[] = [];
  const expertSeen = new Set<string>();
  for (const node of nodes) {
    if (node.expertId === null || expertSeen.has(node.expertId)) continue;
    expertSeen.add(node.expertId);
    expertIds.push(node.expertId);
  }

  const experts: ExpertDetail[] = [];
  const skillIds: string[] = [];
  const skillSeen = new Set<string>();
  for (const id of expertIds) {
    const expert = await deps.experts.get(id);
    experts.push(expert);
    for (const skillId of expert.skillIds) {
      if (skillSeen.has(skillId)) continue;
      skillSeen.add(skillId);
      skillIds.push(skillId);
    }
  }
  return { experts, skillIds };
}

async function collectSkills(deps: BundleDeps, skillIds: string[]): Promise<SkillClosure> {
  const keyById = new Map<string, string>();
  const skills: BundleSkill[] = [];
  const packages = new Map<string, Uint8Array>();
  for (const [index, skillId] of skillIds.entries()) {
    const summary: SkillSummary = await deps.skills.getSummary(skillId);
    const pkg = await deps.skills.getPackage(skillId);
    const key = `s${index + 1}`;
    keyById.set(skillId, key);
    skills.push({
      key,
      name: summary.name,
      slug: summary.slug,
      categoryCode: summary.categoryCode,
      tags: summary.tags,
      enabled: summary.enabled,
      package: `skills/${key}.zip`,
    });
    packages.set(key, pkg.data);
  }
  return { skills, packages, keyById };
}

function buildExperts(
  details: ExpertDetail[],
  skillKeyById: Map<string, string>,
): ExpertClosure {
  const keyById = new Map<string, string>();
  const experts = details.map((expert, index): BundleExpert => {
    const key = `e${index + 1}`;
    keyById.set(expert.id, key);
    return {
      key,
      name: expert.name,
      color: expert.color,
      role: expert.role,
      enabled: expert.enabled,
      duty: expert.duty,
      persona: expert.persona,
      skillKeys: expert.skillIds.map((skillId) => {
        const skillKey = skillKeyById.get(skillId);
        if (skillKey === undefined) {
          throw new ValidationError("experts", `专家 ${expert.id} 引用的 Skill 未导出`);
        }
        return skillKey;
      }),
    };
  });
  return { experts, keyById };
}

function buildExportGraph(
  dsl: WorkflowDsl,
  expertKeyById: Map<string, string>,
): BundleGraph {
  const nodes: BundleNode[] = dsl.nodes.map((node) => {
    const { expertId, ...rest } = node;
    if (expertId === null) return { ...rest, expertKey: null };
    const expertKey = expertKeyById.get(expertId);
    if (expertKey === undefined) {
      throw new ValidationError("workflow.graph.nodes", "专家引用不完整");
    }
    return { ...rest, expertKey };
  });
  return {
    stages: dsl.stages,
    nodes,
    edges: dsl.edges,
    ...(dsl.layout?.viewport === undefined ? {} : { viewport: dsl.layout.viewport }),
  };
}

async function importBundle(
  deps: BundleDeps,
  data: Uint8Array,
  requestActor?: string,
): Promise<BundleImportResult> {
  const actor = requestActor ?? deps.actor;
  const archive = readArchive(data);
  const manifest = parseManifest(archive.manifest);
  await preflight(deps, archive, manifest);

  const warnings: ValidationIssue[] = [];
  const skills = await createSkills(deps, manifest, archive, actor, warnings);
  const experts = await createExperts(deps, manifest, skills.idByKey, actor, warnings);
  const graph = buildImportGraph(manifest, experts.idByKey);

  const report = await deps.workflow.validate(graph);
  if (report.errors.length > 0) throw new MultiFieldValidationError(report.errors);
  warnings.push(...report.warnings);

  const imported = await importWorkflow(deps, manifest, graph, actor);
  warnings.push(...imported.warnings);
  if (imported.name !== manifest.workflow.name) {
    warnings.push({
      code: "renamed",
      path: "workflow.name",
      message: `工作流重命名为 ${imported.name}`,
    });
  }
  return {
    workflowId: imported.id,
    workflowName: imported.name,
    created: { skills: skills.created, experts: experts.created },
    warnings,
  };
}

async function preflight(
  deps: BundleDeps,
  archive: BundleArchive,
  manifest: BundleManifest,
): Promise<void> {
  const categories = new Set(
    (await deps.skills.listCategories()).map((category) => category.code),
  );
  for (const skill of manifest.skills) {
    const pkg = archive.packages.get(skill.key);
    if (pkg === undefined) {
      throw new ValidationError("skills", `缺少 Skill 包：${skill.key}`);
    }
    const info = await deps.skillImport.inspectPackage(pkg);
    if (info.slug !== skill.slug) {
      throw new ValidationError("skills", `Skill ${skill.key} 的 slug 与包内不一致`);
    }
    if (!categories.has(skill.categoryCode)) {
      throw new ValidationError("skills.categoryCode", `分类不存在：${skill.categoryCode}`);
    }
  }
  if (archive.packages.size !== manifest.skills.length) {
    throw new ValidationError("skills", "Skill 包数量与 manifest 不一致");
  }
}

async function createSkills(
  deps: BundleDeps,
  manifest: BundleManifest,
  archive: BundleArchive,
  actor: string,
  warnings: ValidationIssue[],
): Promise<{ idByKey: Map<string, string>; created: BundleCreatedSkill[] }> {
  const idByKey = new Map<string, string>();
  const created: BundleCreatedSkill[] = [];
  for (const [index, skill] of manifest.skills.entries()) {
    const pkg = archive.packages.get(skill.key);
    if (pkg === undefined) throw new ValidationError("skills", `缺少 Skill 包：${skill.key}`);
    const result = await importSkill(deps.skillImport, skill, pkg, actor);
    idByKey.set(skill.key, result.id);
    created.push({ key: skill.key, id: result.id, name: result.name, slug: result.slug });
    if (result.name !== skill.name || result.slug !== skill.slug) {
      warnings.push({
        code: "renamed",
        path: `skills[${index}]`,
        message: `Skill 重命名为 ${result.name}（${result.slug}）`,
      });
    }
  }
  return { idByKey, created };
}

async function createExperts(
  deps: BundleDeps,
  manifest: BundleManifest,
  skillIdByKey: Map<string, string>,
  actor: string,
  warnings: ValidationIssue[],
): Promise<{ idByKey: Map<string, string>; created: BundleCreatedExpert[] }> {
  const idByKey = new Map<string, string>();
  const created: BundleCreatedExpert[] = [];
  for (const [index, expert] of manifest.experts.entries()) {
    const skillIds = expert.skillKeys.map((key) => {
      const id = skillIdByKey.get(key);
      if (id === undefined) {
        throw new ValidationError("experts", `专家 ${expert.key} 引用的 Skill 未创建`);
      }
      return id;
    });
    const result = await createExpert(deps, expert, skillIds, actor);
    idByKey.set(expert.key, result.id);
    created.push({ key: expert.key, id: result.id, name: result.name });
    if (result.name !== expert.name) {
      warnings.push({
        code: "renamed",
        path: `experts[${index}]`,
        message: `专家重命名为 ${result.name}`,
      });
    }
  }
  return { idByKey, created };
}

function buildImportGraph(
  manifest: BundleManifest,
  expertIdByKey: Map<string, string>,
): WorkflowGraph {
  const nodes: WorkflowNode[] = manifest.workflow.graph.nodes.map((node) => {
    const { expertKey, ...rest } = node;
    if (expertKey === null) return { ...rest, expertId: null };
    const expertId = expertIdByKey.get(expertKey);
    if (expertId === undefined) {
      throw new ValidationError("workflow.graph.nodes", `专家键未创建：${expertKey}`);
    }
    return { ...rest, expertId };
  });
  return {
    stages: manifest.workflow.graph.stages,
    nodes,
    edges: manifest.workflow.graph.edges,
    ...(manifest.workflow.graph.viewport === undefined
      ? {}
      : { viewport: manifest.workflow.graph.viewport }),
  };
}

function suffixName(base: string, attempt: number): string {
  const suffix = ` (${attempt})`;
  const trimmed = base.slice(0, Math.max(1, 80 - suffix.length)).trimEnd();
  return `${trimmed}${suffix}`;
}

function suffixSlug(base: string, attempt: number): string {
  const suffix = `-${attempt}`;
  const trimmed = base
    .slice(0, Math.max(1, 64 - suffix.length))
    .replace(/-+$/, "");
  return `${trimmed}${suffix}`;
}

async function importSkill(
  service: SkillImportService,
  skill: BundleSkill,
  pkg: Uint8Array,
  actor: string,
): Promise<{ id: string; name: string; slug: string }> {
  let nameAttempt = 1;
  let slugAttempt = 1;
  for (;;) {
    const name = nameAttempt === 1 ? skill.name : suffixName(skill.name, nameAttempt);
    const slug = slugAttempt === 1 ? skill.slug : suffixSlug(skill.slug, slugAttempt);
    try {
      const result = await service.importPackage(
        {
          package: pkg,
          name,
          slug,
          categoryCode: skill.categoryCode,
          tags: skill.tags,
          enabled: skill.enabled,
        },
        actor,
      );
      return { id: result.id, name: result.name, slug: result.slug };
    } catch (error) {
      if (!(error instanceof NameConflictError)) throw error;
      const field = (error.details as { field?: string } | undefined)?.field;
      if (field === "slug") slugAttempt += 1;
      else nameAttempt += 1;
      if (nameAttempt > 99 || slugAttempt > 99) throw error;
    }
  }
}

async function createExpert(
  deps: BundleDeps,
  expert: BundleExpert,
  skillIds: string[],
  actor: string,
): Promise<{ id: string; name: string }> {
  for (let attempt = 1; attempt <= 99; attempt += 1) {
    const name = attempt === 1 ? expert.name : suffixName(expert.name, attempt);
    try {
      const created = await deps.expertService.create(
        {
          name,
          color: expert.color,
          role: expert.role,
          enabled: expert.enabled,
          duty: expert.duty,
          persona: expert.persona,
          skillIds,
        },
        actor,
      );
      return { id: created.id, name };
    } catch (error) {
      if (error instanceof NameConflictError && attempt < 99) continue;
      throw error;
    }
  }
  throw new NameConflictError(expert.name);
}

async function importWorkflow(
  deps: BundleDeps,
  manifest: BundleManifest,
  graph: WorkflowGraph,
  actor: string,
): Promise<{ id: string; name: string; warnings: ValidationIssue[] }> {
  for (let attempt = 1; attempt <= 99; attempt += 1) {
    const name =
      attempt === 1 ? manifest.workflow.name : suffixName(manifest.workflow.name, attempt);
    const dsl: WorkflowDsl = {
      dslVersion: 1,
      metadata: {
        name,
        type: manifest.workflow.type,
        description: manifest.workflow.description,
      },
      stages: graph.stages,
      nodes: graph.nodes,
      edges: graph.edges,
      ...(graph.viewport === undefined ? {} : { layout: { viewport: graph.viewport } }),
    };
    try {
      const imported = await deps.workflow.importDsl(dsl, actor);
      return { id: imported.id, name, warnings: imported.warnings };
    } catch (error) {
      if (error instanceof NameConflictError && attempt < 99) continue;
      throw error;
    }
  }
  throw new NameConflictError(manifest.workflow.name);
}
