import { buildLocaleCatalog, type BuildLocaleCatalogOptions } from './locale.js'
import type { ProjectAnalysis } from './types.js'

export * from './locale.js'
export * from './types.js'

/**
 * Key-centric analysis intentionally reads locale catalogs only. Static
 * translation-call discovery is not a source of truth for whether a Key is
 * rendered and therefore is not part of the collection pipeline.
 */
export async function analyzeProject(
  options: BuildLocaleCatalogOptions,
): Promise<ProjectAnalysis> {
  const catalog = await buildLocaleCatalog(options)
  return {
    catalog,
    source: {
      routeHints: [],
      actionHints: [],
      diagnostics: [],
      scannedFiles: [],
    },
    unusedKeys: [],
    unknownKeys: [],
  }
}
