import { createHash } from "node:crypto";
import { ValidationError } from "../../core/kernel/index.ts";
import type {
  RunInputImageMediaType,
  RunInputMediaType,
} from "./types.ts";

const IMAGE_EXT_BY_MEDIA: Record<RunInputImageMediaType, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const IMAGE_MEDIA_TYPES: readonly RunInputImageMediaType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
];

const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const GIF87 = "GIF87a";
const GIF89 = "GIF89a";
const RIFF = "RIFF";
const WEBP = "WEBP";

const ZIP_SIGNATURES = [
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06],
  [0x50, 0x4b, 0x07, 0x08],
];

const WINDOWS_RESERVED = new Set([
  "CON", "PRN", "AUX", "NUL",
  "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
  "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
]);

const MAX_NAME_LENGTH = 120;

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** 是否属于 4 种图片闭集；未知/旧值按附件处理。 */
export function isImageMediaType(mediaType: string): mediaType is RunInputImageMediaType {
  return (IMAGE_MEDIA_TYPES as readonly string[]).includes(mediaType);
}

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) return false;
  return signature.every((value, index) => bytes[index] === value);
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let text = "";
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(bytes[offset + index] ?? 0);
  }
  return text;
}

/** 按魔数判定图片类型；不信任客户端声明的 Content-Type。 */
export function sniffMediaType(bytes: Uint8Array): RunInputImageMediaType | null {
  if (startsWith(bytes, PNG_SIGNATURE)) return "image/png";
  if (startsWith(bytes, JPEG_SIGNATURE)) return "image/jpeg";
  if (bytes.length >= 6) {
    const head = asciiAt(bytes, 0, 6);
    if (head === GIF87 || head === GIF89) return "image/gif";
  }
  if (bytes.length >= 12 && asciiAt(bytes, 0, 4) === RIFF && asciiAt(bytes, 8, 4) === WEBP) {
    return "image/webp";
  }
  return null;
}

function hasZipSignature(bytes: Uint8Array): boolean {
  return ZIP_SIGNATURES.some((signature) => startsWith(bytes, signature));
}

/** 共用安全检查：取最后一段路径、去控制/非法字符、空白折叠、去首尾点与空格。 */
function cleanRawName(raw: string): string {
  return raw
    .replace(/^.*[\\/]/, "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"|?*]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "");
}

/** 拆出最后一个扩展名（`.` 不在首位、且不是末尾点）；无扩展名时 ext 为空串。 */
function splitNameExtension(base: string): { stem: string; ext: string } {
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return { stem: base, ext: "" };
  return { stem: base.slice(0, dot), ext: base.slice(dot) };
}

/** ASCII 小写比较扩展名；保留原扩展名/大小写返回。 */
function asciiLower(text: string): string {
  return text.replace(/[A-Z]/g, (char) => char.toLowerCase());
}

/**
 * 判定初始资料媒体类型：
 * - 图片魔数优先（PNG/JPEG/WebP/GIF）；
 * - 非图片按清洗后文件名的扩展名映射：md/markdown → text/markdown，zip → application/zip（要求 ZIP 魔数），
 *   其他任意扩展名或无扩展名 → application/octet-stream；
 * - 客户端声明的 mediaType/Content-Type 不参与判定。
 */
export function resolveInputMediaType(rawName: string, bytes: Uint8Array): RunInputMediaType {
  const image = sniffMediaType(bytes);
  if (image !== null) return image;
  const base = cleanRawName(rawName);
  const lower = asciiLower(splitNameExtension(base).ext);
  if (lower === ".md" || lower === ".markdown") return "text/markdown";
  if (lower === ".zip") {
    if (!hasZipSignature(bytes)) {
      throw new ValidationError("file", "ZIP 文件内容与扩展名不匹配");
    }
    return "application/zip";
  }
  return "application/octet-stream";
}

/** 按 UTF-16 码元截断且不拆代理对。 */
function truncateUnits(text: string, maxUnits: number): string {
  if (maxUnits <= 0) return "";
  if (text.length <= maxUnits) return text;
  let cut = text.slice(0, maxUnits);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

/** 长度 ≤maxLength；有扩展名时截断 stem 并保留扩展名，stem 不得为空。 */
function clampName(name: string, fallbackStem: string): string {
  if (name.length <= MAX_NAME_LENGTH) return name;
  const { stem, ext } = splitNameExtension(name);
  if (ext === "") return truncateUnits(name, MAX_NAME_LENGTH);
  if (ext.length >= MAX_NAME_LENGTH) return truncateUnits(name, MAX_NAME_LENGTH);
  const maxStem = MAX_NAME_LENGTH - ext.length;
  let cutStem = truncateUnits(stem, maxStem).replace(/[. ]+$/, "");
  if (cutStem === "") cutStem = truncateUnits(fallbackStem, maxStem);
  if (cutStem === "") cutStem = truncateUnits(stem, maxStem);
  return `${cutStem}${ext}`;
}

/**
 * 清洗 task-space 文件名：
 * - 只保留最后一段、去控制字符/Windows 非法字符、空白折叠、去开头连续点与末尾点/空格；
 * - 不得以点开头（client 的 WorkspaceInputsPort 会拒绝）；
 * - 图片扩展名对齐魔数类型；附件保留原扩展名/大小写/无扩展名；
 * - 空名回退图片 `image`、附件 `file`；长度 ≤120；Windows 保留名加 `_` 前缀；
 * - `used` 存在时按 `-2`/`-3` 去重并保留扩展名。
 */
export function sanitizeInputName(
  raw: string,
  mediaType: RunInputMediaType,
  used?: Set<string>,
): string {
  let base = cleanRawName(raw);
  let fallbackStem: string;
  if (isImageMediaType(mediaType)) {
    const ext = IMAGE_EXT_BY_MEDIA[mediaType];
    fallbackStem = "image";
    if (base === "" || base === "." || base === "..") base = fallbackStem;
    base = IMAGE_EXT.test(base) ? base.replace(IMAGE_EXT, ext) : `${base}${ext}`;
  } else {
    fallbackStem = "file";
    if (base === "" || base === "." || base === "..") base = fallbackStem;
  }
  base = clampName(base, fallbackStem);

  const { stem } = splitNameExtension(base);
  if (WINDOWS_RESERVED.has(stem.toUpperCase())) {
    base = clampName(`_${base}`, fallbackStem);
  }

  if (used === undefined) return base;
  let candidate = base;
  let index = 2;
  while (used.has(candidate)) {
    const parts = splitNameExtension(base);
    const suffix = `-${index}`;
    if (parts.ext !== "" && parts.stem.length > 0 && parts.ext.length + suffix.length < MAX_NAME_LENGTH) {
      const maxStem = MAX_NAME_LENGTH - parts.ext.length - suffix.length;
      let cutStem = truncateUnits(parts.stem, maxStem).replace(/[. ]+$/, "");
      if (cutStem === "") cutStem = truncateUnits(fallbackStem, maxStem);
      candidate = `${cutStem}${suffix}${parts.ext}`;
    } else if (parts.ext !== "") {
      candidate = truncateUnits(`${parts.stem}${suffix}${parts.ext}`, MAX_NAME_LENGTH);
    } else {
      candidate = truncateUnits(`${parts.stem}${suffix}`, MAX_NAME_LENGTH);
    }
    index += 1;
  }
  used.add(candidate);
  return candidate;
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function ensureInputId(value: unknown, field: string): string {
  if (typeof value !== "string" || !isUuid(value)) {
    throw new ValidationError(field, "必须是 UUID");
  }
  return value;
}
