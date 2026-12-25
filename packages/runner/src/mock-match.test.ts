import { describe, expect, it, vi } from "vitest";
import { matchMock } from "./mock-match.js";
import { mockRuleSchema, type MockRule } from "./plan.js";

function rule(url: string, options: Partial<MockRule> = {}) {
  return mockRuleSchema.parse({ id: "fixture", url, ...options });
}

function request(path: string, body: string | null = null, contentType = "application/json") {
  return {
    url: () => path.startsWith("/") ? "https://test.local" + path : path,
    method: () => body == null ? "GET" : "POST",
    postData: vi.fn(() => body),
    headers: () => ({ "content-type": contentType }),
  };
}

describe("matchMock", () => {
  it("keeps path rules anchored and treats punctuation literally", () => {
    const spec = rule("/api/v1.2/list+active");
    expect(matchMock(spec, request("/api/v1.2/list+active?view=all"))).toBeUndefined();
    for (const url of ["/api/v1.2/list+active/", "/v2/api/v1.2/list+active", "/api/v1X2/listactive", "bad URL"]) {
      expect(matchMock(spec, request(url))).toBe("url");
    }
  });

  it("limits path stars to one component unless doubled", () => {
    const spec = rule("/api/*/detail");
    expect(matchMock(spec, request("/api/42/detail?v=2"))).toBeUndefined();
    expect(matchMock(spec, request("/api/a/42/detail"))).toBe("url");
    expect(matchMock(rule("/api/**/detail"), request("/api/a/42/detail?x"))).toBeUndefined();
    expect(matchMock(rule("/api/*"), request("/api/archive?id=42"))).toBeUndefined();
    expect(matchMock(rule("/api/*"), request("/api/archive/42?id=42"))).toBe("url");
  });

  it("preserves full URL matching, where only a double star can span the query separator", () => {
    const incoming = request("/api/path/42?active=true");
    expect(matchMock(rule("https://test.local/api/*"), incoming)).toBe("url");
    expect(matchMock(rule("https://test.local/api/**"), incoming)).toBeUndefined();
    expect(matchMock(rule("**/api/*?active=true"), incoming)).toBeUndefined();
    expect(matchMock(rule("**/api/*?active=false"), incoming)).toBe("url");
    expect(matchMock(rule("https://other.local/**"), incoming)).toBe("url");
    expect(matchMock(rule("**/api/**", { query: { active: "false" } }), incoming)).toBe("query");
  });

  it("handles ambiguous wildcard chains without exponential backtracking", () => {
    const spec = rule("/api/" + "*a".repeat(45) + "*b*");
    expect(matchMock(spec, request("/api/" + "a".repeat(200)))).toBe("url");
    expect(matchMock(spec, request("/api/" + "a".repeat(200) + "b"))).toBeUndefined();
  });

  it("combines inline and explicit decoded query parameters in any order", () => {
    const spec = rule("/api/*/orders?flag=&q=paid%20orders", { query: { page: "2", category: "新品" } });
    expect(matchMock(spec, request("/api/42/orders?page=2&category=%E6%96%B0%E5%93%81&q=paid+orders&flag&ts=99"))).toBeUndefined();
    expect(matchMock(spec, request("/api/42/orders?q=paid+orders&flag&page=3&category=新品"))).toBe("query");
    expect(matchMock(spec, request("/api/42/orders?flag&page=2&category=新品"))).toBe("query");
    expect(matchMock(spec, request("/api/42/orders?q=paid+orders&page=2&category=新品"))).toBe("query");
    expect(matchMock(rule("/api?a=2&a=1"), request("/api?a=1&a=2"))).toBeUndefined();
    expect(matchMock(rule("/api?a=2&a=1"), request("/api?a=1"))).toBe("query");
  });

  it("checks URL, method and query before attempting to parse a request body", () => {
    const incoming = request("/graphql?tab=active", "unparseable");
    const body = { requestBody: { operationName: "Detail" } };
    expect(matchMock(rule("/other", body), incoming)).toBe("url");
    expect(matchMock(rule("/graphql", { ...body, method: "GET" }), incoming)).toBe("method");
    expect(matchMock(rule("/graphql?tab=archived", body), incoming)).toBe("query");
    expect(matchMock(rule("/graphql", { body: { data: [] } }), incoming)).toBeUndefined();
    expect(incoming.postData).not.toHaveBeenCalled();
  });

  it("distinguishes GraphQL operations by nested, typed JSON subsets", () => {
    const variables = { id: 42, active: true, filter: { until: null }, rows: [{ index: 2 }, { index: 1 }] };
    const incoming = request("/graphql", JSON.stringify({
      operationName: "Detail", variables: { ...variables, extra: 1 }, extensions: {},
    }), "text/plain;charset=UTF-8");
    const operation = (fields: object, name = "Detail") => rule("/graphql", {
      method: "post", requestBody: { operationName: name, variables: fields },
    });
    expect(matchMock(operation({ id: 42, filter: { until: null } }), incoming)).toBeUndefined();
    expect(matchMock(operation({ rows: [{}, { index: 1 }] }), incoming)).toBeUndefined();
    expect(matchMock(operation({}, "List"), incoming)).toBe("requestBody");
    for (const fields of [{ id: "42" }, { active: 1 }, { filter: { missing: null } }, { rows: {} },
      { rows: [{ index: 2 }] }, { rows: [{ index: 1 }, { index: 2 }] }]) {
      expect(matchMock(operation(fields), incoming)).toBe("requestBody");
    }
  });

  it("treats missing or malformed JSON and inherited properties as mismatches", () => {
    const spec = rule("/search", { requestBody: { constructor: {} } });
    for (const body of [null, "", "{", "null", "[]", "{}", "42", "not JSON"]) {
      expect(matchMock(spec, request("/search", body))).toBe("requestBody");
    }
    expect(matchMock(spec, request("/search", '{"constructor":{"own":true}}'))).toBeUndefined();
  });

  it("supports URL-encoded form subsets without coercing JSON types", () => {
    const incoming = request("/search", "q=a+b&page=2&ignore=1", "Application/X-Www-Form-Urlencoded; charset=UTF-8");
    expect(matchMock(rule("/search", { requestBody: { q: "a b", page: "2" } }), incoming)).toBeUndefined();
    expect(matchMock(rule("/search", { requestBody: { page: 2 } }), incoming)).toBe("requestBody");
    expect(matchMock(rule("/search", { requestBody: { q: "a+b" } }), incoming)).toBe("requestBody");
  });
});
