/** 预览图片的 MIME 白名单与统一上限；client 与编排侧共用同一组稳定值。 */
export const PREVIEW_IMAGE_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/avif",
] as const;

export type PreviewImageMediaType = (typeof PREVIEW_IMAGE_MEDIA_TYPES)[number];

/** 单张预览图片上限：8 MiB，与运行初始图片上传单张上限一致。 */
export const MAX_PREVIEW_IMAGE_BYTES = 8 * 1024 * 1024;

function isPreviewImageMediaType(value: string): value is PreviewImageMediaType {
  return (PREVIEW_IMAGE_MEDIA_TYPES as readonly string[]).includes(value);
}

/** 从响应头的 Content-Type 取媒体类型；缺省、非法或带参数不在白名单时返回 null。 */
export function previewImageMediaTypeOf(value: string | null | undefined): PreviewImageMediaType | null {
  if (value === null || value === undefined) return null;
  const [mediaType] = value.split(";", 1);
  const normalized = (mediaType ?? "").trim().toLowerCase();
  return isPreviewImageMediaType(normalized) ? normalized : null;
}
