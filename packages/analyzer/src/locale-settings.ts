import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import type { Node } from '@babel/types'
import type { ProjectConfig } from '@collect-i18n/core'
import fg from 'fast-glob'

import { literal, parseScript, splitSource, walk } from './router-ast.js'

type StorageSetting = NonNullable<ProjectConfig['browser']['localeStorage']>[number]
interface Settings {
  localeCookie?: ProjectConfig['browser']['localeCookie']
  localeStorage: StorageSetting[]
}

const chinese = /^zh(?:[-_]?(?:cn|hans(?:[-_]?cn)?))?$/i
const englishToChinese: Record<string, string> = {
  en: 'zh', 'en-US': 'zh-CN', 'en-us': 'zh-cn', en_US: 'zh_CN', en_us: 'zh_cn',
}

function isLocaleKey(key: string): boolean {
  // Match appLocale, 'x-gde-locale' and LANGUAGE_KEY, never e.g. auth-token,
  // languagePack or localeHistory. Opaque keys require explicit configuration.
  if (!/^[\w.:-]{1,200}$/.test(key) || /token|secret|pass(word)?|auth|credential/i.test(key)) return false
  return /(?:^|[_.:-])(?:locale|lang(?:uage)?)(?:[_.:-]?(?:key|code|cookie))?$/i
    .test(key.replace(/([a-z0-9])([A-Z])/g, '$1-$2'))
}

function memberName(node: Node): string | undefined {
  if (node.type === 'Identifier') return node.name
  if (node.type !== 'MemberExpression' || node.computed || node.property.type !== 'Identifier') return
  const object = memberName(node.object)
  if (object) return object + '.' + node.property.name
}

/** Only inspect literal reads and locale-cookie writes. Never import the app. */
function inspectSettings(file: string, script: string, settings: Settings): void {
  const tree = parseScript(file, script)
  if (!tree) return
  const constants = new Map<string, string>()
  const locales = new Set<string>()
  const structured = new Set<Node>()
  const parsedNames = new Set<string>()
  walk(tree.program, node => {
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
      const value = literal(node.init)
      if (value) constants.set(node.id.name, value)
    }
    const value = node.type === 'ObjectProperty' && !node.computed && node.key.type === 'Identifier'
      ? node.key.name : literal(node)
    if (value && chinese.test(value)) locales.add(value)
    // A JSON preferences object cannot be replaced by a plain locale string.
    if (node.type === 'CallExpression' && memberName(node.callee) === 'JSON.parse' && node.arguments[0]) {
      walk(node.arguments[0], child => {
        structured.add(child)
        if (child.type === 'Identifier') parsedNames.add(child.name)
      })
    }
  })
  const resolve = (node?: Node) => node?.type === 'Identifier' ? constants.get(node.name) : literal(node)
  function add(area: 'cookie' | StorageSetting['area'], key?: string, hint?: string, write = false) {
    if (!key || !isLocaleKey(key)) return
    const paired = hint && Object.hasOwn(englishToChinese, hint) ? englishToChinese[hint] : undefined
    const value = (hint && chinese.test(hint) ? hint : undefined)
      ?? (paired && locales.has(paired) ? paired : undefined)
      ?? (area === 'cookie' && locales.has('zh_CN') ? 'zh_CN' : undefined)
      ?? locales.values().next().value ?? paired
    if (!value) return
    if (area === 'cookie') {
      // A switcher can serialize zh_CN while the reader maps it to zh-CN.
      // Prefer the spelling from a write to this specific cookie.
      if (!settings.localeCookie || (write && settings.localeCookie.name === key)) {
        settings.localeCookie = { name: key, value }
      }
    } else if (settings.localeStorage.length < 20 && !settings.localeStorage.some(s => s.area === area && s.name === key)) {
      settings.localeStorage.push({ area, name: key, value })
    }
  }

  walk(tree.program, (node, parent) => {
    if (node.type === 'AssignmentExpression' && memberName(node.left) === 'document.cookie') {
      const prefix = node.right.type === 'TemplateLiteral' ? node.right.quasis[0]?.value.cooked : resolve(node.right)
      const match = prefix?.match(/^([\w.:-]+)=([^;]*)/)
      if (match) add('cookie', match[1], match[2], true)
    }
    if (node.type !== 'CallExpression' || structured.has(node)) return
    const fn = memberName(node.callee)?.replace(/^(?:window|globalThis)\./, '')
    const key = resolve(node.arguments[0])
    const hint = parent?.type === 'BinaryExpression' || parent?.type === 'LogicalExpression'
      ? resolve(parent.left === node ? parent.right : parent.left) : undefined
    if (fn === 'localStorage.getItem' || fn === 'sessionStorage.getItem') {
      if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier' && parsedNames.has(parent.id.name)) return
      add(fn === 'localStorage.getItem' ? 'localStorage' : 'sessionStorage', key, hint)
    } else if (fn && /^(?:(?:read|get|set)Cookie|\$?cookies?\.(?:get|set))$/i.test(fn)) {
      add('cookie', key, resolve(node.arguments[1]) ?? hint, /set/i.test(fn))
    }
  })
}

/** Bound preflight I/O and parse only language-related scripts, in priority order. */
export async function discoverLocaleSettings(projectRoot: string): Promise<Settings> {
  const settings: Settings = { localeStorage: [] }
  const files = await fg('{src,app}/**/*.{vue,ts,tsx,js,jsx,mts,mjs,cts,cjs}', {
    cwd: projectRoot, followSymbolicLinks: false, stats: true, suppressErrors: true,
    ignore: ['**/{node_modules,dist,coverage,__tests__,__mocks__,tests,test,e2e}/**', '**/*.{spec,test,stories,d}.*'],
  })
  const priority = (file: string) => /i18n|locale|lang/i.test(file) ? 0 : /(?:^|\/)(?:main|app)\./i.test(file) ? 1 : 2
  files.sort((a, b) => priority(a.path) - priority(b.path) || a.path.localeCompare(b.path))
  let budget = 2_000_000
  for (const { path, stats } of files.slice(0, 512)) {
    if (!stats || stats.size > budget || stats.size > 256_000) continue
    budget -= stats.size
    const source = await readFile(join(projectRoot, path), 'utf8').catch(() => '')
    if (!/(?:localStorage|sessionStorage|cookie)/i.test(source) || !/(?:lang|locale)/i.test(source)) continue
    inspectSettings(path, splitSource(path, source).script, settings)
  }
  return settings
}
