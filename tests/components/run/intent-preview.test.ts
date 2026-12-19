import { describe, expect, test } from "bun:test";
import {
  INTENT_PREVIEW_MAX_CHARS,
  intentPreviewOf,
} from "../../../src/components/run/intent-preview.ts";

function hasLoneSurrogate(value: string): boolean {
  return Array.from(value).some((part) => {
    const code = part.codePointAt(0) ?? 0;
    return code >= 0xd800 && code <= 0xdfff;
  });
}

describe("intentPreviewOf 列表提交内容预览", () => {
  test("空串与纯空白返回空预览，不回落默认文案", () => {
    expect(intentPreviewOf("")).toBe("");
    expect(intentPreviewOf("   \n\t ")).toBe("");
  });

  test("去掉标题、列表、引用、链接与行内代码标记，保留可读文字", () => {
    const markdown = [
      "# 修复登录",
      "",
      "- 阅读 **[需求文档](https://example.com/spec)**",
      "> 修改 `LoginForm.tsx` 并运行测试",
      "",
      "```ts",
      "const retry = true;",
      "```",
    ].join("\r\n");
    const preview = intentPreviewOf(markdown);
    expect(preview).toBe(
      "修复登录 阅读 需求文档 修改 LoginForm.tsx 并运行测试 const retry = true;",
    );
    expect(preview).not.toContain("\n");
    expect(preview).not.toContain("#");
    expect(preview).not.toContain("**");
    expect(preview).not.toContain("`");
    expect(preview).not.toContain("](");
  });

  test("图片与链接保留文字，粗斜体与删除线去掉标记", () => {
    const preview = intentPreviewOf(
      "![登录截图](/tmp/a.png) *斜体* __粗体__ ~~删除~~ snake_case_name 保留",
    );
    expect(preview).toBe("登录截图 斜体 粗体 删除 snake_case_name 保留");
  });

  test("代码块内容按纯文本保留，不按 Markdown 清洗", () => {
    expect(intentPreviewOf("```html\n<b>保留</b> *原样*\n```")).toBe("<b>保留</b> *原样*");
  });

  test("清洗后为空但原文非空时退回原文折叠空白", () => {
    expect(intentPreviewOf("<br>")).toBe("<br>");
  });

  test("长度上限为 160 个 Unicode 码点，超长时按字素截断并追加省略号", () => {
    const exact = "长".repeat(INTENT_PREVIEW_MAX_CHARS);
    expect(intentPreviewOf(exact)).toBe(exact);

    const preview = intentPreviewOf("长".repeat(INTENT_PREVIEW_MAX_CHARS + 1));
    expect(Array.from(preview)).toHaveLength(INTENT_PREVIEW_MAX_CHARS);
    expect(preview.endsWith("…")).toBe(true);
    expect(preview).toBe(`${"长".repeat(INTENT_PREVIEW_MAX_CHARS - 1)}…`);
  });

  test("超长代理对与组合字符不切坏", () => {
    const emoji = intentPreviewOf("😀".repeat(200));
    expect(emoji.endsWith("…")).toBe(true);
    expect(Array.from(emoji).length).toBeLessThanOrEqual(INTENT_PREVIEW_MAX_CHARS);
    expect(hasLoneSurrogate(emoji)).toBe(false);

    const combining = intentPreviewOf("e\u0301".repeat(100));
    expect(combining.endsWith("…")).toBe(true);
    const body = combining.slice(0, -1);
    expect(body.length % 2).toBe(0);
    for (let index = 0; index < body.length; index += 2) {
      expect(body.slice(index, index + 2)).toBe("e\u0301");
    }
  });
});
