import { unzipSync, zipSync, type Zippable } from "fflate";
import { PayloadTooLargeError, ValidationError } from "../../core/kernel/index.ts";
import type { BundleManifest } from "./types.ts";

export const MAX_BUNDLE_BYTES = 512 * 1024 * 1024;
export const MAX_BUNDLE_EXPERTS = 200;
export const MAX_BUNDLE_SKILLS = 500;

const PACKAGE_ENTRY = /^skills\/([A-Za-z0-9_-]{1,32})\.zip$/;
const MANIFEST_ENTRY = "manifest.json";

export type BundleArchive = {
  manifest: Uint8Array;
  packages: Map<string, Uint8Array>;
};

export function readArchive(data: Uint8Array): BundleArchive {
  if (data.byteLength > MAX_BUNDLE_BYTES) {
    throw new PayloadTooLargeError("bundle_bytes", MAX_BUNDLE_BYTES, data.byteLength);
  }
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(data);
  } catch {
    throw new ValidationError("bundle", "不是合法的 zip");
  }

  let manifest: Uint8Array | undefined;
  const packages = new Map<string, Uint8Array>();
  for (const path of Object.keys(unzipped)) {
    const content = unzipped[path];
    if (content === undefined) continue;
    if (path === MANIFEST_ENTRY) {
      manifest = content;
      continue;
    }
    const match = PACKAGE_ENTRY.exec(path);
    if (match === null || match[1] === undefined) {
      throw new ValidationError("bundle", `不允许的条目：${path}`);
    }
    packages.set(match[1], content);
  }
  if (manifest === undefined) {
    throw new ValidationError("bundle", "缺少 manifest.json");
  }
  if (packages.size > MAX_BUNDLE_SKILLS) {
    throw new PayloadTooLargeError("bundle_skills", MAX_BUNDLE_SKILLS, packages.size);
  }
  return { manifest, packages };
}

export function writeArchive(
  manifest: BundleManifest,
  packages: Map<string, Uint8Array>,
): Uint8Array {
  const encoded = new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
  const entries: Zippable = {
    [MANIFEST_ENTRY]: [encoded, { level: 6 }],
  };
  for (const [key, data] of packages) {
    entries[`skills/${key}.zip`] = [data, { level: 0 }];
  }
  return zipSync(entries);
}
