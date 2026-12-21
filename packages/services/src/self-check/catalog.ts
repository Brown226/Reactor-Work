import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  type CatalogSnapshot,
  type CatalogTool,
  type SelfCheckFormSchema,
  type SelfCheckManifest,
  type SelfCheckTemplateRef,
  type ToolStatus,
} from "./types.js";

const VALID_STATUSES = new Set<ToolStatus>(["enabled", "trial", "planned", "disabled"]);

const TOOL_ORDER: Record<string, number> = {
  "drawing-review-pdf": 10,
  "drawing-gen-dwg": 20,
  "drawing-index-check": 30,
  "excel-to-word": 40,
};

export const BUILTIN_PLANNED_TOOL: CatalogTool = {
  id: "drawing-index-check",
  displayName: "图纸目录校验",
  subtitle: "核对图纸目录与图纸文件是否一致，自动检查缺图、重号与版本不一致",
  category: "建筑 · 结构",
  status: "planned",
  version: "0.0.0",
  startLabel: "即将上线",
  runningTitle: "正在检查图纸目录",
  highlights: ["核对目录清单与图纸文件", "发现缺图、重号和版本不一致", "输出校验报告"],
  expectedOutputs: ["校验报告.xlsx"],
  templates: [],
  form: { sections: [], advanced: [] },
  capabilities: {},
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeTemplates(value: unknown): SelfCheckTemplateRef[] {
  if (!Array.isArray(value)) return [];
  const out: SelfCheckTemplateRef[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const id = asString(item.id);
    const name = asString(item.name);
    if (!id || !name) continue;
    out.push({
      id,
      name,
      version: asString(item.version) || "v1",
      path: asString(item.path) || undefined,
      description: asString(item.description) || undefined,
    });
  }
  return out;
}

function normalizeForm(value: unknown): SelfCheckFormSchema | null {
  if (!isRecord(value) || !Array.isArray(value.sections)) return null;
  const sections: SelfCheckFormSchema["sections"] = [];
  for (const section of value.sections) {
    if (!isRecord(section) || !Array.isArray(section.fields)) continue;
    const fields = section.fields.filter((field): field is SelfCheckFormSchema["sections"][number]["fields"][number] =>
      isRecord(field) && asString(field.key) !== "" && asString(field.label) !== "" && asString(field.type) !== "",
    );
    sections.push({
      id: asString(section.id) || `section-${sections.length + 1}`,
      title: asString(section.title) || "基本信息",
      fields: fields.map((field) => ({
        ...(field as SelfCheckFormSchema["sections"][number]["fields"][number]),
      })),
    });
  }
  const advanced = Array.isArray(value.advanced)
    ? value.advanced.filter((field): field is SelfCheckFormSchema["advanced"] extends Array<infer T> ? T : never =>
        isRecord(field) && asString(field.key) !== "" && asString(field.label) !== "" && asString(field.type) !== "",
      )
    : undefined;
  return { sections, ...(advanced && advanced.length > 0 ? { advanced: advanced as never } : {}) };
}

/** 校验并规范化插件 selfcheck.json；不合法返回 null（调用方记录 warn 并跳过）。 */
export function validateSelfCheckManifest(raw: unknown): SelfCheckManifest | null {
  if (!isRecord(raw)) return null;
  if (raw.schemaVersion !== 1) return null;
  const id = asString(raw.id);
  const displayName = asString(raw.displayName);
  const version = asString(raw.version);
  const status = asString(raw.status) as ToolStatus;
  if (!id || !displayName || !version || !VALID_STATUSES.has(status)) return null;
  const form = normalizeForm(raw.form);
  if (!form) return null;
  if (!isRecord(raw.entry) || raw.entry.protocol !== "selfcheck-v1") return null;
  const capabilities = isRecord(raw.capabilities)
    ? Object.fromEntries(Object.entries(raw.capabilities).map(([k, v]) => [k, Boolean(v)]))
    : {};
  const runtime = isRecord(raw.runtime) ? (raw.runtime as SelfCheckManifest["runtime"]) : undefined;
  return {
    schemaVersion: 1,
    id,
    displayName,
    subtitle: asString(raw.subtitle) || undefined,
    category: asString(raw.category) || undefined,
    status,
    version,
    startLabel: asString(raw.startLabel) || undefined,
    runningTitle: asString(raw.runningTitle) || undefined,
    highlights: Array.isArray(raw.highlights)
      ? raw.highlights.map(asString).filter(Boolean)
      : [],
    expectedOutputs: Array.isArray(raw.expectedOutputs)
      ? raw.expectedOutputs.map(asString).filter(Boolean)
      : [],
    templates: normalizeTemplates(raw.templates),
    templateSets: Array.isArray(raw.templateSets)
      ? raw.templateSets
          .filter((item): item is Record<string, unknown> => isRecord(item))
          .map((item) => ({ id: asString(item.id), name: asString(item.name), value: asString(item.value) }))
          .filter((item) => item.id && item.name)
      : undefined,
    form,
    entry: {
      protocol: "selfcheck-v1",
      command: asString(raw.entry.command) || "python",
      script: asString(raw.entry.script) || "selfcheck/entry.py",
      args: Array.isArray(raw.entry.args) ? raw.entry.args.map(asString).filter(Boolean) : undefined,
    },
    runtime,
    capabilities,
    agentSkill: asString(raw.agentSkill) || undefined,
  };
}

/** 读取插件根目录下的 selfcheck.json；不存在或非法返回 null。 */
export async function readSelfCheckManifest(pluginRoot: string): Promise<SelfCheckManifest | null> {
  try {
    const raw = await readFile(join(pluginRoot, "selfcheck.json"), "utf-8");
    return validateSelfCheckManifest(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

export function toCatalogTool(manifest: SelfCheckManifest): CatalogTool {
  return {
    id: manifest.id,
    displayName: manifest.displayName,
    subtitle: manifest.subtitle,
    category: manifest.category,
    status: manifest.status,
    version: manifest.version,
    startLabel: manifest.startLabel || "开始自检",
    runningTitle: manifest.runningTitle,
    highlights: manifest.highlights ?? [],
    expectedOutputs: manifest.expectedOutputs ?? [],
    templates: (manifest.templates ?? []).map((tpl) => ({
      id: tpl.id,
      name: tpl.name,
      version: tpl.version,
      description: tpl.description,
    })),
    templateSets: manifest.templateSets,
    form: manifest.form,
    capabilities: manifest.capabilities ?? {},
  };
}

interface TemplatesCacheFile {
  fetchedAt?: string;
  tools?: Array<{
    id: string;
    status?: ToolStatus;
    displayName?: string;
    templates?: Array<{ id: string; name: string; version: string; description?: string }>;
  }>;
}

/** 合并服务端模板/状态缓存（阶段 B 接通后使用；文件不存在时静默跳过）。 */
export async function mergeTemplatesCache(
  snapshot: CatalogSnapshot,
  templatesCacheFile: string,
): Promise<CatalogSnapshot> {
  let cache: TemplatesCacheFile | null = null;
  try {
    cache = JSON.parse(await readFile(templatesCacheFile, "utf-8")) as TemplatesCacheFile;
  } catch {
    return snapshot;
  }
  if (!cache || !Array.isArray(cache.tools) || cache.tools.length === 0) return snapshot;
  let merged = false;
  const tools = snapshot.tools.map((tool) => {
    const override = cache!.tools!.find((item) => item.id === tool.id);
    if (!override) return tool;
    merged = true;
    return {
      ...tool,
      ...(override.displayName ? { displayName: override.displayName } : {}),
      ...(override.status && VALID_STATUSES.has(override.status) ? { status: override.status } : {}),
      ...(Array.isArray(override.templates) ? { templates: override.templates } : {}),
    };
  });
  return {
    ...snapshot,
    tools,
    fetchedAt: cache.fetchedAt || snapshot.fetchedAt,
    source: merged ? "merged" : snapshot.source,
  };
}

export interface ScanCatalogOptions {
  pluginRoots: string[];
  templatesCacheFile?: string;
  includeBuiltinPlanned?: boolean;
  warn?: (message: string, error?: unknown) => void;
}

export async function scanSelfCheckCatalog(options: ScanCatalogOptions): Promise<CatalogSnapshot> {
  const manifests = new Map<string, SelfCheckManifest>();
  const pluginRoots = new Map<string, string>();
  const tools: CatalogTool[] = [];

  for (const rawRoot of options.pluginRoots) {
    const root = rawRoot.trim();
    if (!root) continue;
    const manifest = await readSelfCheckManifest(root);
    if (!manifest) {
      options.warn?.(`[self-check] 跳过无效或非自检插件：${root}`);
      continue;
    }
    if (manifests.has(manifest.id)) {
      options.warn?.(`[self-check] 重复工具 id ${manifest.id}，忽略 ${root}`);
      continue;
    }
    manifests.set(manifest.id, manifest);
    pluginRoots.set(manifest.id, root);
    tools.push(toCatalogTool(manifest));
  }

  if (options.includeBuiltinPlanned !== false && !manifests.has(BUILTIN_PLANNED_TOOL.id)) {
    tools.push({ ...BUILTIN_PLANNED_TOOL });
  }

  tools.sort((a, b) => {
    const oa = TOOL_ORDER[a.id] ?? 100;
    const ob = TOOL_ORDER[b.id] ?? 100;
    if (oa !== ob) return oa - ob;
    return a.displayName.localeCompare(b.displayName, "zh-CN");
  });

  let snapshot: CatalogSnapshot = {
    tools,
    manifests,
    pluginRoots,
    fetchedAt: new Date().toISOString(),
    source: "local",
  };
  if (options.templatesCacheFile) {
    snapshot = await mergeTemplatesCache(snapshot, options.templatesCacheFile);
  }
  return snapshot;
}