import { buildLocaleCatalog, type BuildLocaleCatalogOptions } from './locale.js'
import { scanProjectSources, type ScanProjectSourcesOptions } from './source.js'
import type { ProjectAnalysis } from './types.js'

export * from './aliases.js'
export * from './locale.js'
export * from './source.js'
export * from './types.js'

export async function analyzeProject(
  options: BuildLocaleCatalogOptions & ScanProjectSourcesOptions,
): Promise<ProjectAnalysis> {
  const catalog = await buildLocaleCatalog(options)
  const source = await scanProjectSources({
    ...options,
    catalogKeys: catalog.keys.map((key) => key.keyPath),
  })
  // Static source references are navigation hints only. A missing source
  // occurrence cannot prove that a locale Key is dead: keys may be rendered
  // through dynamic routes, server data, lazy components or runtime state.
  return {
    catalog,
    source,
    unusedKeys: [],
    unknownKeys: [],
    routerMode: source.routerMode,
  }
}
