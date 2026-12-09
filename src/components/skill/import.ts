import {
  NameConflictError,
  ValidationError,
  type Clock,
  type FileStore,
  type IdGenerator,
} from "../../core/kernel/index.ts";
import { isUniqueViolation, violationConstraint, type Db } from "../../core/platform/index.ts";
import type {
  ImportSkillPackage,
  ImportSkillResult,
  SkillImportService,
  SkillPackageInfo,
} from "./contract.ts";
import { sha256Hex } from "./digest.ts";
import { normalizeSave } from "./draft-types.ts";
import {
  SKILL_MD,
  buildSkillPackage,
  parseSkillMarkdown,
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

async function insertSkill(
  deps: SkillImportDeps,
  input: ImportSkillPackage,
  prepared: PreparedImport,
  actor: string,
): Promise<ImportSkillResult> {
  const skillId = deps.ids.next();
  const packageKey = `${deps.ids.next()}.zip`;
  const packageDigest = sha256Hex(prepared.packageBytes);
  const packageSize = prepared.packageBytes.byteLength;
  const now = deps.clock.now();
  await deps.store.put(`packages/${packageKey}`, prepared.packageBytes);

  try {
    await deps.db.transaction(async (tx) => {
      await tx.query(
        `insert into skill
           (id, name, slug, category_code, description, package_key, package_digest,
            package_size, version, enabled, revision, created_at, updated_at, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 1, $11, $11, $12, $12)`,
        [
          skillId,
          prepared.name,
          prepared.slug,
          prepared.categoryCode,
          prepared.parsed.description,
          packageKey,
          packageDigest,
          packageSize,
          prepared.parsed.version,
          input.enabled ?? true,
          now,
          actor,
        ],
      );
      for (const [position, tag] of prepared.tags.entries()) {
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
        throw new NameConflictError(prepared.slug, "slug");
      }
      throw new NameConflictError(prepared.name);
    }
    throw error;
  }
  return {
    id: skillId,
    revision: 1,
    name: prepared.name,
    slug: prepared.slug,
    version: prepared.parsed.version,
  };
}

async function importPackage(
  deps: SkillImportDeps,
  input: ImportSkillPackage,
  requestActor?: string | null,
): Promise<ImportSkillResult> {
  const prepared = prepare(input);
  await ensureCategory(deps, prepared.categoryCode);
  return insertSkill(deps, input, prepared, requestActor ?? deps.actor);
}
