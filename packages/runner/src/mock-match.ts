import type { Request } from "playwright-core";
import type { ParsedTriggerPlan } from "./plan.js";

type Rule = ParsedTriggerPlan["mocks"][number];
export type IncomingRequest = Pick<Request, "url" | "method" | "postData" | "headers">;

// A single star is limited to one path component in path rules. Full URL
// rules retain their original semantics: only '?' stops a single star.
// Track matching prefixes rather than backtracking through adjacent globs.
function matchesGlob(pattern: string, text: string, separator: "/" | "?"): boolean {
  const start = pattern.indexOf("*");
  if (start < 0) return text === pattern;
  if (!text.startsWith(pattern.slice(0, start)) || !text.endsWith(pattern.slice(pattern.lastIndexOf("*") + 1))) {
    return false;
  }
  const prefixes = new Uint8Array(text.length + 1);
  prefixes[start] = 1;
  for (let i = start; i < pattern.length; i++) {
    if (pattern[i] === "*") {
      const across = pattern[i + 1] === "*";
      if (across) i++;
      // A wildcard can consume another character or match the empty string.
      for (let end = start + 1; end <= text.length; end++) {
        if (prefixes[end - 1] && (across || text[end - 1] !== separator)) prefixes[end] = 1;
      }
    } else {
      // Update backwards so each literal consumes exactly one character.
      for (let end = text.length; end > start; end--) {
        prefixes[end] = text[end - 1] === pattern[i] ? prefixes[end - 1] : 0;
      }
      prefixes[start] = 0;
    }
  }
  return prefixes[text.length] === 1;
}

function hasFields(params: URLSearchParams, fields: Record<string, unknown>): boolean {
  return Object.entries(fields).every(([key, value]) => typeof value === "string" && params.has(key, value));
}

function includesJson(actual: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== "object") return actual === expected;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length &&
      expected.every((item, index) => includesJson(actual[index], item));
  }
  if (!actual || typeof actual !== "object" || Array.isArray(actual)) return false;
  return Object.entries(expected).every(([key, value]) =>
    Object.hasOwn(actual, key) && includesJson((actual as Record<string, unknown>)[key], value));
}

function matchesBody(request: IncomingRequest, expected: Record<string, unknown>): boolean {
  try {
    const body = request.postData();
    if (body == null) return false;
    const mediaType = request.headers()["content-type"]?.split(";", 1)[0].trim().toLowerCase();
    if (mediaType === "application/x-www-form-urlencoded") {
      return hasFields(new URLSearchParams(body), expected);
    }
    // Some fetch callers send JSON with the browser's default text/plain.
    return includesJson(JSON.parse(body), expected);
  } catch {
    // A malformed body is a miss. Never surface its contents in diagnostics.
    return false;
  }
}

/** Return the first mismatched field, or undefined if the rule applies. */
export function matchMock(
  rule: Rule,
  request: IncomingRequest,
): "url" | "method" | "query" | "requestBody" | undefined {
  const raw = request.url();
  const url = URL.parse(raw);
  if (!url) return "url";
  const pathRule = rule.url.startsWith("/");
  const queryAt = pathRule ? rule.url.indexOf("?") : -1;
  const pattern = queryAt < 0 ? rule.url : rule.url.slice(0, queryAt);
  if (!matchesGlob(pattern, pathRule ? url.pathname : raw, pathRule ? "/" : "?")) return "url";
  if (rule.method && rule.method !== request.method()) return "method";
  if (queryAt >= 0) {
    for (const [name, value] of new URLSearchParams(rule.url.slice(queryAt + 1))) {
      if (!url.searchParams.has(name, value)) return "query";
    }
  }
  if (rule.query && !hasFields(url.searchParams, rule.query)) return "query";
  if (rule.requestBody && !matchesBody(request, rule.requestBody)) return "requestBody";
  return undefined;
}
