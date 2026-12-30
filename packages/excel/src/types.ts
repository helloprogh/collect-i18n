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
  /** Array container depths in the source, preserving numeric object keys. */
  arrayDepths?: number[];
  /** Optional narrower per-locale boundary for multi-package projects. */
  targetRoot?: string;
  screenshotPath?: string;
  /** SHA-256 captured with the evidence; verified again before embedding in the offline HTML. */
  screenshotSha256?: string;
}

export interface ExportInput extends Omit<LocaleCatalogEntry, "targetFile"> {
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

/** A catalog row that can also be re-used for import. */
export interface WorkbookExportRow extends ExportInput {
  targetFile: string;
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
  | "invalid_cell"
  | "invalid_source"
  | "snapshot_changed"
  | "message_mismatch"
  | "preview_changed"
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
  previousEnglish?: string;
}

export interface WorkbookImportReport {
  workbookPath: string;
  totalRows: number;
  translatedRows: number;
  unchangedRows: number;
  ignoredRows: number;
  alreadyCurrentRows: number;
  addedRows: number;
  updatedRows: number;
  targetFiles: string[];
  backupFiles: string[];
  previewId: string;
  changes: TranslationChange[];
  issues: ImportIssue[];
  canApply: boolean;
  applied: boolean;
  writtenFiles: string[];
}

export interface ImportCatalog {
  entries: LocaleCatalogEntry[];
  issues?: ImportIssue[];
  /** Immutable source bytes + target mappings included in the preview. */
  fingerprint?: string;
  verifySources?: () => Promise<void>;
}

export interface ImportWorkbookOptions {
  workbookPath: string;
  catalog: LocaleCatalogEntry[] | ((keys: string[]) => Promise<ImportCatalog>);
  englishRoot: string;
  apply?: boolean;
  backup?: boolean;
  backupRoot?: string;
  previewId?: string;
  keys?: string[];
  warnMissing?: boolean;
}
