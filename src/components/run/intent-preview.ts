/** 运行列表展示用摘要的长度上限（Unicode 码点，含末尾省略号）。 */
export const INTENT_PREVIEW_MAX_CHARS = 160;

const ELLIPSIS = "…";

type GraphemeSegmenter = {
  segment(input: string): Iterable<{ segment: string }>;
};

function graphemeSegmenter(): GraphemeSegmenter | null {
  const Segmenter = (
    Intl as unknown as {
      Segmenter?: new (
        locale: string,
        options: { granularity: "grapheme" },
      ) => GraphemeSegmenter;
    }
  ).Segmenter;
  return Segmenter === undefined
    ? null
    : new Segmenter("zh", { granularity: "grapheme" });
}

/** 去掉一行的块级 Markdown 前缀；嵌套引用/列表逐层剥掉。 */
function stripBlockPrefixes(line: string): string {
  let current = line.replace(/^\s{0,3}(?:>\s?)+/, "");
  for (;;) {
    const next = current
      .replace(/^\s{0,3}#{1,6}(?:\s+|$)/, "")
      .replace(/^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s+/, "")
      .replace(/^\[[ xX]\]\s+/, "");
    if (next === current) return current;
    current = next;
  }
}

/** 去掉行内 Markdown 标记，保留可读文字；代码围栏内容由调用方绕过本函数。 */
function stripInlineMarkup(line: string): string {
  return (
    line
      .replace(/<!--.*?-->/g, " ")
      // 自动链接保留地址文字，避免被当作 HTML 标签整段删除。
      .replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/g, "$1")
      .replace(/<([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>/g, "$1")
      .replace(/<\/?[A-Za-z][^>]*>/g, "")
      // 图片与链接保留可读文字；先处理图片，避免被链接规则吃掉 `!`。
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/!\[([^\]]*)\]\[[^\]]*\]/g, "$1")
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
      // 行内代码保留内容，只去掉反引号。
      .replace(/`+([^`]*?)`+/g, "$1")
      .replace(/`/g, "")
      .replace(/~~(.+?)~~/g, "$1")
      .replace(/(\*\*\*|___)(.+?)\1/g, "$2")
      .replace(/(\*\*|__)(.+?)\1/g, "$2")
      .replace(/\*([^*\n]+?)\*/g, "$1")
      .replace(/(?<![\p{L}\p{N}_])_([^_\n]+?)_(?![\p{L}\p{N}_])/gu, "$1")
  );
}

function isHorizontalRule(line: string): boolean {
  return /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(line);
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);
}

function truncatePreview(text: string): string {
  if (Array.from(text).length <= INTENT_PREVIEW_MAX_CHARS) return text;
  const limit = INTENT_PREVIEW_MAX_CHARS - 1;
  const segmenter = graphemeSegmenter();
  if (segmenter !== null) {
    let used = 0;
    let output = "";
    for (const part of segmenter.segment(text)) {
      const count = Array.from(part.segment).length;
      if (used + count > limit) break;
      used += count;
      output += part.segment;
    }
    return `${output}${ELLIPSIS}`;
  }
  return `${Array.from(text).slice(0, limit).join("")}${ELLIPSIS}`;
}

/**
 * 从启动诉求原文生成列表展示用单行摘要。
 *
 * - 只读纯函数：不缓存、不访问网络，唯一来源是 `workflow_run.intent_markdown`。
 * - 去掉 Markdown 结构标记与代码围栏，保留可读文字与代码内容；
 * - 连续空白折叠为一个空格；清洗后为空但原文非空时退回原文折叠空白；
 * - 超过 160 个 Unicode 码点时按字素边界截断并追加省略号。
 */
export function intentPreviewOf(markdown: string): string {
  if (markdown.trim() === "") return "";
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const lines: string[] = [];
  let inFence = false;
  for (const rawLine of normalized.split("\n")) {
    if (/^\s{0,3}(?:`{3,}|~{3,})/.test(rawLine)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      lines.push(rawLine);
      continue;
    }
    if (isHorizontalRule(rawLine) || isTableSeparator(rawLine)) continue;
    lines.push(stripInlineMarkup(stripBlockPrefixes(rawLine)));
  }
  const cleaned = lines.join(" ").replace(/\s+/g, " ").trim();
  const collapsed = markdown.replace(/\s+/g, " ").trim();
  const text = cleaned === "" ? collapsed : cleaned;
  return truncatePreview(text);
}
