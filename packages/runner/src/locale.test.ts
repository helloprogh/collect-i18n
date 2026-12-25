import { describe, expect, it } from "vitest";
import { chineseRoute, localeIssue } from "./locale.js";

const catalog = new Map([
  ["title", "项目设置"], ["save", "保存"], ["count", "共 {count} 个"],
  ["greeting", "你好，{user}"], ["product", "API"], ["number", "{n}"],
  ["alias", "@:save"], ["summary", "无结果 | {n}"],
  ["plural", "没有消息 | 一条消息 | {n} 条消息"],
]);
const chinese = { locales: [{ active: "zh_CN", chinese: true }], samples: [] };

describe("capture language", () => {
  it("requires Chinese for just one key, even when the Composer reports Chinese", () => {
    expect(localeIssue(catalog, chinese, { key: "save", text: "Save" })).toContain("save");
    expect(localeIssue(catalog, chinese, { key: "greeting", text: "Hello 王" })).toContain("greeting");
    expect(localeIssue(catalog, chinese, { key: "save", text: "保存" })).toBeUndefined();
  });

  it("checks linked messages and numeric plural branches without following cycles forever", () => {
    expect(localeIssue(catalog, chinese, { key: "alias", text: "Save" })).toContain("alias");
    expect(localeIssue(catalog, chinese, { key: "alias", text: "保存" })).toBeUndefined();
    expect(localeIssue(catalog, chinese, { key: "summary", text: "No results" })).toContain("summary");
    expect(localeIssue(catalog, chinese, { key: "summary", text: "42" })).toBeUndefined();
    const recursive = new Map([["label", "@:label 标题"]]);
    expect(localeIssue(recursive, chinese, { key: "label", text: "Title" })).toContain("label");
  });

  it("checks surrounding translations, including keys outside the selection", () => {
    const context = { ...chinese, samples: [{ key: "title", text: "Settings" }] };
    expect(localeIssue(catalog, context, { key: "save", text: "保存" })).toContain("title");
    expect(localeIssue(catalog, { samples: [], locales: [{ active: "en-US", chinese: false }] },
      { key: "product", text: "API" })).toContain("en-US");
  });

  it("ignores tags and quoted attributes without losing the fixed parts of a dialog", () => {
    const source = '确认删除<strong title="提示 > 3 | 备份">{name}</strong>和<em>当前图层</em>吗？';
    const messages = new Map([["body", source]]);
    for (const text of ["确认删除示例和当前图层吗？", source]) {
      expect(localeIssue(messages, chinese, { key: "body", text })).toBeUndefined();
    }
    for (const text of ["Delete 示例?", "确认删除示例和another layer吗？", "备份"]) {
      expect(localeIssue(messages, chinese, { key: "body", text })).toContain("body");
      expect(localeIssue(messages, { ...chinese, samples: [{ key: "body", text }] })).toContain("body");
    }
  });

  it("matches decoded HTML references as well as literal text, decoding only once", () => {
    const source = "确认&nbsp;&ldquo;甲&amp;乙&rdquo;&#x3001;&quot;丙&apos;&hellip;&lt;b&gt;&#124;保存&amp;lt;";
    const rendered = "确认\u00a0“甲&乙”、\"丙'…<b>|保存&lt;";
    const messages = new Map([["body", source]]);
    for (const text of [source, rendered]) {
      expect(localeIssue(messages, chinese, { key: "body", text })).toBeUndefined();
    }
    for (const text of ["保存&lt;", rendered.replace("<b>", ""), rendered.replace("&lt;", "<")]) {
      expect(localeIssue(messages, chinese, { key: "body", text })).toContain("body");
    }
  });

  it("checks numeric Han references even without literal Han and respects the Composer veto", () => {
    const messages = new Map([["body", "&#X4E2D;&#25991;&#x1F4C2;"]]);
    const target = { key: "body", text: "中文📂" };
    expect(localeIssue(messages, { locales: [], samples: [] }, target)).toBeUndefined();
    expect(localeIssue(messages, chinese, { key: "body", text: "English" })).toContain("body");
    expect(localeIssue(messages, { samples: [], locales: [{ active: "en", chinese: false }] }, target)).toContain("en");
  });

  it("preserves literal comparisons and unknown or invalid character references", () => {
    const source = "金额 3 < 5 且 7 > 2&#0;&#xD800;&#1114112;&unknown;";
    const messages = new Map([["body", source]]);
    expect(localeIssue(messages, chinese, { key: "body", text: source })).toBeUndefined();
    expect(localeIssue(messages, chinese, { key: "body", text: source.replace("< 5 且 7 >", ">") })).toContain("body");
  });

  it("handles interpolated labels, plural variants, punctuation and language-neutral sources", () => {
    for (const [key, text] of [["count", "共3个"], ["plural", "4 条消息"], ["product", "API"],
      ["greeting", "你好, Alice"], ["number", "42"]]) {
      expect(localeIssue(catalog, chinese, { key, text })).toBeUndefined();
    }
    const oldRuntime = { locales: [], samples: [] };
    expect(localeIssue(catalog, oldRuntime, { key: "save", text: "保存" })).toBeUndefined();
    expect(localeIssue(catalog, oldRuntime, { key: "product", text: "API" })).toContain("无法");
  });

  it("preserves unrelated URL fields and sets the language on both sides of a hash route", () => {
    const retry = chineseRoute("http://localhost/base/?theme=dark&lang=en#/account?tab=1&locale=en");
    expect(retry).toBe("http://localhost/base/?theme=dark&lang=zh-CN&locale=zh-CN#/account?tab=1&locale=zh-CN&lang=zh-CN");
    expect(chineseRoute(retry)).toBe(retry);
    expect(chineseRoute("http://localhost/start#heading")).toBe("http://localhost/start?locale=zh-CN&lang=zh-CN#heading");
  });
});
