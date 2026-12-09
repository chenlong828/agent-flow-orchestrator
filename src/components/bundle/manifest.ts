import {
  PayloadTooLargeError,
  ValidationError,
} from "../../core/kernel/index.ts";
import { parseGraph } from "../workflow/index.ts";
import type {
  BundleExpert,
  BundleGraph,
  BundleManifest,
  BundleSkill,
} from "./types.ts";
import { MAX_BUNDLE_EXPERTS, MAX_BUNDLE_SKILLS } from "./zip.ts";

const KEY = /^[A-Za-z0-9_-]{1,32}$/;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const COLOR = /^#[0-9A-Fa-f]{6}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rejectUnknown(
  value: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new ValidationError(field, `未知字段 ${unknown.join(", ")}`);
  }
}

function text(
  value: unknown,
  field: string,
  max: number,
  allowEmpty = false,
): string {
  if (typeof value !== "string") throw new ValidationError(field, "必须是字符串");
  if (!allowEmpty && value.trim() === "") {
    throw new ValidationError(field, "不能为空");
  }
  if (value.length > max) {
    throw new ValidationError(field, `长度不能超过 ${max}`);
  }
  return value;
}

function optionalText(value: unknown, field: string, max: number): string {
  if (value === undefined) return "";
  return text(value, field, max, true);
}

function optionalString(value: unknown, field: string): string {
  if (value === undefined) return "";
  if (typeof value !== "string") throw new ValidationError(field, "必须是字符串");
  return value;
}

function bool(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new ValidationError(field, "必须是布尔值");
  return value;
}

function stringList(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ValidationError(field, "必须是字符串数组");
  return value.map((item, index) => {
    if (typeof item !== "string" || item.trim() === "") {
      throw new ValidationError(`${field}[${index}]`, "必须是非空字符串");
    }
    return item;
  });
}

function uniqueKey(value: unknown, field: string, keys: Set<string>): string {
  const key = text(value, field, 32);
  if (!KEY.test(key)) throw new ValidationError(field, "格式不合法");
  if (keys.has(key)) throw new ValidationError(field, "重复");
  keys.add(key);
  return key;
}

function uniqueName(value: unknown, field: string, names: Set<string>): string {
  const name = text(value, field, 80);
  const lower = name.toLowerCase();
  if (names.has(lower)) throw new ValidationError(field, "重复");
  names.add(lower);
  return name;
}

function placeholder(index: number): string {
  return `0192f0c4-7a1e-7d3b-9c2a-${String(index).padStart(12, "0")}`;
}

function parseWorkflow(value: unknown): BundleManifest["workflow"] {
  if (!isRecord(value)) throw new ValidationError("workflow", "必须是对象");
  rejectUnknown(value, ["name", "type", "description", "graph"], "workflow");
  return {
    name: text(value.name, "workflow.name", 80),
    type: text(value.type, "workflow.type", 40),
    description: optionalText(value.description, "workflow.description", 500),
    graph: parseGraphField(value.graph),
  };
}

function parseGraphField(value: unknown): BundleGraph {
  if (!isRecord(value)) throw new ValidationError("workflow.graph", "必须是对象");
  rejectUnknown(value, ["stages", "nodes", "edges", "viewport"], "workflow.graph");
  if (!Array.isArray(value.nodes)) {
    throw new ValidationError("workflow.graph.nodes", "必须是数组");
  }
  const rawNodes = value.nodes;
  const expertKeys = rawNodes.map((node, index) => {
    if (!isRecord(node)) {
      throw new ValidationError(`workflow.graph.nodes[${index}]`, "必须是对象");
    }
    if ("expertId" in node) {
      throw new ValidationError(
        `workflow.graph.nodes[${index}]`,
        "不允许 expertId，请使用 expertKey",
      );
    }
    const key = node.expertKey;
    if (key !== undefined && key !== null) {
      if (typeof key !== "string" || !KEY.test(key)) {
        throw new ValidationError(
          `workflow.graph.nodes[${index}].expertKey`,
          "必须是包内专家键",
        );
      }
      return key;
    }
    return null;
  });

  const mapped = rawNodes.map((node, index) => {
    const { expertKey: _expertKey, ...rest } = node as Record<string, unknown>;
    return {
      ...rest,
      expertId: expertKeys[index] === null ? null : placeholder(index),
    };
  });

  const parsed = parseGraph({
    stages: value.stages,
    nodes: mapped,
    edges: value.edges,
    ...(value.viewport === undefined ? {} : { viewport: value.viewport }),
  });

  const nodes = parsed.nodes.map((node, index) => {
    const { expertId: _expertId, ...rest } = node;
    return { ...rest, expertKey: expertKeys[index] ?? null };
  });
  for (const node of nodes) {
    if (node.type === "confirm" && node.expertKey !== null) {
      throw new ValidationError("workflow.graph.nodes", "confirm 节点不能绑定专家");
    }
  }

  return {
    stages: parsed.stages,
    nodes,
    edges: parsed.edges,
    ...(parsed.viewport === undefined ? {} : { viewport: parsed.viewport }),
  };
}

function parseExperts(value: unknown): BundleExpert[] {
  if (!Array.isArray(value)) throw new ValidationError("experts", "必须是数组");
  if (value.length > MAX_BUNDLE_EXPERTS) {
    throw new PayloadTooLargeError("bundle_experts", MAX_BUNDLE_EXPERTS, value.length);
  }
  const keys = new Set<string>();
  const names = new Set<string>();
  return value.map((raw, index) => {
    const field = `experts[${index}]`;
    if (!isRecord(raw)) throw new ValidationError(field, "必须是对象");
    rejectUnknown(
      raw,
      ["key", "name", "color", "role", "enabled", "duty", "persona", "skillKeys"],
      field,
    );
    const key = uniqueKey(raw.key, `${field}.key`, keys);
    const name = uniqueName(raw.name, `${field}.name`, names);
    const color = text(raw.color, `${field}.color`, 7);
    if (!COLOR.test(color)) throw new ValidationError(`${field}.color`, "必须是 #RRGGBB");
    const persona = stringList(raw.persona, `${field}.persona`);
    const skillKeys = stringList(raw.skillKeys, `${field}.skillKeys`);
    for (const [skillIndex, skillKey] of skillKeys.entries()) {
      if (!KEY.test(skillKey)) {
        throw new ValidationError(`${field}.skillKeys[${skillIndex}]`, "格式不合法");
      }
    }
    return {
      key,
      name,
      color,
      role: text(raw.role, `${field}.role`, 200),
      enabled: bool(raw.enabled, `${field}.enabled`, true),
      duty: optionalString(raw.duty, `${field}.duty`),
      persona,
      skillKeys,
    };
  });
}

function parseSkills(value: unknown): BundleSkill[] {
  if (!Array.isArray(value)) throw new ValidationError("skills", "必须是数组");
  if (value.length > MAX_BUNDLE_SKILLS) {
    throw new PayloadTooLargeError("bundle_skills", MAX_BUNDLE_SKILLS, value.length);
  }
  const keys = new Set<string>();
  const names = new Set<string>();
  const slugs = new Set<string>();
  return value.map((raw, index) => {
    const field = `skills[${index}]`;
    if (!isRecord(raw)) throw new ValidationError(field, "必须是对象");
    rejectUnknown(
      raw,
      ["key", "name", "slug", "categoryCode", "tags", "enabled", "package"],
      field,
    );
    const key = uniqueKey(raw.key, `${field}.key`, keys);
    const name = uniqueName(raw.name, `${field}.name`, names);
    const slug = text(raw.slug, `${field}.slug`, 64);
    if (!SLUG.test(slug)) throw new ValidationError(`${field}.slug`, "必须是 kebab-case");
    const slugKey = slug.toLowerCase();
    if (slugs.has(slugKey)) throw new ValidationError(`${field}.slug`, "重复");
    slugs.add(slugKey);
    const pkg = text(raw.package, `${field}.package`, 64);
    if (pkg !== `skills/${key}.zip`) {
      throw new ValidationError(`${field}.package`, `必须是 skills/${key}.zip`);
    }
    return {
      key,
      name,
      slug,
      categoryCode: text(raw.categoryCode, `${field}.categoryCode`, 50),
      tags: stringList(raw.tags, `${field}.tags`),
      enabled: bool(raw.enabled, `${field}.enabled`, true),
      package: pkg,
    };
  });
}

function checkClosure(manifest: BundleManifest): void {
  const expertKeys = new Set(manifest.experts.map((expert) => expert.key));
  const skillKeys = new Set(manifest.skills.map((skill) => skill.key));
  for (const node of manifest.workflow.graph.nodes) {
    if (node.expertKey !== null && !expertKeys.has(node.expertKey)) {
      throw new ValidationError(
        "workflow.graph.nodes",
        `专家键不存在：${node.expertKey}`,
      );
    }
  }
  for (const expert of manifest.experts) {
    for (const skillKey of expert.skillKeys) {
      if (!skillKeys.has(skillKey)) {
        throw new ValidationError(
          "experts",
          `专家 ${expert.key} 引用的 Skill 键不存在：${skillKey}`,
        );
      }
    }
  }
}

export function parseManifest(data: Uint8Array): BundleManifest {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    throw new ValidationError("manifest.json", "必须是 UTF-8");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ValidationError("manifest.json", "必须是合法 JSON");
  }
  if (!isRecord(raw)) throw new ValidationError("manifest", "必须是对象");
  rejectUnknown(
    raw,
    ["bundleVersion", "exportedAt", "workflow", "experts", "skills"],
    "manifest",
  );
  if (raw.bundleVersion !== 1) {
    throw new ValidationError("bundleVersion", "必须是 1");
  }
  if (typeof raw.exportedAt !== "string") {
    throw new ValidationError("exportedAt", "必须是字符串");
  }
  const manifest: BundleManifest = {
    bundleVersion: 1,
    exportedAt: raw.exportedAt,
    workflow: parseWorkflow(raw.workflow),
    experts: parseExperts(raw.experts),
    skills: parseSkills(raw.skills),
  };
  checkClosure(manifest);
  return manifest;
}
