import { readFile } from 'node:fs/promises'
import path from 'node:path'

import fg from 'fast-glob'

const ignoredDirectories = [
  '**/node_modules/**',
  '**/dist/**',
  '**/coverage/**',
  '**/.git/**',
  '**/.collect-i18n/**',
]

export interface RouterDiscoveryResult {
  routerMode?: 'hash' | 'history'
  routes: string[]
}

export interface DiscoverRouterOptions {
  projectRoot: string
  roots?: string[]
}

function portable(relativePath: string): string {
  return relativePath.split(path.sep).join('/')
}

function stripComments(source: string): string {
  // Remove block and line comments without disturbing URLs inside quoted strings.
  return source.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,
    (match, quoted: string | undefined) => (quoted ? match : ''),
  )
}

function isStaticRoutePath(routePath: string): boolean {
  if (!routePath.startsWith('/')) return false
  if (routePath.includes(':') || routePath.includes('*')) return false
  return true
}

export function extractRouterInfoFromSource(source: string): RouterDiscoveryResult {
  const clean = stripComments(source)
  let routerMode: 'hash' | 'history' | undefined
  if (/\bcreateWebHashHistory\b/.test(clean)) {
    routerMode = 'hash'
  } else if (/\bcreateWebHistory\b|\bcreateMemoryHistory\b/.test(clean)) {
    routerMode = 'history'
  }

  const routes: string[] = []
  const seen = new Set<string>()
  const looksLikeRouter =
    /\bcreateRouter\b|\bvue-router\b|\bcreateWebHashHistory\b|\bcreateWebHistory\b|\broutes\s*:/.test(clean)
  if (!looksLikeRouter) {
    return { routerMode, routes }
  }

  for (const match of clean.matchAll(/\bpath\s*:\s*(['"])([^'"\r\n]+)\1/g)) {
    const candidate = match[2]!.trim()
    if (!isStaticRoutePath(candidate) || seen.has(candidate)) continue
    seen.add(candidate)
    routes.push(candidate)
  }

  return { routerMode, routes }
}

/**
 * Discover Vue Router history mode and static concrete route paths without
 * scanning translation call expressions or tracking source occurrences.
 */
export async function discoverRouterInfo(
  options: DiscoverRouterOptions,
): Promise<RouterDiscoveryResult> {
  const projectRoot = path.resolve(options.projectRoot)
  const patterns = options.roots?.length
    ? options.roots.map(
        (root) => `${portable(root).replace(/\/$/, '')}/**/*.{ts,mts,js,mjs}`,
      )
    : ['**/*.{ts,mts,js,mjs}']

  let files: string[] = []
  try {
    files = await fg(patterns, {
      absolute: true,
      cwd: projectRoot,
      onlyFiles: true,
      unique: true,
      ignore: ignoredDirectories,
    })
  } catch {
    return { routes: [] }
  }

  let routerMode: 'hash' | 'history' | undefined
  const routes: string[] = []
  const seen = new Set<string>()

  const orderedFiles = files.sort((left, right) => {
    const leftScore = /router/i.test(left) ? 0 : 1
    const rightScore = /router/i.test(right) ? 0 : 1
    return leftScore - rightScore || left.localeCompare(right)
  })

  for (const file of orderedFiles) {
    let source: string
    try {
      source = await readFile(file, 'utf8')
    } catch {
      continue
    }
    const info = extractRouterInfoFromSource(source)
    if (!routerMode && info.routerMode) {
      routerMode = info.routerMode
    }
    for (const route of info.routes) {
      if (seen.has(route)) continue
      seen.add(route)
      routes.push(route)
    }
  }

  return { routerMode, routes }
}
