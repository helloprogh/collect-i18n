import { buildLocaleCatalog, type BuildLocaleCatalogOptions } from './locale.js';
import type { AnalysisDiagnostic, ProjectAnalysis } from './types.js';

export * from './locale.js';
export * from './types.js';

/** Build the authoritative Key catalog without scanning business source calls. */
export async function analyzeProject(options: BuildLocaleCatalogOptions): Promise<ProjectAnalysis> {
  const catalog = await buildLocaleCatalog(options);
  return { catalog, diagnostics: catalog.diagnostics };
}
