import type { LocaleKey, RouteHint } from '@collect-i18n/core'

export interface LocaleFile {
  locale: 'zh-cn' | 'en-us'
  absolutePath: string
  localeDirectory: string
  relativeFile: string
  namespace: string
}

export interface AnalysisDiagnostic {
  code: 'invalid_json' | 'invalid_locale_value' | 'duplicate_key' | 'missing_target_file'
  severity: 'info' | 'warning' | 'error'
  message: string
  details?: Record<string, unknown>
}

export interface LocaleCatalog {
  keys: LocaleKey[]
  files: LocaleFile[]
  diagnostics: AnalysisDiagnostic[]
}

export interface SourceScanResult {
  routeHints: RouteHint[]
  actionHints: []
  diagnostics: AnalysisDiagnostic[]
  scannedFiles: []
  routerMode?: 'hash' | 'history'
}

export interface ProjectAnalysis {
  catalog: LocaleCatalog
  source: SourceScanResult
  unusedKeys: []
  unknownKeys: []
  routerMode?: 'hash' | 'history'
  discoveredRoutes?: string[]
  keyRouteHints?: Record<string, RouteHint[]>
}
