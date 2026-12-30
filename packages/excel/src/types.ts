export const WORKSHEET_NAME = "Translations";
export const WORKBOOK_HEADERS = ["中文", "英文", "Key Path"] as const;
export const LEGACY_WORKBOOK_HEADERS = ["中文", "英文", "截图", "Key Path"] as const;

export interface LocaleCatalogEntry {
  keyPath: string;
  chinese: string;
  /** Absolute path to the corresponding file below the en-us locale root. */
  targetFile: string;
  /** Nested JSON property path inside targetFile. */
  jsonPath: string[];
  screenshotPath?: string;
  /** SHA-256 captured with the evidence; verified again before embedding in the offline HTML. */
  screenshotSha256?: string;
}

export interface WorkbookExportRow extends Omit<LocaleCatalogEntry, "targetFile"> {
  targetFile?: string;
  english?: string;
  /** Deprecated rows follow dead keys at the end of both exports. */
  deprecated?: boolean;
  /** A non-visual classification is shown only in the HTML screenshot column. */
  nonVisual?: boolean;
  /** Dead keys follow normal rows and precede deprecated rows. */
  deadKey?: boolean;
  /** Manual review reason displayed in HTML, never in the translation cells. */
  manualReason?: string;
}

export type ImportIssueCode =
  | "invalid_workbook"
  | "invalid_headers"
  | "duplicate_key"
  | "unknown_key"
  | "missing_key"
  | "chinese_changed"
  | "invalid_key"
  | "invalid_target"
  | "write_failed";

export interface ImportIssue {
  code: ImportIssueCode;
  keyPath?: string;
  row?: number;
  message: string;
  fatal: boolean;
}

export interface TranslationChange {
  keyPath: string;
  chinese: string;
  english: string;
  targetFile: string;
  jsonPath: string[];
  row: number;
}

export interface WorkbookImportReport {
  workbookPath: string;
  totalRows: number;
  translatedRows: number;
  unchangedRows: number;
  changes: TranslationChange[];
  issues: ImportIssue[];
  canApply: boolean;
  applied: boolean;
  writtenFiles: string[];
}

export interface ImportWorkbookOptions {
  workbookPath: string;
  catalog: LocaleCatalogEntry[];
  englishRoot: string;
  apply?: boolean;
  backup?: boolean;
}
