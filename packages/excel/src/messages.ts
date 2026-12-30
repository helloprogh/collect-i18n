import { createParser } from "@intlify/message-compiler";

function signature(value: string) {
  const { body } = createParser({ location: false, onError: error => { throw error; } }).parse(value);
  const cases = "cases" in body ? body.cases : [body];
  const tokens = new Set<string>();
  for (const message of cases) {
    for (const item of message.items) {
      if ("index" in item) tokens.add(`{${item.index}}`);
      else if ("key" in item) {
        if (typeof item.key === "string") tokens.add(`{${item.key}}`);
        else {
          // Both literal and bare linked keys refer to the same message.
          const key = item.key;
          const ref = "index" in key ? `{${key.index}}` : "key" in key ? `{${key.key}}` : key.value;
          const modifier = "modifier" in item && item.modifier ? "." + item.modifier.value : "";
          tokens.add(`@${modifier}:${ref}`);
        }
      }
    }
  }
  return { tokens, plural: cases.length > 1 };
}

/** Compare semantic arguments, not their position or repetition count.
 * Different languages can legitimately use different numbers of plural cases. */
export function messageMismatch(source: string, translation: string): string | undefined {
  if (!/[{}@|]/.test(source) && !/[{}@|]/.test(translation)) return;
  let original, translated;
  try {
    original = signature(source);
  } catch {
    // A legacy/custom source may not use Vue I18n grammar. Still protect
    // recognizable arguments without imposing new grammar on that project.
    const placeholders = (value: string) => new Set(value.match(/\{(?:[\w$.-]+)\}/g) ?? []);
    original = { tokens: placeholders(source), plural: false };
    translated = { tokens: placeholders(translation), plural: false };
  }
  try { translated ??= signature(translation); }
  catch (error) {
    return `英文不符合 Vue I18n 语法：${error instanceof Error ? error.message : String(error)}`;
  }
  const missing = [...original.tokens].filter(item => !translated.tokens.has(item));
  const added = [...translated.tokens].filter(item => !original.tokens.has(item));
  return [
    missing.length && "缺少 " + missing.join("、"),
    added.length && "多出 " + added.join("、"),
    original.plural && !translated.plural && "缺少复数分支 |",
  ].filter(Boolean).join("，") || undefined;
}
