import { unzipSync, zipSync } from "fflate";
import {
  PayloadTooLargeError,
  SkillMdTooLargeError,
  ValidationError,
} from "../../core/kernel/index.ts";

export const SKILL_MD = "SKILL.md";
export const SKILL_MD_LIMIT_BYTES = 16_384;
export const FILE_LIMIT_BYTES = 20 * 1024 * 1024;
export const FILE_LIMIT_COUNT = 100;
export const PACKAGE_LIMIT_BYTES = 100 * 1024 * 1024;
const PATH_LIMIT_BYTES = 512;
const PATH_SEGMENT_LIMIT_BYTES = 255;

export type SkillMarkdownInput = {
  name: string;
  description: string;
  version: string;
  body: string;
};

export type SkillPackageFile = {
  path: string;
  data: Uint8Array;
};

export type SkillPackageInput = SkillMarkdownInput & {
  files?: SkillPackageFile[];
};

export type SkillPackageEntry = {
  path: string;
  data: Uint8Array;
};

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;
const VERSION = /^v[0-9]+\.[0-9]+$/;

function utf8Length(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function yamlScalar(value: string): string {
  const escaped = value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
  return `"${escaped}"`;
}

function normalizeBody(body: string): string {
  return body.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
}

export function validatePackagePath(path: string): string {
  if (typeof path !== "string" || path.length === 0) {
    throw new ValidationError("path", "包内路径不能为空");
  }
  if (utf8Length(path) > PATH_LIMIT_BYTES) {
    throw new ValidationError("path", `包内路径不能超过 ${PATH_LIMIT_BYTES} 字节`);
  }
  if (path.startsWith("/") || path.endsWith("/") || path.includes("\\")) {
    throw new ValidationError("path", `包内路径必须是相对 POSIX 路径：${path}`);
  }
  if (CONTROL_CHARACTER.test(path)) {
    throw new ValidationError("path", "包内路径不能包含控制字符");
  }
  const segments = path.split("/");
  if (
    segments.some(
      (segment) =>
        segment === "" ||
        segment === "." ||
        segment === ".." ||
        utf8Length(segment) > PATH_SEGMENT_LIMIT_BYTES,
    )
  ) {
    throw new ValidationError("path", `包内路径包含非法路径段：${path}`);
  }
  if (path !== SKILL_MD && !path.startsWith("scripts/") && !path.startsWith("references/")) {
    throw new ValidationError(
      "path",
      `附件只能放在 scripts/ 或 references/ 下：${path}`,
    );
  }
  return path;
}

export function buildSkillMarkdown(input: SkillMarkdownInput): string {
  if (input.name.trim() === "") throw new ValidationError("name", "不能为空");
  if (input.description.trim() === "") {
    throw new ValidationError("description", "不能为空");
  }
  if (!VERSION.test(input.version)) {
    throw new ValidationError("version", `版本号不合法：${input.version}`);
  }

  const body = normalizeBody(input.body);
  const markdown = [
    "---",
    `name: ${yamlScalar(input.name)}`,
    `description: ${yamlScalar(input.description)}`,
    `version: ${yamlScalar(input.version)}`,
    "---",
    body,
  ].join("\n");
  const content = `${markdown.replace(/\n+$/, "")}\n`;
  const actual = utf8Length(content);
  if (actual > SKILL_MD_LIMIT_BYTES) {
    throw new SkillMdTooLargeError(SKILL_MD_LIMIT_BYTES, actual);
  }
  return content;
}

export function buildSkillPackage(input: SkillPackageInput): Uint8Array {
  const markdown = buildSkillMarkdown(input);
  const markdownBytes = new TextEncoder().encode(markdown);
  const files = input.files ?? [];

  if (files.length + 1 > FILE_LIMIT_COUNT) {
    throw new PayloadTooLargeError(
      "file_count",
      FILE_LIMIT_COUNT,
      files.length + 1,
    );
  }

  let totalBytes = markdownBytes.byteLength;
  const seen = new Set<string>([SKILL_MD]);
  const entries: Record<string, Uint8Array> = { [SKILL_MD]: markdownBytes };

  for (const file of files) {
    const path = validatePackagePath(file.path);
    if (seen.has(path)) {
      throw new ValidationError("path", `包内路径重复：${path}`);
    }
    seen.add(path);
    const size = file.data.byteLength;
    if (size > FILE_LIMIT_BYTES) {
      throw new PayloadTooLargeError("file_bytes", FILE_LIMIT_BYTES, size);
    }
    totalBytes += size;
    entries[path] = file.data;
  }

  if (totalBytes > PACKAGE_LIMIT_BYTES) {
    throw new PayloadTooLargeError("package_bytes", PACKAGE_LIMIT_BYTES, totalBytes);
  }

  return zipSync(entries);
}

export type ParsedSkillMarkdown = SkillMarkdownInput;

function unyamlScalar(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"')) {
    throw new ValidationError("frontmatter", "frontmatter 值必须是双引号标量");
  }
  return value
    .slice(1, -1)
    .replace(/\\(["\\rn])/g, (_match, escaped: string) => {
      if (escaped === "r") return "\r";
      if (escaped === "n") return "\n";
      return escaped;
    });
}

function requireFrontmatterValue(
  values: Map<string, string>,
  key: string,
): string {
  const value = values.get(key);
  if (value === undefined) {
    throw new ValidationError("frontmatter", `缺少 ${key}`);
  }
  return value;
}

const IMPORT_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const FRONTMATTER_DELIMITER = /^---[ \t]*$/;

function unquoteImportScalar(value: string): string {
  if (value.startsWith('"')) {
    if (value.length < 2 || !value.endsWith('"')) {
      throw new ValidationError("frontmatter", "frontmatter 双引号标量未闭合");
    }
    return value
      .slice(1, -1)
      .replace(/\\(["\\rn])/g, (_match, escaped: string) => {
        if (escaped === "r") return "\r";
        if (escaped === "n") return "\n";
        return escaped;
      });
  }
  if (value.startsWith("'")) {
    throw new ValidationError(
      "frontmatter",
      "frontmatter 值只支持双引号标量或未加引号单行标量",
    );
  }
  return value;
}

/**
 * 单文件 SKILL.md 导入的宽容解析：仅用于导入路径；已存包读取仍走严格的 `parseSkillMarkdown`。
 * 接受 BOM、CRLF、双引号或未加引号单行标量，`version` 缺省 `v1.0`，未知键与重复键拒绝。
 */
export function parseSkillMarkdownImport(markdown: string): ParsedSkillMarkdown {
  const withoutBom = markdown.startsWith("\uFEFF") ? markdown.slice(1) : markdown;
  const normalized = withoutBom.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (!FRONTMATTER_DELIMITER.test(lines[0] ?? "")) {
    throw new ValidationError("SKILL.md", "缺少 frontmatter");
  }
  let closeIndex = -1;
  for (let index = 1; index < lines.length; index += 1) {
    if (FRONTMATTER_DELIMITER.test(lines[index] ?? "")) {
      closeIndex = index;
      break;
    }
  }
  if (closeIndex === -1) {
    throw new ValidationError("SKILL.md", "frontmatter 未闭合");
  }

  const values = new Map<string, string>();
  for (const line of lines.slice(1, closeIndex)) {
    if (line.trim() === "") continue;
    const separator = line.indexOf(":");
    if (separator <= 0) {
      throw new ValidationError("frontmatter", `无法解析行：${line}`);
    }
    const key = line.slice(0, separator).trim();
    if (!["name", "description", "version"].includes(key)) {
      throw new ValidationError("frontmatter", `不允许的键：${key}`);
    }
    if (values.has(key)) {
      throw new ValidationError("frontmatter", `重复的键：${key}`);
    }
    values.set(key, unquoteImportScalar(line.slice(separator + 1).trim()));
  }

  const name = values.get("name");
  if (name === undefined) throw new ValidationError("frontmatter", "缺少 name");
  const description = values.get("description");
  if (description === undefined) {
    throw new ValidationError("frontmatter", "缺少 description");
  }
  const version = values.get("version") ?? "v1.0";
  if (!VERSION.test(version)) {
    throw new ValidationError("version", `版本号不合法：${version}`);
  }
  if (name.length < 1 || name.length > 64 || !IMPORT_SLUG_PATTERN.test(name)) {
    throw new ValidationError("name", "必须是 kebab-case（示例 workflow-init）");
  }
  const trimmedDescription = description.trim();
  if (trimmedDescription.length < 1 || trimmedDescription.length > 400) {
    throw new ValidationError("description", "长度必须在 1 到 400 之间");
  }

  const body = lines
    .slice(closeIndex + 1)
    .join("\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "");
  return { name, description: trimmedDescription, version, body };
}

export function parseSkillMarkdown(markdown: string): ParsedSkillMarkdown {
  const first = markdown.indexOf("\n");
  if (first === -1 || markdown.slice(0, first) !== "---") {
    throw new ValidationError("SKILL.md", "缺少 frontmatter");
  }
  const rest = markdown.slice(first + 1);
  const end = rest.indexOf("\n---");
  if (end === -1) throw new ValidationError("SKILL.md", "frontmatter 未闭合");

  const header = rest.slice(0, end);
  const bodyStart = rest.indexOf("\n", end + 4);
  const body = bodyStart === -1 ? "" : rest.slice(bodyStart + 1);
  const values = new Map<string, string>();
  for (const line of header.split("\n")) {
    const separator = line.indexOf(":");
    if (separator <= 0) {
      throw new ValidationError("frontmatter", `无法解析行：${line}`);
    }
    const key = line.slice(0, separator);
    if (!["name", "description", "version"].includes(key)) {
      throw new ValidationError("frontmatter", `不允许的键：${key}`);
    }
    if (values.has(key)) {
      throw new ValidationError("frontmatter", `重复的键：${key}`);
    }
    values.set(key, unyamlScalar(line.slice(separator + 1).trim()));
  }
  if (values.size !== 3) {
    throw new ValidationError("frontmatter", "必须包含 name/description/version");
  }
  const name = requireFrontmatterValue(values, "name");
  const description = requireFrontmatterValue(values, "description");
  const version = requireFrontmatterValue(values, "version");
  if (!VERSION.test(version)) {
    throw new ValidationError("version", `版本号不合法：${version}`);
  }
  return { name, description, version, body };
}

/**
 * 读取 Skill 包。zip 容器交给 fflate；这里只做包规则校验：
 * 路径、条目数/大小、SKILL.md 存在且排在返回结果首位。
 */
export function readSkillPackage(data: Uint8Array): SkillPackageEntry[] {
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(data);
  } catch {
    throw new ValidationError("zip", "包不是合法的 zip");
  }

  const paths = Object.keys(unzipped);
  if (paths.length > FILE_LIMIT_COUNT) {
    throw new PayloadTooLargeError("file_count", FILE_LIMIT_COUNT, paths.length);
  }

  const entries: SkillPackageEntry[] = [];
  let totalBytes = 0;
  let skillMarkdown: Uint8Array | undefined;
  for (const path of paths) {
    validatePackagePath(path);
    const content = unzipped[path];
    if (content === undefined) continue;
    if (content.byteLength > FILE_LIMIT_BYTES) {
      throw new PayloadTooLargeError("file_bytes", FILE_LIMIT_BYTES, content.byteLength);
    }
    totalBytes += content.byteLength;
    if (path === SKILL_MD) {
      skillMarkdown = content;
      continue;
    }
    entries.push({ path, data: content });
  }

  if (totalBytes > PACKAGE_LIMIT_BYTES) {
    throw new PayloadTooLargeError("package_bytes", PACKAGE_LIMIT_BYTES, totalBytes);
  }
  if (skillMarkdown === undefined) {
    throw new ValidationError("zip", "包内缺少 SKILL.md");
  }
  if (skillMarkdown.byteLength > SKILL_MD_LIMIT_BYTES) {
    throw new SkillMdTooLargeError(SKILL_MD_LIMIT_BYTES, skillMarkdown.byteLength);
  }

  return [{ path: SKILL_MD, data: skillMarkdown }, ...entries];
}
