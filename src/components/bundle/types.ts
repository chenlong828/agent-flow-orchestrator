import type { Clock } from "../../core/kernel/index.ts";
import type {
  Stage,
  ValidationIssue,
  Viewport,
  WorkflowEdge,
  WorkflowNode,
  WorkflowService,
} from "../workflow/index.ts";
import type { ExpertRead, ExpertService } from "../expert/index.ts";
import type { SkillImportService, SkillRead } from "../skill/index.ts";

/** bundle 内的图节点：用包内 expertKey 代替源库 expertId。 */
export type BundleNode = Omit<WorkflowNode, "expertId"> & {
  expertKey: string | null;
};

export type BundleGraph = {
  stages: Stage[];
  nodes: BundleNode[];
  edges: WorkflowEdge[];
  viewport?: Viewport;
};

export type BundleExpert = {
  key: string;
  name: string;
  color: string;
  role: string;
  enabled: boolean;
  duty: string;
  persona: string[];
  /** 顺序即装配顺序；引用 BundleSkill.key。 */
  skillKeys: string[];
};

export type BundleSkill = {
  key: string;
  name: string;
  slug: string;
  categoryCode: string;
  tags: string[];
  enabled: boolean;
  /** 固定为 skills/<key>.zip。 */
  package: string;
};

export type BundleManifest = {
  bundleVersion: 1;
  exportedAt: string;
  workflow: {
    name: string;
    type: string;
    description: string;
    graph: BundleGraph;
  };
  experts: BundleExpert[];
  skills: BundleSkill[];
};

export type BundleExportResult = {
  fileName: string;
  data: Uint8Array;
  bundleVersion: 1;
  workflowName: string;
};

export type BundleCreatedSkill = {
  key: string;
  id: string;
  name: string;
  slug: string;
};

export type BundleCreatedExpert = {
  key: string;
  id: string;
  name: string;
};

export type BundleImportResult = {
  workflowId: string;
  workflowName: string;
  created: {
    skills: BundleCreatedSkill[];
    experts: BundleCreatedExpert[];
  };
  warnings: ValidationIssue[];
};

export type WorkflowBundleService = {
  exportBundle(workflowId: string): Promise<BundleExportResult>;
  importBundle(data: Uint8Array, actor?: string): Promise<BundleImportResult>;
};

export type BundleDeps = {
  workflow: Pick<WorkflowService, "exportDsl" | "validate" | "importDsl">;
  experts: Pick<ExpertRead, "get">;
  expertService: Pick<ExpertService, "create">;
  skills: Pick<SkillRead, "getSummary" | "getPackage" | "listCategories">;
  skillImport: SkillImportService;
  clock: Clock;
  actor: string;
};
