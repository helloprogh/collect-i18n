export interface LocaleFile {
  locale: 'zh-cn' | 'en-us';
  absolutePath: string;
  localeDirectory: string;
  relativeFile: string;
  namespace: string;
}

export interface AnalysisDiagnostic {
  code: 'invalid_json' | 'invalid_locale_value' | 'duplicate_key' | 'missing_target_file';
  severity: 'info' | 'warning' | 'error';
  message: string;
  details?: Record<string, unknown>;
}

export interface LocaleCatalog {
  keys: import('@collect-i18n/core').LocaleKey[];
  files: LocaleFile[];
  diagnostics: AnalysisDiagnostic[];
}

export interface ProjectAnalysis {
  catalog: LocaleCatalog;
  diagnostics: AnalysisDiagnostic[];
  routerMode?: 'hash' | 'history';
}
