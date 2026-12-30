import { buildLocaleCatalog, type BuildLocaleCatalogOptions } from './locale.js'
import { discoverRouterInfo } from './router.js'
import type { ProjectAnalysis } from './types.js'

export * from './locale.js'
export * from './locale-json.js'
export * from './locale-settings.js'
export * from './router.js'
export * from './scenario-sources.js'
export * from './types.js'

/**
 * Static routes and exact catalog literals give the runner navigation hints.
 * Only the runtime marker can establish whether a key is rendered.
 */
export async function analyzeProject(
  options: BuildLocaleCatalogOptions,
): Promise<ProjectAnalysis> {
  const catalog = await buildLocaleCatalog(options)
  const routerInfo = await discoverRouterInfo({
    ...options,
    keys: catalog.keys.map(key => key.keyPath),
  })
  const linked = new Set(routerInfo.linkedRoutes)
  return {
    catalog,
    source: {
      routeHints: routerInfo.routes.map(path => linked.has(path)
        ? { path, source: 'navigation_call', confidence: 0.7 }
        : { path, source: 'router_config', confidence: 0.9 }),
      actionHints: [],
      diagnostics: [],
      scannedFiles: [],
      routerMode: routerInfo.routerMode,
    },
    unusedKeys: [],
    unknownKeys: [],
    routerMode: routerInfo.routerMode,
    discoveredRoutes: routerInfo.routes,
    keyRouteHints: routerInfo.keyRouteHints,
  }
}
