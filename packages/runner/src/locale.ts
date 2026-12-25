import { decodeHTMLStrict } from "entities/decode";

export interface LocaleProbe {
  locales: Array<{ active: string; chinese: boolean }>;
  samples: Array<{ key: string; text: string }>;
}

const han = /\p{Script=Han}/u;
const compact = (text: string) => text.normalize("NFKC").replace(/\s+/gu, "");

// Attribute values can contain '>' or a plural separator. Ignore complete
// tags before inspecting alternatives, but preserve comparisons like 3 < 5.
const markup = /<!--[\s\S]*?-->|<\/?[a-zA-Z][\w:.-]*(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gu;

// Resolve Vue I18n message links from the source catalog without running a
// message compiler. Bound the expansion even for recursive catalogs.
function resolveLinks(source: string, catalog: ReadonlyMap<string, string>): string {
  const link = /@(?:\.\w+)?:([\w.-]+)/g;
  for (let depth = 0; depth < 5 && source.includes("@"); depth++) {
    let budget = 16_384;
    const next = source.replace(link, (original, key: string) => {
      const linked = catalog.get(key);
      if (!linked || (budget -= linked.length) < 0) return original;
      return linked;
    });
    if (source === next) break;
    source = next;
  }
  return source;
}

// The marker identifies the key, never the text. Compare only fixed parts
// so placeholders, plural alternatives and markup need not appear verbatim.
function matchesSource(source: string, rendered: string): boolean | undefined {
  const text = compact(rendered);
  if (!han.test(source) && !(source.includes("&#") && han.test(decodeHTMLStrict(source)))) return undefined;
  let neutral = false;
  for (const part of source.replace(markup, "{}").split("|")) {
    const fragments = part.split(/\{[^{}]*\}|@(?:\.\w+)?:[\w.-]+|\$t\([^)]*\)/gu)
      .filter(Boolean).map(raw => {
        // Decode once after splitting, so escaped HTML, pipes and braces stay literal.
        const decoded = raw.includes("&") ? decodeHTMLStrict(raw) : raw;
        const label = compact(decoded);
        // The same translation may also be rendered as ordinary escaped text.
        return { label, matches: text.includes(label) || (decoded !== raw && text.includes(compact(raw))) };
      }).filter(fragment => fragment.label);
    const labels = fragments.filter(fragment => han.test(fragment.label));
    if (labels.length) {
      if (labels.every(label => label.matches)) return true;
    } else if (fragments.length ? fragments.every(fragment => fragment.matches) : !/\p{Letter}/u.test(text)) {
      // A count-only alternative such as "无结果 | {n}" permits "12",
      // but cannot explain an English fallback like "No results".
      neutral = true;
    }
  }
  return neutral ? undefined : false;
}

/** A non-Chinese Composer or rendered fallback is a veto, even for a one-key run. */
export function localeIssue(
  sourceTexts: ReadonlyMap<string, string>,
  probe: LocaleProbe,
  target?: { key: string; text: string },
): string | undefined {
  const foreign = probe.locales.find(state => !state.chinese);
  if (foreign) {
    const code = /^[\w-]{1,36}$/.test(foreign.active) ? foreign.active : "未知";
    return `Vue I18n 当前语言为 ${code}`;
  }
  let confirmed = probe.locales.length > 0;
  for (const sample of target ? [target, ...probe.samples] : probe.samples) {
    const source = sourceTexts.get(sample.key);
    if (!source) continue;
    const match = matchesSource(resolveLinks(source, sourceTexts), sample.text);
    if (match === false) return `界面词条 ${sample.key} 与中文源文案不符`;
    if (match) confirmed = true;
  }
  if (target && !confirmed) return "无法从 Vue I18n 或可见词条确认中文界面";
}

/** Preserve ordinary and hash-router queries, including unrelated anchors. */
export function chineseRoute(url: string): string {
  const target = new URL(url);
  const setLanguage = (params: URLSearchParams) => {
    params.set("locale", "zh-CN");
    params.set("lang", "zh-CN");
  };
  setLanguage(target.searchParams);
  if (target.hash.startsWith("#/")) {
    const route = new URL(target.hash.slice(1), target.origin);
    setLanguage(route.searchParams);
    target.hash = route.pathname + route.search + route.hash;
  }
  return target.href;
}
