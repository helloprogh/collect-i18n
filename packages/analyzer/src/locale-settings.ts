import { readFile } from 'node:fs/promises'
import path from 'node:path'

import type { Node, Program } from '@babel/types'
import type { ProjectConfig } from '@collect-i18n/core'
import fg from 'fast-glob'

import { literal, moduleBindings, parseScript, splitSource, walk } from './router-ast.js'
import { resolveFile } from './source-files.js'

type StorageSetting = NonNullable<ProjectConfig['browser']['localeStorage']>[number]
interface Settings {
  localeCookie?: ProjectConfig['browser']['localeCookie']
  localeStorage: StorageSetting[]
  localeCookieSources?: { read?: string; write?: string }
}

const chinese = /^zh(?:[-_]?(?:cn|hans(?:[-_]?cn)?))?$/i

function isLocaleKey(key: string): boolean {
  // Match language preferences, never e.g. auth-token,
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

type CookieUse = { key: string; file: string; write: boolean; value?: string }
type Resolve = (node?: Node, depth?: number) => string | undefined

/** Resolve literal constants in the bounded source set. No module execution
 * and no file reads outside the preflight scan, even for cyclic imports. */
function constantResolver(root: string, scripts: Map<string, string>) {
  const files = new Set(scripts.keys())
  const cache = new Map<string, ReturnType<typeof moduleBindings>>()
  function bindings(file: string, program?: Program) {
    if (!cache.has(file)) {
      const parsed = program ?? parseScript(file, scripts.get(file)!)?.program
      if (parsed) cache.set(file, moduleBindings(parsed))
    }
    return cache.get(file)
  }
  return function forFile(file: string, program: Program): Resolve {
    bindings(file, program)
    function resolve(node?: Node, depth = 0, from = file): string | undefined {
      if (!node || depth > 10) return
      if (node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression') return resolve(node.expression, depth + 1, from)
      if (node.type !== 'Identifier') return literal(node)
      const mod = bindings(from)
      const local = mod?.bindings.get(node.name)
      if (local) return resolve(local, depth + 1, from)
      const imported = mod?.imports.get(node.name)
      if (!imported) return
      const target = resolveFile(root, files, from, imported.path)
      if (target) return resolve(bindings(target)?.exports.get(imported.name), depth + 1, target)
    }
    return resolve
  }
}

/** Bind each spelling to its own cookie. A switcher can serialize a different
 * string from the one Vue I18n uses. Ambiguous names or values need configuration. */
function chooseCookie(uses: CookieUse[], settings: Settings) {
  const candidates = new Map<string, CookieUse[]>()
  for (const use of uses) {
    if (!candidates.has(use.key)) candidates.set(use.key, [])
    candidates.get(use.key)!.push(use)
  }
  const readers = [...candidates.values()].filter(group => group.some(use => !use.write))
  const groups = readers.length ? readers : [...candidates.values()]
  if (groups.length !== 1) return
  const group = groups[0]
  const values = new Set(group.map(use => use.value).filter((value): value is string => Boolean(value)))
  if (values.size !== 1) return
  settings.localeCookie = { name: group[0].key, value: [...values][0] }
  settings.localeCookieSources = {
    read: group.find(use => !use.write)?.file,
    write: group.find(use => use.write)?.file,
  }
}

function inspectSettings(file: string, program: Program, settings: Settings, uses: CookieUse[], resolve: Resolve): void {
  const constants = new Map<string, Node>()
  const comparisons = new Map<string, Set<string>>()
  const locales = new Set<string>()
  const structured = new Set<Node>()
  const parsedNames = new Set<string>()
  walk(program, node => {
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && node.init) {
      constants.set(node.id.name, node.init)
    }
    if (node.type === 'BinaryExpression' && ['===', '==', '!==', '!='].includes(node.operator)) {
      const id = node.left.type === 'Identifier' ? node.left : node.right
      const value = resolve(id === node.left ? node.right : node.left)
      if (id.type === 'Identifier' && value && chinese.test(value)) {
        if (!comparisons.has(id.name)) comparisons.set(id.name, new Set())
        comparisons.get(id.name)!.add(value)
      }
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
  function chineseValue(node?: Node, depth = 0): string | undefined {
    if (!node || depth > 6) return
    const value = resolve(node)
    if (value && chinese.test(value)) return value
    if (node.type === 'Identifier') return chineseValue(constants.get(node.name), depth + 1)
    if (node.type === 'ConditionalExpression') {
      const left = chineseValue(node.consequent, depth + 1)
      const right = chineseValue(node.alternate, depth + 1)
      return left && right && left !== right ? undefined : left ?? right
    }
  }

  function record(key: string | undefined, value?: string, write = false) {
    if (key && isLocaleKey(key)) uses.push({ key, file, write, value: value && chinese.test(value) ? value : undefined })
  }

  walk(program, (node, parent) => {
    if (node.type === 'AssignmentExpression' && memberName(node.left) === 'document.cookie') {
      // Resolve only the name and first value, never cookie attributes.
      if (node.right.type === 'TemplateLiteral') {
        const tpl = node.right
        // Only accept a complete name and value, stopping at the first
        // semicolon. An unknown interpolation must not become an empty prefix.
        let pair = tpl.quasis[0].value.cooked ?? ''
        for (let i = 0; !pair.includes(';') && i < tpl.expressions.length; i++) {
          const part = resolve(tpl.expressions[i]) ?? chineseValue(tpl.expressions[i])
          if (part === undefined) return
          pair += part + (tpl.quasis[i + 1].value.cooked ?? '')
        }
        const match = pair.match(/^([\w.:-]+)=([^;]*)/)
        if (match) record(match[1], match[2], true)
      } else {
        const pair = resolve(node.right)?.match(/^([\w.:-]+)=([^;]*)/)
        if (pair) record(pair[1], pair[2], true)
      }
    }
    if (node.type !== 'CallExpression' || structured.has(node)) return
    const fn = memberName(node.callee)?.replace(/^(?:window|globalThis|this)\./, '')
    const key = resolve(node.arguments[0])
    const hint = (parent?.type === 'BinaryExpression' && ['===', '==', '!==', '!='].includes(parent.operator))
      || (parent?.type === 'LogicalExpression' && parent.left === node && ['||', '??'].includes(parent.operator))
      ? resolve(parent.left === node ? parent.right : parent.left) : undefined
    if (fn === 'localStorage.getItem' || fn === 'sessionStorage.getItem') {
      if (!key || !isLocaleKey(key)) return
      if (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier' && parsedNames.has(parent.id.name)) return
      const value = hint && chinese.test(hint) ? hint : locales.size === 1 ? locales.values().next().value : undefined
      const area = fn === 'localStorage.getItem' ? 'localStorage' : 'sessionStorage'
      if (value && settings.localeStorage.length < 20 && !settings.localeStorage.some(s => s.area === area && s.name === key)) {
        settings.localeStorage.push({ area, name: key, value })
      }
    } else if (fn && /^(?:setCookie|\$?cookies?\.set)$/i.test(fn)) {
      record(key, chineseValue(node.arguments[1]), true)
    } else if (fn && /^(?:(?:read|get|use)Cookie|\$?cookies?\.get)$/i.test(fn)) {
      const binding = parent?.type === 'VariableDeclarator' ? parent.id :
        parent?.type === 'AssignmentPattern' ? parent.left : undefined
      const comparison = binding?.type === 'Identifier' ? comparisons.get(binding.name) : undefined
      if (comparison) {
        for (const value of comparison) record(key, value)
      } else record(key, hint)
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
  const scripts = new Map<string, string>()
  let budget = 2_000_000
  for (const { path: relative, stats } of files.slice(0, 512)) {
    if (!stats || stats.size > budget || stats.size > 256_000) continue
    budget -= stats.size
    const file = path.resolve(projectRoot, relative)
    const source = await readFile(file, 'utf8').catch(() => '')
    if (source) scripts.set(file, splitSource(file, source).script)
  }
  const uses: CookieUse[] = []
  const resolver = constantResolver(projectRoot, scripts)
  for (const [file, script] of scripts) {
    if (!/(?:localStorage|sessionStorage|cookie)/i.test(script)) continue
    const program = parseScript(file, script)?.program
    if (program) inspectSettings(path.relative(projectRoot, file).split(path.sep).join('/'),
      program, settings, uses, resolver(file, program))
  }
  chooseCookie(uses, settings)
  return settings
}
