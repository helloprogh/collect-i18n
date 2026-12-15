import { readFile } from 'node:fs/promises'
import path from 'node:path'

import type { RouteHint } from '@collect-i18n/core'
import fg from 'fast-glob'

import { collectRouteRecords, componentScriptInfo, concreteRoute, isRouterFile } from './router-ast.js'

const ignoredDirectories = [
  '**/{node_modules,dist,coverage,.git,.collect-i18n,__tests__,__mocks__,tests,test,e2e}/**',
  '**/*.{spec,test,stories,d}.*',
  '**/{en-us,en-US,en_US,zh-cn,zh-CN,zh_CN}/**',
]
const extensions = ['ts', 'mts', 'js', 'mjs', 'cjs', 'cts', 'jsx', 'tsx', 'vue']

export interface RouterDiscoveryResult {
  routerMode?: 'hash' | 'history'
  routes: string[]
  linkedRoutes?: string[]
  keyRouteHints?: Record<string, RouteHint[]>
}

export interface DiscoverRouterOptions {
  projectRoot: string
  roots?: string[]
  keys?: Iterable<string>
}

export function extractRouterInfoFromSource(source: string): RouterDiscoveryResult {
  const { routerMode, pages } = collectRouteRecords(new Map([['router.ts', source]]), () => undefined)
  return { routerMode, routes: [...pages.keys()] }
}

// A locale root may be src/locales or even a separate directory. Include the
// app source and router roots without walking other packages in a monorepo.
function patternsFor(projectRoot: string, roots?: string[]): string[] {
  const ext = '.{' + extensions.join(',') + '}'
  const patterns = new Set(['*' + ext, '{src,app,router,routes,views,pages}/**/*' + ext])
  for (const root of roots ?? []) {
    const relative = path.relative(projectRoot, path.resolve(projectRoot, root)).split(path.sep).join('/')
    if (relative.startsWith('..') || path.isAbsolute(relative)) continue
    const sourceRoot = relative.match(/^(.*?\bsrc)(?:\/|$)/)?.[1] ?? relative
    patterns.add((sourceRoot ? fg.escapePath(sourceRoot) + '/' : '') + '**/*' + ext)
  }
  return [...patterns]
}

function resolveFile(root: string, files: Set<string>, from: string, specifier: string): string | undefined {
  let target: string
  if (specifier.startsWith('.')) target = path.resolve(path.dirname(from), specifier)
  else if (specifier.startsWith('@/') || specifier.startsWith('~/')) target = path.resolve(root, 'src', specifier.slice(2))
  else if (specifier.startsWith('/src/')) target = path.resolve(root, specifier.slice(1))
  else return
  if (files.has(target)) return target
  for (const ext of extensions) {
    const candidate = target + '.' + ext
    if (files.has(candidate)) return candidate
    const index = path.join(target, 'index.' + ext)
    if (files.has(index)) return index
  }
}

function splitSource(file: string, source: string) {
  if (!file.endsWith('.vue')) return { script: source, template: '' }
  const scripts: string[] = []
  const template = source.replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi, (_, type: string, body: string) => {
      if (type.toLowerCase() === 'script') scripts.push(body)
      return ''
    })
  return { script: scripts.join('\n'), template }
}

function linkedPaths(template: string, links: Set<string>): boolean {
  let hash = false
  for (const match of template.matchAll(/<(router-link|RouterLink|a)(?=\s)[^>]*?\s(to|href)\s*=\s*(['"])(.*?)\3/g)) {
    const value = match[4]!
    const hashIndex = value.indexOf('#/')
    if (match[1] === 'a') {
      if (match[2] !== 'href' || hashIndex < 0) continue
    } else if (match[2] !== 'to') continue
    if (hashIndex > 0 && !concreteRoute(value.slice(0, hashIndex))) continue
    const route = hashIndex < 0 ? value : value.slice(hashIndex + 1)
    if (!concreteRoute(route)) continue
    links.add(route)
    if (hashIndex >= 0) hash = true
  }
  return hash
}

// These are navigation hints only. Index exact catalog literals in a routed
// view and its imported local components, never call names or translated text.
async function componentHints(
  pages: Map<string, Set<string>>,
  keys: Set<string>,
  resolve: (from: string, specifier: string) => string | undefined,
): Promise<Record<string, RouteHint[]>> {
  const index = new Map<string, { keys: Set<string>; children: Set<string> }>()
  const hints: Record<string, RouteHint[]> = Object.create(null)
  for (const [route, views] of pages) {
    const found = new Set<string>()
    const queue = new Set(views)
    for (const file of queue) {
      let entry = index.get(file)
      if (!entry) {
        const source = await readFile(file, 'utf8').catch(() => undefined)
        if (!source) continue
        const { script, template } = splitSource(file, source)
        const { literals, imports } = componentScriptInfo(file, script, keys)
        const children = new Set<string>()
        for (const match of template.matchAll(/(['"`])([^'"`\r\n]+?)\1/g)) {
          if (keys.has(match[2]!)) literals.add(match[2]!)
        }
        for (const specifier of imports) {
          const child = resolve(file, specifier)
          if (child && /\.(?:vue|tsx|jsx)$|[/\\][A-Z][\w.-]*\.[cm]?[jt]s$/.test(child)) children.add(child)
        }
        entry = { keys: literals, children }
        index.set(file, entry)
      }
      for (const key of entry.keys) found.add(key)
      for (const child of entry.children) queue.add(child)
    }
    for (const key of found) {
      const matches = (hints[key] ??= [])
      matches.push({ path: route, source: 'router_config', confidence: 0.9 })
    }
  }
  return hints
}

export async function discoverRouterInfo(
  options: DiscoverRouterOptions,
): Promise<RouterDiscoveryResult> {
  const root = path.resolve(options.projectRoot)
  const files = new Set((await fg(patternsFor(root, options.roots), {
    absolute: true, cwd: root, onlyFiles: true, followSymbolicLinks: false, ignore: ignoredDirectories,
  })).map(file => path.resolve(file)).sort())
  const resolve = (from: string, specifier: string) => resolveFile(root, files, from, specifier)
  const modules = new Map<string, string>()
  const links = new Set<string>()
  let hasHashLink = false
  for (const file of files) {
    const source = await readFile(file, 'utf8').catch(() => undefined)
    if (!source) continue
    const { script, template } = splitSource(file, source)
    if (isRouterFile(file) || /\b(?:createRouter|vue-router|createWebHashHistory|createWebHistory|routes|addRoutes?)\b|\bpath['"]?\s*:/.test(script)) {
      modules.set(file, script)
    }
    if (linkedPaths(template, links)) hasHashLink = true
  }
  const { routerMode, pages } = collectRouteRecords(modules, resolve)
  const linkedRoutes = [...links].filter(route => !pages.has(route))
  const routes = [...pages.keys(), ...linkedRoutes]
  const result: RouterDiscoveryResult = { routerMode: routerMode ?? (hasHashLink ? 'hash' : undefined), routes }
  if (linkedRoutes.length) result.linkedRoutes = linkedRoutes
  if (options.keys) result.keyRouteHints = await componentHints(pages, new Set(options.keys), resolve)
  return result
}
