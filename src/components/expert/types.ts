import type {
  Clock,
  IdGenerator,
  Page,
  PageQuery,
  ReferenceGuard,
  RevisionedLifecycle,
  SkillSlugReader,
} from "../../core/kernel/index.ts";
import type { Db } from "../../core/platform/index.ts";

export type ExpertDeps = {
  db: Db;
  clock: Clock;
  ids: IdGenerator;
  actor: string;
  guard: ReferenceGuard;
  skillSlugs: SkillSlugReader;
};

type ExpertCreatePatch = {
  enabled?: boolean;
  persona?: string[];
  duty?: string;
  skillIds?: string[];
};

export type CreateExpert = {
  name: string;
  color: string;
  role: string;
} & ExpertCreatePatch;

export type UpdateExpert = Omit<CreateExpert, "enabled" | "skillIds">;

export type UpdateExpertAggregate = {
  name?: string;
  color?: string;
  role?: string;
  persona?: string[];
  duty?: string;
  skillIds?: string[];
};

export type ExpertSummary = {
  id: string;
  name: string;
  color: string;
  role: string;
  enabled: boolean;
  persona: string[];
  /** 职责范围，Markdown。 */
  duty: string;
  skillCount: number;
  refCount: number;
  skillIds: string[];
  revision: number;
  updatedAt: string;
};

export type ExpertDetail = ExpertSummary & {
  createdAt: string;
};

export type ExpertQuery = {
  q?: string;
  enabled?: boolean;
  /** 只在这些专家 ID 内查询；供 catalog 按工作流过滤时传入。空数组返回空页。 */
  ids?: string[];
  page: PageQuery;
  sort?: "name" | "-name" | "updatedAt" | "-updatedAt";
};

export type ExpertReference = { id: string; name: string };

export type ExpertService = {
  create(input: CreateExpert, actor?: string): Promise<{ id: string; revision: number }>;
  update(
    id: string,
    revision: number,
    input: UpdateExpert,
    actor?: string,
  ): Promise<{ id: string; revision: number }>;
  updateAggregate(
    id: string,
    revision: number,
    input: UpdateExpertAggregate,
    actor?: string,
  ): Promise<{ id: string; revision: number }>;
  setSkills(
    id: string,
    revision: number,
    skillIds: string[],
    actor?: string,
  ): Promise<{ revision: number }>;
} & RevisionedLifecycle;

export type ExpertRead = {
  list(query: ExpertQuery): Promise<Page<ExpertSummary>>;
  get(id: string): Promise<ExpertDetail>;
  listExpertsUsingSkill(skillId: string): Promise<ExpertReference[]>;
  /** 批量查询：返回包含全部输入 key 的 Map，无引用为空数组，顺序同单条查询。 */
  listExpertsUsingSkills(skillIds: string[]): Promise<Map<string, ExpertReference[]>>;
  statuses(expertIds: string[]): Promise<Record<string, boolean>>;
};
