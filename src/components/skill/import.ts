import {
  NameConflictError,
  SkillMdTooLargeError,
  ValidationError,
  toIso,
  type Clock,
  type FileStore,
  type IdGenerator,
} from "../../core/kernel/index.ts";
import { isUniqueViolation, violationConstraint, type Db } from "../../core/platform/index.ts";
import type {
  ImportSkillMarkdown,
  ImportSkillMarkdownResult,
  ImportSkillPackage,
  ImportSkillResult,
  SkillImportService,
  SkillPackageInfo,
} from "./contract.ts";
import { sha256Hex } from "./digest.ts";
import { normalizeSave } from "./draft-types.ts";
import {
  SKILL_MD,
  SKILL_MD_LIMIT_BYTES,
  buildSkillPackage,
  parseSkillMarkdown,
  parseSkillMarkdownImport,
  readSkillPackage,
  type ParsedSkillMarkdown,
  type SkillPackageEntry,
} from "./package.ts";

export type SkillImportDeps = {
  db: Db;
  store: FileStore;
  clock: Clock;
  ids: IdGenerator;
  actor: string;
};

type PreparedImport = {
  name: string;
  slug: string;
  categoryCode: string;
  tags: string[];
  parsed: ParsedSkillMarkdown;
  packageBytes: Uint8Array;
};

type SkillRecord = {
  name: string;
  slug: string;
  categoryCode: string;
  description: string;
  version: string;
  enabled: boolean;
  tags: string[];
  packageBytes: Uint8Array;
};

type InsertedSkill = {
  id: string;
  revision: number;
  name: string;
  slug: string;
  version: string;
  updatedAt: string;
};

function decodeMarkdown(entry: SkillPackageEntry | undefined): string {
  if (entry === undefined || entry.path !== SKILL_MD) {
    throw new ValidationError("zip", "包内缺少 SKILL.md");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(entry.data);
  } catch {
    throw new ValidationError("SKILL.md", "必须是 UTF-8");
  }
}

function inspect(data: Uint8Array): SkillPackageInfo {
  const entries = readSkillPackage(data);
  const parsed = parseSkillMarkdown(decodeMarkdown(entries[0]));
  return {
    slug: parsed.name,
    description: parsed.description,
    version: parsed.version,
    files: entries.map((entry) => ({
      path: entry.path,
      size: entry.data.byteLength,
    })),
  };
}

function attachments(entries: SkillPackageEntry[]): { path: string; data: Uint8Array }[] {
  return entries
    .filter((entry) => entry.path !== SKILL_MD)
    .map((entry) => ({ path: entry.path, data: entry.data }));
}

export function createSkillImportService(deps: SkillImportDeps): SkillImportService {
  return {
    inspectPackage: async (data) => inspect(data),
    importPackage: (input, requestActor) => importPackage(deps, input, requestActor),
    importMarkdown: (input, requestActor) =>
      importMarkdown(deps, input, requestActor),
  };
}

function prepare(input: ImportSkillPackage): PreparedImport {
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    throw new ValidationError("enabled", "必须是布尔值");
  }
  const entries = readSkillPackage(input.package);
  const parsed = parseSkillMarkdown(decodeMarkdown(entries[0]));
  const normalized = normalizeSave({
    name: input.name,
    slug: input.slug ?? parsed.name,
    categoryCode: input.categoryCode,
    description: parsed.description,
    tags: input.tags,
    body: parsed.body,
  });
  const slug = normalized.slug;
  if (slug === undefined) throw new ValidationError("slug", "不能为空");
  return {
    name: normalized.name,
    slug,
    categoryCode: normalized.categoryCode,
    tags: normalized.tags,
    parsed,
    packageBytes:
      slug === parsed.name
        ? input.package
        : buildSkillPackage({
            name: slug,
            description: parsed.description,
            version: parsed.version,
            body: parsed.body,
            files: attachments(entries),
          }),
  };
}

async function ensureCategory(deps: SkillImportDeps, categoryCode: string): Promise<void> {
  const category = await deps.db.one<{ code: string }>(
    "select code from skill_category where code = $1",
    [categoryCode],
  );
  if (category === null) throw new ValidationError("categoryCode", "分类不存在");
}

async function persistSkill(
  deps: SkillImportDeps,
  record: SkillRecord,
  actor: string,
): Promise<InsertedSkill> {
  const skillId = deps.ids.next();
  const packageKey = `${deps.ids.next()}.zip`;
  const packageDigest = sha256Hex(record.packageBytes);
  const packageSize = record.packageBytes.byteLength;
  const now = deps.clock.now();
  await deps.store.put(`packages/${packageKey}`, record.packageBytes);

  try {
    await deps.db.transaction(async (tx) => {
      await tx.query(
        `insert into skill
           (id, name, slug, category_code, description, package_key, package_digest,
            package_size, version, enabled, revision, created_at, updated_at, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, $11, $11, $12, $12)`,
        [
          skillId,
          record.name,
          record.slug,
          record.categoryCode,
          record.description,
          packageKey,
          packageDigest,
          packageSize,
          record.version,
          record.enabled,
          now,
          actor,
        ],
      );
      for (const [position, tag] of record.tags.entries()) {
        await tx.query(
          "insert into skill_tag (skill_id, position, tag) values ($1, $2, $3)",
          [skillId, position, tag],
        );
      }
    });
  } catch (error) {
    await deps.store.delete(`packages/${packageKey}`).catch(() => undefined);
    if (isUniqueViolation(error)) {
      if (violationConstraint(error) === "skill_slug_lower_key") {
        throw new NameConflictError(record.slug, "slug");
      }
      throw new NameConflictError(record.name);
    }
    throw error;
  }
  return {
    id: skillId,
    revision: 1,
    name: record.name,
    slug: record.slug,
    version: record.version,
    updatedAt: toIso(now),
  };
}

async function importPackage(
  deps: SkillImportDeps,
  input: ImportSkillPackage,
  requestActor?: string | null,
): Promise<ImportSkillResult> {
  const prepared = prepare(input);
  await ensureCategory(deps, prepared.categoryCode);
  const inserted = await persistSkill(
    deps,
    {
      name: prepared.name,
      slug: prepared.slug,
      categoryCode: prepared.categoryCode,
      description: prepared.parsed.description,
      version: prepared.parsed.version,
      enabled: input.enabled ?? true,
      tags: prepared.tags,
      packageBytes: prepared.packageBytes,
    },
    requestActor ?? deps.actor,
  );
  return {
    id: inserted.id,
    revision: inserted.revision,
    name: inserted.name,
    slug: inserted.slug,
    version: inserted.version,
  };
}

function optionalTextOverride(field: string, value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    throw new ValidationError(field, "必须是字符串");
  }
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

function categoryCodeFrom(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new ValidationError("categoryCode", "必须是字符串");
  }
  return value;
}

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ValidationError("SKILL.md", "必须是 UTF-8");
  }
}

async function importMarkdown(
  deps: SkillImportDeps,
  input: ImportSkillMarkdown,
  requestActor?: string | null,
): Promise<ImportSkillMarkdownResult> {
  const bytes = input.markdown;
  if (bytes.byteLength === 0) {
    throw new ValidationError("file", "文件不能为空");
  }
  if (bytes.byteLength > SKILL_MD_LIMIT_BYTES) {
    throw new SkillMdTooLargeError(SKILL_MD_LIMIT_BYTES, bytes.byteLength);
  }
  const parsed = parseSkillMarkdownImport(decodeUtf8(bytes));
  const nameOverride = optionalTextOverride("name", input.name);
  const descriptionOverride = optionalTextOverride("description", input.description);
  const categoryCode = categoryCodeFrom(input.categoryCode);
  const slugOverride = optionalTextOverride("slug", input.slug);
  const normalized = normalizeSave({
    name: nameOverride ?? parsed.name,
    slug: slugOverride ?? parsed.name,
    categoryCode,
    description: descriptionOverride ?? parsed.description,
    tags: input.tags,
    body: parsed.body,
  });
  const slug = normalized.slug;
  if (slug === undefined) throw new ValidationError("slug", "不能为空");
  await ensureCategory(deps, normalized.categoryCode);
  const packageBytes = buildSkillPackage({
    name: slug,
    description: normalized.description,
    version: parsed.version,
    body: normalized.body,
    files: [],
  });
  const inserted = await persistSkill(
    deps,
    {
      name: normalized.name,
      slug,
      categoryCode: normalized.categoryCode,
      description: normalized.description,
      version: parsed.version,
      enabled: true,
      tags: normalized.tags,
      packageBytes,
    },
    requestActor ?? deps.actor,
  );
  return {
    id: inserted.id,
    revision: inserted.revision,
    name: inserted.name,
    slug: inserted.slug,
    version: inserted.version,
    updatedAt: inserted.updatedAt,
  };
}
