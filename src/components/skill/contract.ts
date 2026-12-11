import type { FileData, Page, PageQuery } from "../../core/kernel/index.ts";

export type SkillSummary = {
  id: string;
  /** 展示名，可中文。 */
  name: string;
  /** 系统标识（DSH 技能名）：kebab-case，进 SKILL.md 的 `name`。 */
  slug: string;
  categoryCode: string;
  description: string;
  version: string;
  enabled: boolean;
  tags: string[];
  revision: number;
  updatedAt: string;
};

export type SkillFile = {
  path: string;
  size: number;
  readOnly: boolean;
};

export type SkillDetail = SkillSummary & {
  body: string;
  files: SkillFile[];
  createdAt: string;
};

export type SkillQuery = {
  q?: string;
  categoryCode?: string;
  tag?: string;
  enabled?: boolean;
  page: PageQuery;
  sort?: "name" | "-name" | "updatedAt" | "-updatedAt" | "version" | "-version";
};

export type SkillDocument = {
  markdown: string;
  revision: number;
};

export type SkillPackage = {
  fileName: string;
  data: Uint8Array;
};

export type SkillDraft = {
  id: string;
  skillId: string | null;
  baseRevision: number | null;
  baseVersion: string | null;
  expiresAt: string;
  createdAt: string;
  files: SkillFile[];
};

export type DraftFile = SkillFile;

export type DraftFileResult = {
  file: DraftFile;
  files: DraftFile[];
};

export type SkillCategory = {
  code: string;
  label: string;
  position: number;
};

export type SkillRead = {
  list(query: SkillQuery): Promise<Page<SkillSummary>>;
  get(id: string): Promise<SkillDetail>;
  getSummary(id: string): Promise<SkillSummary>;
  /** 按输入顺序返回等长摘要；重复 id 不去重，未知 id 抛 `NotFoundError`。 */
  getSummaries(ids: string[]): Promise<SkillSummary[]>;
  getDocument(id: string): Promise<SkillDocument>;
  getPackage(id: string): Promise<SkillPackage>;
  listCategories(): Promise<SkillCategory[]>;
};

export type SaveSkill = {
  name: string;
  /** 系统标识；新建缺省由服务端派生（`skill-<id8>`），创建后允许显式改名。 */
  slug?: string;
  categoryCode: string;
  description: string;
  tags?: string[];
  body: string;
};

export type SaveSkillResult = {
  id: string;
  revision: number;
  version: string;
  updatedAt: string;
  /** 仅供传输层选择 201/200，不进入 REST 响应。 */
  created: boolean;
};

export type SkillDraftService = {
  createDraft(skillId: string | null, actor?: string | null): Promise<SkillDraft>;
  getDraft(id: string): Promise<SkillDraft>;
  uploadDraftFile(
    id: string,
    path: string,
    data: FileData,
  ): Promise<DraftFileResult>;
  renameDraftFile(
    id: string,
    path: string,
    newPath: string,
  ): Promise<DraftFileResult>;
  deleteDraftFile(id: string, path: string): Promise<void>;
  cancelDraft(id: string): Promise<void>;
  saveDraft(
    id: string,
    baseRevision: number | null,
    input: SaveSkill,
    actor?: string | null,
  ): Promise<SaveSkillResult>;
  setEnabled(
    id: string,
    revision: number,
    enabled: boolean,
    actor?: string | null,
  ): Promise<{ id: string; revision: number }>;
  delete(id: string, revision: number): Promise<void>;
  gc(graceMs?: number): Promise<{ packages: number; drafts: number }>;
};

export type SkillPackageFileInfo = {
  path: string;
  size: number;
};

export type SkillPackageInfo = {
  /** 包内 SKILL.md 的系统标识。 */
  slug: string;
  description: string;
  version: string;
  files: SkillPackageFileInfo[];
};

export type ImportSkillPackage = {
  package: Uint8Array;
  /** 展示名。 */
  name: string;
  /** 覆盖包内 slug；与包内不同时按新 slug 重建包。 */
  slug?: string;
  categoryCode: string;
  tags?: string[];
  enabled?: boolean;
};

export type ImportSkillResult = {
  id: string;
  revision: number;
  name: string;
  slug: string;
  version: string;
};

export type SkillImportService = {
  inspectPackage(data: Uint8Array): Promise<SkillPackageInfo>;
  importPackage(input: ImportSkillPackage, actor?: string | null): Promise<ImportSkillResult>;
};
