import { buildLocaleCatalog, type BuildLocaleCatalogOptions } from './locale.js'
import { discoverRouterInfo } from './router.js'
import type { ProjectAnalysis } from './types.js'

export * from './locale.js'
export * from './router.js'
export * from './types.js'

/**
 * Key-centric analysis reads locale catalogs and Vue Router static route
 * metadata only. Static translation-call discovery is not a source of truth
 * for whether a Key is rendered and therefore is not part of the pipeline.
 */
export async function analyzeProject(
  options: BuildLocaleCatalogOptions,
): Promise<ProjectAnalysis> {
  const [catalog, routerInfo] = await Promise.all([
    buildLocaleCatalog(options),
    discoverRouterInfo(options),
  ])
  return {
    catalog,
    source: {
      routeHints: [],
      actionHints: [],
      diagnostics: [],
      scannedFiles: [],
      routerMode: routerInfo.routerMode,
    },
    unusedKeys: [],
    unknownKeys: [],
    routerMode: routerInfo.routerMode,
    discoveredRoutes: routerInfo.routes,
  }
}
