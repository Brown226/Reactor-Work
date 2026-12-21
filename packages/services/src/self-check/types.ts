/**
 * 自检中心共享契约（与 docs/05-接口与数据契约.md 对齐）。
 * 该文件只含类型，不依赖 Node 模块。
 */
export type ToolStatus = "enabled" | "trial" | "planned" | "disabled";

export type RunStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "warning"
  | "failed"
  | "cancelled";

export type ApprovalStatus =
  | "not_required"
  | "pending"
  | "approved"
  | "rejected"
  | "cancelled";

export type Severity = "error" | "warning" | "info";

export type ArtifactKind =
  | "report"
  | "signed_pdf"
  | "annotated_pdf"
  | "dwg"
  | "preview"
  | "log"
  | "file"
  | (string & {});

export type Stage =
  | "reading_input"
  | "matching_files"
  | "checking"
  | "generating_outputs"
  | "writing_record"
  | "done"
  | (string & {});

export interface FormFieldOption {
  label: string;
  value: string;
}

export interface FormField {
  key: string;
  label: string;
  type: "text" | "textarea" | "select" | "file" | "directory" | "boolean" | "number";
  required?: boolean;
  default?: string | number | boolean;
  placeholder?: string;
  hint?: string;
  accept?: string[];
  optionsFrom?: "templates" | "templateSets" | "static";
  options?: FormFieldOption[];
  capability?: string;
  plannedHint?: string;
  readonly?: boolean;
  defaultFrom?: "inputStem";
}

export interface SelfCheckFormSchema {
  sections: Array<{ id: string; title: string; fields: FormField[] }>;
  advanced?: FormField[];
}

export interface SelfCheckTemplateRef {
  id: string;
  name: string;
  version: string;
  path?: string;
  description?: string;
}

export interface SelfCheckTemplateSet {
  id: string;
  name: string;
  value: string;
}

export interface SelfCheckManifest {
  schemaVersion: 1;
  id: string;
  displayName: string;
  subtitle?: string;
  category?: string;
  status: ToolStatus;
  version: string;
  startLabel?: string;
  runningTitle?: string;
  highlights?: string[];
  expectedOutputs?: string[];
  templates?: SelfCheckTemplateRef[];
  templateSets?: SelfCheckTemplateSet[];
  form: SelfCheckFormSchema;
  entry: {
    protocol: "selfcheck-v1";
    command?: string;
    script?: string;
    args?: string[];
  };
  runtime?: {
    pythonMin?: string;
    requirements?: string;
    timeoutSeconds?: number;
    os?: string[];
    requires?: string[];
  };
  capabilities: Record<string, boolean>;
  agentSkill?: string;
}

export interface CatalogTool {
  id: string;
  displayName: string;
  subtitle?: string;
  category?: string;
  status: ToolStatus;
  version: string;
  startLabel: string;
  runningTitle?: string;
  highlights: string[];
  expectedOutputs: string[];
  templates: Array<{ id: string; name: string; version: string; description?: string }>;
  templateSets?: SelfCheckTemplateSet[];
  form: SelfCheckFormSchema;
  capabilities: Record<string, boolean>;
}

export interface SelfCheckInputFile {
  path: string;
  name: string;
  size: number;
  sha256: string;
}

export interface SelfCheckInputDirectory {
  path: string;
  name: string;
  files: SelfCheckInputFile[];
}

export interface SelfCheckInput {
  schemaVersion: "selfcheck-input-v1";
  runId: string;
  toolId: string;
  toolVersion: string;
  templateId?: string;
  resolvedTemplate?: { id: string; name: string; version: string; path: string };
  params: Record<string, unknown>;
  options: Record<string, boolean | string | number>;
  inputs: Record<string, SelfCheckInputFile | SelfCheckInputDirectory>;
  outputDir?: string;
}

export interface SelfCheckEvent {
  seq: number;
  at: string;
  stage: Stage;
  level?: "info" | "warn" | "error";
  progress?: number;
  message: string;
  payload?: Record<string, unknown>;
}

export interface SelfCheckAnnotation {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string;
}

export interface SelfCheckIssue {
  id?: string;
  code: string;
  severity: Severity;
  title: string;
  detail?: string;
  fileName?: string;
  drawingNo?: string;
  page?: number;
  annotation?: SelfCheckAnnotation | null;
}

export interface SelfCheckArtifact {
  id: string;
  kind: ArtifactKind;
  label: string;
  fileName: string;
  path?: string;
  mime?: string;
  sizeBytes?: number;
  sha256?: string;
  itemCount?: number;
  primary?: boolean;
}

export type SyncedArtifact = Omit<SelfCheckArtifact, "path">;

export interface SelfCheckResult {
  schemaVersion: "selfcheck-result-v1";
  toolId: string;
  toolVersion: string;
  status: "succeeded" | "warning" | "failed";
  summary: {
    headline: string;
    issueCount: number;
    metrics?: Array<{ key: string; label: string; value: number | string; unit?: string }>;
    elapsedSeconds?: number;
    trial?: boolean;
  };
  issues: SelfCheckIssue[];
  artifacts: SelfCheckArtifact[];
  warnings?: string[];
  error?: { code: string; message: string };
}

export interface SyncInputManifest {
  files: Array<{
    field: string;
    name: string;
    size?: number;
    sha256?: string;
    kind: "file" | "directory";
    itemCount?: number;
  }>;
}

export interface SelfCheckRecord {
  schemaVersion: "selfcheck-record-v1";
  id: string;
  toolId: string;
  toolName: string;
  toolVersion: string;
  templateId?: string | null;
  templateName?: string;
  templateVersion?: string;
  taskName: string;
  projectName?: string;
  operatorName: string;
  machineId: string;
  status: RunStatus;
  approvalStatus: ApprovalStatus;
  progress: number;
  summary: SelfCheckResult["summary"];
  issues: SelfCheckIssue[];
  inputManifest: SyncInputManifest;
  params: Record<string, unknown>;
  result?: SelfCheckResult;
  outputs: SyncedArtifact[];
  resultFingerprint: string;
  errorCode?: string;
  errorMessage?: string;
  events?: SelfCheckEvent[];
  startedAt?: string;
  finishedAt?: string;
  createdAt: string;
  updatedAt: string;
  syncState?: "pending" | "synced" | "failed" | "local_only";
  inputSummary?: string;
}

export interface CreateRunRequest {
  toolId: string;
  taskName: string;
  projectName?: string;
  templateId?: string;
  params: Record<string, string | number | boolean | null>;
  options: Record<string, boolean | string | number>;
  inputs: Record<string, { path: string }>;
  outputDir?: string;
}

export interface RunListItem {
  id: string;
  toolId: string;
  toolName: string;
  taskName: string;
  inputSummary: string;
  status: RunStatus;
  approvalStatus: ApprovalStatus;
  progress: number;
  issueCount?: number;
  startedAt?: string;
  finishedAt?: string;
  createdAt: string;
}

export interface RunListFilter {
  limit?: number;
  cursor?: string;
  toolId?: string;
  status?: string;
  q?: string;
  range?: "7d" | "30d" | "all";
}

export interface RunListResult {
  items: RunListItem[];
  total: number;
  nextCursor?: string;
}

export interface RunSyncPayload {
  toolId: string;
  toolVersion: string;
  templateId?: string | null;
  templateName?: string;
  templateVersion?: string;
  taskName: string;
  projectName?: string;
  operatorName?: string;
  machineId: string;
  status: RunStatus;
  progress: number;
  summary: SelfCheckResult["summary"];
  issues: SelfCheckIssue[];
  inputManifest: SyncInputManifest;
  params: Record<string, string | number | boolean | null>;
  result?: SelfCheckResult;
  outputs: SyncedArtifact[];
  resultFingerprint: string;
  errorCode?: string;
  errorMessage?: string;
  startedAt?: string;
  finishedAt?: string;
}

export interface CatalogSnapshot {
  tools: CatalogTool[];
  manifests: Map<string, SelfCheckManifest>;
  pluginRoots: Map<string, string>;
  fetchedAt: string;
  source: "local" | "merged";
}

export class SelfCheckError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 400) {
    super(message);
    this.name = "SelfCheckError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}