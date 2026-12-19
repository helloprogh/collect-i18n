/** Read only public Vue I18n properties. Legacy uses a string, Composition a ref. */
interface LocaleHost {
  locale?: string | { value: string }
  availableLocales?: readonly string[]
}

export interface LocaleState {
  active: string
  chinese: boolean
}

function isSimplifiedChinese(locale: string): boolean {
  return /^zh(?:[-_]?hans)?(?:[-_]?cn)?$/i.test(locale)
}

/** Only switch to an actual loaded language, preserving the application's spelling. */
export function inspectLocale(global: object, selectChinese: boolean): LocaleState | undefined {
  const host = global as LocaleHost
  const read = () => typeof host.locale === 'string' ? host.locale : host.locale?.value
  let active = read()
  if (typeof active !== 'string') return
  if (selectChinese && !(isSimplifiedChinese(active) && host.availableLocales?.includes(active))) {
    const choices = host.availableLocales?.filter(isSimplifiedChinese) ?? []
    const preferred = choices.find(code => /^zh[-_]cn$/i.test(code)) ?? choices[0]
    if (preferred) {
      try {
        if (typeof host.locale === 'string') host.locale = preferred
        else if (host.locale) host.locale.value = preferred
      } catch { /* The runner will reject a read-only Composer still rendering another language. */ }
      active = read() ?? active
    }
  }
  return { active, chinese: isSimplifiedChinese(active) }
}
