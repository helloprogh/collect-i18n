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
