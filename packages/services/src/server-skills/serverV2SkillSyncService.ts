import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import {
  isServerSkillNameFileSafe,
  type ServerSkillCatalogItem,
  type ServerSkillDetail,
} from "@zcode/shared";
import { parse as parseYaml } from "yaml";
import * as yauzl from "yauzl";
import { createServiceLogger } from "../logger/serviceLogger.js";
import type {
  IServerV2ReactorServerService,
  ServerV2ResourceSession,
} from "../reactor-server/serverV2Contract.js";
import { ServerV2ReauthenticationRequiredError } from "../reactor-server/serverV2Contract.js";
import { ServerV2ApiError } from "../reactor-server/serverV2Client.js";
import {
  IServerSkillSyncService,
  type ServerSkillCatalogSyncResult,
  type ServerSkillSyncResult,
} from "./serverSkillSync.js";
import { resolveServerSkillRoot } from "./serverSkillsRoot.js";

/**
 * Server-V2 技能同步适配器（尚未接入 node.ts）。
 *
 * V2 只提供目录（`/api/v1/skills/installed`、`/catalog`、`/featured`）和 ZIP 包
 * （`/api/v1/skills/{uuid}/package`）。落盘仍是本服务唯一写 `server-skills/<name>/`；
 * ZIP 在内存中按白名单路径解包，绝不把压缩包内路径直接交给文件系统。
 *
 * V2 没有 hot/uses/hasUpdate/disableModelInvocation 等旧市场字段：映射时只填显式的
 * 0/false/"" 缺省，不伪造服务端数据。`curation.autoInstall` 在同步前幂等安装；
 * 用户显式卸载后服务端置 `state.dismissed`，后续同步不会装回。
 */

const logger = createServiceLogger("serverV2SkillSync");

const CATALOG_PAGE_SIZE = 100;
const CATALOG_MAX_PAGES = 100;
const MAX_COMPRESSED_PACKAGE_BYTES = 32 * 1024 * 1024;
const PACKAGE_LIMITS = {
  maxFiles: 200,
  maxAttachmentBytes: 512 * 1024,
  maxSkillMdBytes: 2 * 1024 * 1024,
  maxTotalBytes: 8 * 1024 * 1024,
  maxPathChars: 240,
} as const;

type StableNumericIds = { get(uuid: string): number; keyOf(id: number): string | undefined };

/** UUID → 旧 UI 数字 id：同一进程内同 UUID 恒定，FNV 冲突时线性探测。 */
export function createStableNumericIds(): StableNumericIds {
  const byUuid = new Map<string, number>();
  const byId = new Map<number, string>();

  function hashUuid(uuid: string): number {
    let hash = 0x811c9dc5;
    for (const byte of Buffer.from(uuid, "utf8")) {
      hash ^= byte;
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0) & 0x7fffffff || 1;
  }

  return {
    get(uuid) {
      const existing = byUuid.get(uuid);
      if (existing !== undefined) return existing;
      let candidate = hashUuid(uuid);
      while (byId.has(candidate) && byId.get(candidate) !== uuid) {
        candidate = candidate >= 0x7fffffff ? 1 : candidate + 1;
      }
      byUuid.set(uuid, candidate);
      byId.set(candidate, uuid);
      return candidate;
    },
    keyOf(id) {
      return byId.get(id);
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asTrimmedString(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

function asCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNotLoggedInError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("尚未登录企业服务端");
}

function isAuthError(error: unknown): boolean {
  return (
    error instanceof ServerV2ReauthenticationRequiredError ||
    (error instanceof ServerV2ApiError && (error.status === 401 || error.status === 403))
  );
}

function skippedResult(): ServerSkillSyncResult {
  return {
    changed: [],
    removed: [],
    names: [],
    disabledNames: [],
    errors: [],
    offline: false,
    authExpired: false,
    skippedNotLoggedIn: true,
  };
}

function failedResult(error: unknown, context: string): ServerSkillSyncResult {
  const unauthorized = isAuthError(error);
  return {
    changed: [],
    removed: [],
    names: [],
    disabledNames: [],
    errors: [`${context}: ${errorMessage(error)}`],
    offline: !unauthorized,
    authExpired: unauthorized,
    skippedNotLoggedIn: false,
  };
}

function catalogResult(
  catalog: readonly ServerSkillCatalogItem[],
  featured: readonly ServerSkillCatalogItem[],
  overrides: Partial<Omit<ServerSkillCatalogSyncResult, "catalog" | "featured">> = {},
): ServerSkillCatalogSyncResult {
  return {
    catalog,
    featured,
    errors: [],
    offline: false,
    authExpired: false,
    skippedNotLoggedIn: false,
    ...overrides,
  };
}

/** V2 `SkillItem` → 旧市场目录条目；非法 id/name 返回 null。 */
export function mapServerV2SkillItem(
  raw: unknown,
  ids: StableNumericIds,
): ServerSkillCatalogItem | null {
  const item = asRecord(raw);
  if (!item) return null;
  const uuid = asTrimmedString(item.id);
  const name = asTrimmedString(item.name);
  if (!uuid || !name || !isServerSkillNameFileSafe(name)) return null;
  const state = asRecord(item.state) ?? {};
  const curation = asRecord(item.curation) ?? {};
  const enabled = item.enabled !== false && state.enabled !== false;
  // hasUpdate：安装时刻（state.installedAt）早于服务端技能内容更新时刻（contentUpdatedAt）。
  // 未安装/任一时间缺失都视为无更新，不拿别的口径冒充。
  const installedAtRaw = asTrimmedString(state.installedAt);
  const contentUpdatedAtRaw = asTrimmedString(item.contentUpdatedAt);
  const installedAtMs = installedAtRaw === null ? Number.NaN : Date.parse(installedAtRaw);
  const contentUpdatedAtMs =
    contentUpdatedAtRaw === null ? Number.NaN : Date.parse(contentUpdatedAtRaw);
  const hasUpdate =
    state.installed === true &&
    Number.isFinite(installedAtMs) &&
    Number.isFinite(contentUpdatedAtMs) &&
    contentUpdatedAtMs > installedAtMs;
  return {
    id: ids.get(uuid),
    name,
    title: asTrimmedString(item.title) ?? name,
    description: asTrimmedString(item.description),
    icon: asTrimmedString(curation.icon),
    category: asTrimmedString(curation.category),
    tags: Array.isArray(item.tags)
      ? item.tags.filter((entry): entry is string => typeof entry === "string")
      : [],
    author: asTrimmedString(curation.author),
    version: asTrimmedString(curation.version) ?? "",
    featured: curation.featured === true,
    hot: asCount(item.hot),
    uses: asCount(item.uses),
    autoInstall: curation.autoInstall === true,
    disableModelInvocation: false,
    updatedAt: asTrimmedString(curation.updatedAt),
    installed: state.installed === true,
    favorited: state.favorited === true,
    enabled,
    installEnabled: enabled,
    hasUpdate,
  };
}

type RawZipEntry = { readonly path: string; readonly bytes: Buffer; readonly executable: boolean };

interface SkillPackageContents {
  readonly content: string;
  readonly attachments: readonly {
    readonly path: string;
    readonly bytes: Buffer;
    readonly executable: boolean;
  }[];
}

function readStreamLimited(stream: Readable, limit: number): Promise<Buffer> {
  return new Promise((resolveBuffer, rejectBuffer) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      stream.destroy();
      rejectBuffer(error);
    };
    stream.on("data", (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        fail(new Error(`ZIP 单文件超过 ${limit} 字节`));
        return;
      }
      chunks.push(chunk);
    });
    stream.on("end", () => {
      if (settled) return;
      settled = true;
      resolveBuffer(Buffer.concat(chunks));
    });
    stream.on("error", fail);
  });
}

function readZipEntries(buffer: Buffer): Promise<RawZipEntry[]> {
  return new Promise((resolveEntries, rejectEntries) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zipFile) => {
      if (error || !zipFile) {
        rejectEntries(error ?? new Error("无效 ZIP"));
        return;
      }
      const entries: RawZipEntry[] = [];
      let totalBytes = 0;
      let seenEntries = 0;
      let settled = false;
      const fail = (failure: Error) => {
        if (settled) return;
        settled = true;
        zipFile.close();
        rejectEntries(failure);
      };
      zipFile.on("error", fail);
      zipFile.on("end", () => {
        if (settled) return;
        settled = true;
        resolveEntries(entries);
      });
      zipFile.on("entry", (entry: yauzl.Entry) => {
        if (settled) return;
        seenEntries += 1;
        if (seenEntries > PACKAGE_LIMITS.maxFiles) {
          fail(new Error(`技能包条目数超过 ${PACKAGE_LIMITS.maxFiles}`));
          return;
        }
        if (entry.fileName.endsWith("/")) {
          zipFile.readEntry();
          return;
        }
        if ((entry.generalPurposeBitFlag & 0x1) !== 0) {
          fail(new Error("技能包包含加密条目"));
          return;
        }
        const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
        if (mode === 0xa000) {
          fail(new Error(`技能包包含符号链接: ${entry.fileName}`));
          return;
        }
        if (entry.uncompressedSize > PACKAGE_LIMITS.maxSkillMdBytes) {
          fail(new Error(`ZIP 单文件超过 ${PACKAGE_LIMITS.maxSkillMdBytes} 字节`));
          return;
        }
        zipFile.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) {
            fail(streamError ?? new Error("读取 ZIP 条目失败"));
            return;
          }
          void readStreamLimited(stream, PACKAGE_LIMITS.maxSkillMdBytes).then((bytes) => {
            if (settled) return;
            totalBytes += bytes.length;
            if (totalBytes > PACKAGE_LIMITS.maxTotalBytes) {
              fail(new Error(`技能包解压总量超过 ${PACKAGE_LIMITS.maxTotalBytes} 字节`));
              return;
            }
            entries.push({
              path: entry.fileName,
              bytes,
              executable: (mode & 0o111) !== 0,
            });
            zipFile.readEntry();
          }, fail);
        });
      });
      zipFile.readEntry();
    });
  });
}

function normalizeArchivePath(raw: string): string | null {
  if (!raw || raw.length > PACKAGE_LIMITS.maxPathChars || raw.includes("\\")) return null;
  if (raw.startsWith("/") || /^[a-zA-Z]:/.test(raw)) return null;
  for (const character of raw) {
    if ((character.codePointAt(0) ?? 0) <= 0x1f) return null;
  }
  const segments = raw.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  return segments.join("/");
}

function decodeUtf8(bytes: Buffer, label: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/u, "");
  } catch {
    throw new Error(`${label} 不是合法 UTF-8`);
  }
}

/** 解包并校验：单根目录、无 zip-slip、文件数/大小/总量上限、根 SKILL.md 必须 UTF-8。 */
export async function parseSkillPackageZip(buffer: Buffer): Promise<SkillPackageContents> {
  const packages = await parseSkillPackageZipMulti(buffer);
  if (packages.length !== 1) {
    throw new Error(`技能包含 ${packages.length} 个子技能，单技能接口只接受 1 个`);
  }
  return packages[0]!.contents;
}

/**
 * Reactor：解包「打包技能」——一个 ZIP 内含多个子技能目录（每个子目录一个 SKILL.md）。
 * 返回按目录名排序的子技能列表；CLI 技能扫描只认根目录与一层子目录的 SKILL.md，
 * 因此调用方必须把这些子技能**平铺**到本地技能根目录（不能嵌套保留目录层级）。
 *
 * 单技能包（根 SKILL.md）同样适用：返回长度 1 的列表，name 取 SKILL.md 元信息。
 */
export async function parseSkillPackageZipMulti(
  buffer: Buffer,
): Promise<readonly { name: string; contents: SkillPackageContents }[]> {
  if (buffer.length > MAX_COMPRESSED_PACKAGE_BYTES) {
    throw new Error(`技能包超过 ${MAX_COMPRESSED_PACKAGE_BYTES} 字节`);
  }
  const entries = await readZipEntries(buffer);
  const paths = new Map<string, RawZipEntry>();
  for (const entry of entries) {
    const normalized = normalizeArchivePath(entry.path);
    if (!normalized) throw new Error(`技能包路径非法: ${JSON.stringify(entry.path)}`);
    if (paths.has(normalized)) throw new Error(`技能包路径重复: ${normalized}`);
    paths.set(normalized, entry);
  }
  const skillMds = [...paths.keys()]
    .filter((path) => path === "SKILL.md" || path.endsWith("/SKILL.md"))
    .sort((left, right) => left.length - right.length || left.localeCompare(right));
  if (skillMds.length === 0) throw new Error("技能包缺少 SKILL.md");

  const collect = (root: string): SkillPackageContents => {
    const manifestEntry = paths.get(`${root}SKILL.md`);
    if (!manifestEntry) throw new Error(`技能包缺少 SKILL.md: ${root || "根目录"}`);
    const manifestBytes = manifestEntry.bytes;
    if (manifestBytes.length > PACKAGE_LIMITS.maxSkillMdBytes) {
      throw new Error("SKILL.md 超过大小上限");
    }
    const content = decodeUtf8(manifestBytes, "SKILL.md");
    const attachments: { path: string; bytes: Buffer; executable: boolean }[] = [];
    for (const [path, entry] of paths) {
      if (!path.startsWith(root)) throw new Error(`技能包包含根目录外文件: ${path}`);
      const relative = path.slice(root.length);
      if (relative !== "SKILL.md" && entry.bytes.length > PACKAGE_LIMITS.maxAttachmentBytes) {
        throw new Error(`附件超过大小上限: ${relative}`);
      }
      if (relative === "SKILL.md") continue;
      attachments.push({ path: relative, bytes: entry.bytes, executable: entry.executable });
    }
    return { content, attachments };
  };

  // 根 SKILL.md 存在 → 单技能包（保持旧行为）。
  if (paths.has("SKILL.md")) {
    const contents = collect("");
    const name = readSkillNameFromContent(contents.content);
    if (!name) throw new Error("SKILL.md 缺少合法的 name 元信息");
    return [{ name, contents }];
  }

  // 否则按「顶层目录」分组，每个目录一个子技能。
  const result: { name: string; contents: SkillPackageContents }[] = [];
  for (const manifestPath of skillMds) {
    const segments = manifestPath.split("/");
    if (segments.length !== 2) {
      throw new Error(`打包技能的子技能目录层级过深: ${manifestPath}`);
    }
    const dir = segments[0]!;
    if (!isServerSkillNameFileSafe(dir)) {
      throw new Error(`子技能目录名不是安全目录名: ${dir}`);
    }
    const contents = collect(`${dir}/`);
    const declared = readSkillNameFromContent(contents.content);
    if (declared && declared !== dir) {
      throw new Error(`子技能 ${dir} 的元信息 name（${declared}）必须与目录名一致`);
    }
    result.push({ name: dir, contents });
  }
  return result.sort((left, right) => left.name.localeCompare(right.name));
}

/** 从 SKILL.md 的 YAML frontmatter 里读 name；解析失败返回 null（由调用方决定是否致命）。 */
function readSkillNameFromContent(content: string): string | null {
  const normalized = content.replace(/^\uFEFF/u, "").replace(/\r\n/gu, "\n");
  if (!normalized.startsWith("---\n")) return null;
  const end = normalized.indexOf("\n---\n", 4);
  if (end < 0) return null;
  try {
    const frontmatter = parseYaml(normalized.slice(4, end)) as unknown;
    const record = asRecord(frontmatter);
    const raw = record?.["name"];
    return typeof raw === "string" && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function sha256hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function safeTargetPath(root: string, relativePath: string): string {
  const target = resolve(root, ...relativePath.split("/"));
  const fromRoot = relative(resolve(root), target);
  const outside = fromRoot === "" || fromRoot === ".." || fromRoot.startsWith(`..${sep}`);
  if (outside || isAbsolute(fromRoot)) throw new Error(`技能包路径越界: ${relativePath}`);
  return target;
}

async function removeFilesNotInManifest(
  skillDir: string,
  manifestPaths: ReadonlySet<string>,
): Promise<void> {
  const walk = async (relativeDir: string): Promise<number> => {
    const absoluteDir = relativeDir === "" ? skillDir : join(skillDir, relativeDir);
    const entries = await readdir(absoluteDir, { withFileTypes: true }).catch(() => null);
    if (!entries) return 0;
    for (const entry of entries) {
      const relativePath = relativeDir === "" ? entry.name : `${relativeDir}/${entry.name}`;
      if (entry.isDirectory()) {
        await walk(relativePath);
        continue;
      }
      if (relativePath === "SKILL.md") continue;
      if (!manifestPaths.has(relativePath)) {
        await rm(join(absoluteDir, entry.name), { recursive: true, force: true });
      }
    }
    if (relativeDir !== "" && entries.length === 0) {
      await rm(absoluteDir, { recursive: true, force: true }).catch(() => {});
    }
    return entries.length;
  };
  await walk("");
}

async function writeSkillPackage(name: string, contents: SkillPackageContents): Promise<boolean> {
  const skillDir = join(resolveServerSkillRoot(), name);
  const skillMdPath = join(skillDir, "SKILL.md");
  let wrote = false;
  const existing = await readFile(skillMdPath, "utf-8").catch(() => null);
  if (existing !== contents.content) {
    await mkdir(skillDir, { recursive: true });
    await writeFile(skillMdPath, contents.content, "utf-8");
    wrote = true;
  }
  const manifestPaths = new Set<string>();
  for (const attachment of contents.attachments) {
    manifestPaths.add(attachment.path);
    const target = safeTargetPath(skillDir, attachment.path);
    const local = await readFile(target).catch(() => null);
    if (local && local.equals(attachment.bytes)) continue;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, attachment.bytes);
    if (attachment.executable) await chmod(target, 0o755).catch(() => {});
    wrote = true;
  }
  await removeFilesNotInManifest(skillDir, manifestPaths);
  return wrote;
}

async function removeObsoleteSkills(keepNames: ReadonlySet<string>): Promise<string[]> {
  const root = resolveServerSkillRoot();
  const entries = await readdir(root, { withFileTypes: true }).catch(() => null);
  if (!entries) return [];
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !isServerSkillNameFileSafe(entry.name)) continue;
    if (keepNames.has(entry.name)) continue;
    await rm(join(root, entry.name), { recursive: true, force: true });
    removed.push(entry.name);
  }
  return removed.sort((left, right) => left.localeCompare(right));
}

function parseAllowedTools(content: string): string[] {
  const normalized = content.replace(/^\uFEFF/u, "").replace(/\r\n/gu, "\n");
  if (!normalized.startsWith("---\n")) return [];
  const end = normalized.indexOf("\n---\n", 4);
  if (end < 0) return [];
  try {
    const frontmatter = parseYaml(normalized.slice(4, end)) as unknown;
    const record = asRecord(frontmatter);
    const raw = record?.["allowed-tools"] ?? record?.allowedTools;
    if (Array.isArray(raw))
      return raw.filter((entry): entry is string => typeof entry === "string");
    if (typeof raw === "string") return raw.split(/[\s,]+/u).filter((entry) => entry.length > 0);
  } catch {
    return [];
  }
  return [];
}

async function downloadPackage(
  session: ServerV2ResourceSession,
  uuid: string,
): Promise<SkillPackageContents> {
  const packages = await downloadPackageMulti(session, uuid);
  if (packages.length !== 1) {
    throw new Error(`技能包含 ${packages.length} 个子技能，当前调用只接受 1 个`);
  }
  return packages[0]!.contents;
}

/** Reactor：下载并解析「打包技能」——返回多个子技能（平铺落盘由调用方负责）。 */
async function downloadPackageMulti(
  session: ServerV2ResourceSession,
  uuid: string,
): Promise<readonly { name: string; contents: SkillPackageContents }[]> {
  const response = await session.client.skillPackage(session.accessToken, uuid);
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_COMPRESSED_PACKAGE_BYTES) {
    throw new Error(`技能包超过 ${MAX_COMPRESSED_PACKAGE_BYTES} 字节`);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("技能包响应为空");
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    total += chunk.value.byteLength;
    if (total > MAX_COMPRESSED_PACKAGE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`技能包超过 ${MAX_COMPRESSED_PACKAGE_BYTES} 字节`);
    }
    chunks.push(Buffer.from(chunk.value));
  }
  return parseSkillPackageZipMulti(Buffer.concat(chunks));
}

function mapCatalogItems(
  rawItems: readonly unknown[],
  ids: StableNumericIds,
  uuidByName: Map<string, string>,
  seen: Set<string>,
): ServerSkillCatalogItem[] {
  const result: ServerSkillCatalogItem[] = [];
  for (const raw of rawItems) {
    const item = mapServerV2SkillItem(raw, ids);
    const uuid = asTrimmedString(asRecord(raw)?.id);
    if (uuid && item) uuidByName.set(item.name, uuid);
    if (!item || seen.has(item.name)) continue;
    seen.add(item.name);
    result.push(item);
  }
  return result;
}

export function createServerV2SkillSyncService(options: {
  reactorServer: Pick<IServerV2ReactorServerService, "withSession">;
}): IServerSkillSyncService {
  const { reactorServer } = options;
  const ids = createStableNumericIds();
  const uuidByName = new Map<string, string>();
  let queue: Promise<unknown> = Promise.resolve();
  let lastCatalog: readonly ServerSkillCatalogItem[] = [];
  let lastFeatured: readonly ServerSkillCatalogItem[] = [];

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  }

  async function loadRawCatalog(
    session: ServerV2ResourceSession,
  ): Promise<readonly Record<string, unknown>[]> {
    const result: Record<string, unknown>[] = [];
    let rawSeen = 0;
    for (let page = 1; page <= CATALOG_MAX_PAGES; page += 1) {
      const response = await session.client.skillCatalog(session.accessToken, {
        page,
        pageSize: CATALOG_PAGE_SIZE,
      });
      const rawItems = Array.isArray(response.items) ? response.items : [];
      rawSeen += rawItems.length;
      result.push(
        ...rawItems.filter((item): item is Record<string, unknown> => asRecord(item) !== null),
      );
      if (rawItems.length === 0 || rawSeen >= (response.total ?? rawSeen)) break;
    }
    return result;
  }

  async function loadCatalog(session: ServerV2ResourceSession): Promise<ServerSkillCatalogItem[]> {
    const result: ServerSkillCatalogItem[] = [];
    const seen = new Set<string>();
    result.push(...mapCatalogItems(await loadRawCatalog(session), ids, uuidByName, seen));
    return result;
  }

  async function loadFeatured(session: ServerV2ResourceSession): Promise<ServerSkillCatalogItem[]> {
    const response = await session.client.featuredSkills(session.accessToken);
    return mapCatalogItems(
      Array.isArray(response.items) ? response.items : [],
      ids,
      uuidByName,
      new Set<string>(),
    );
  }

  async function resolveSkillUuid(session: ServerV2ResourceSession, name: string): Promise<string> {
    const known = uuidByName.get(name);
    if (known) return known;
    await loadCatalog(session);
    const resolved = uuidByName.get(name);
    if (!resolved) throw new Error(`技能不存在: ${name}`);
    return resolved;
  }

  async function resolveCatalogItem(
    session: ServerV2ResourceSession,
    name: string,
  ): Promise<ServerSkillCatalogItem> {
    const cached = lastCatalog.find((item) => item.name === name);
    if (cached) return cached;
    const catalog = await loadCatalog(session);
    const item = catalog.find((entry) => entry.name === name);
    if (!item) throw new Error(`技能不存在: ${name}`);
    return item;
  }

  async function runSync(session: ServerV2ResourceSession): Promise<ServerSkillSyncResult> {
    const errors: string[] = [];
    try {
      for (const raw of await loadRawCatalog(session)) {
        const record = asRecord(raw);
        const curation = asRecord(record?.curation);
        const state = asRecord(record?.state);
        if (
          curation?.autoInstall !== true ||
          state?.installed === true ||
          state?.dismissed === true ||
          record?.enabled === false
        ) {
          continue;
        }
        const uuid = asTrimmedString(record?.id);
        const name = asTrimmedString(record?.name) ?? uuid ?? "unknown";
        if (!uuid) {
          errors.push(`自动安装技能 ${name} 缺少目录 id`);
          continue;
        }
        try {
          await session.client.installSkill(session.accessToken, uuid);
        } catch (error) {
          errors.push(`自动安装技能 ${name} 失败: ${errorMessage(error)}`);
        }
      }
    } catch (error) {
      errors.push(`读取自动安装技能目录失败: ${errorMessage(error)}`);
    }
    const response = await session.client.installedSkills(session.accessToken);
    const changed: string[] = [];
    const names = new Set<string>();
    const disabledNames = new Set<string>();
    let authExpired = false;
    for (const raw of Array.isArray(response.items) ? response.items : []) {
      const item = mapServerV2SkillItem(raw, ids);
      const uuidFromItem = asTrimmedString(asRecord(raw)?.id);
      if (uuidFromItem && item) uuidByName.set(item.name, uuidFromItem);
      if (!item) {
        errors.push(`跳过无法识别的技能目录条目: ${JSON.stringify(raw)}`);
        continue;
      }
      // Reactor：names 由解包后的真实子技能名决定（打包技能会展开多个），
      // 这里不再按资源名预先登记，避免把包资源名当成一个不存在的技能目录。
      const uuid = uuidByName.get(item.name);
      if (!uuid) {
        errors.push(`技能 ${item.name} 缺少目录 id`);
        continue;
      }
      try {
        // Reactor：一个技能资源可能是「打包技能」（ZIP 内含多个子技能），
        // 必须把它们**平铺**写到本地技能根目录——CLI 扫描只认根目录与一层
        // 子目录的 SKILL.md，嵌套保留目录层级会导致技能不可见。
        const packages = await downloadPackageMulti(session, uuid);
        for (const sub of packages) {
          names.add(sub.name);
          if (!item.enabled) disabledNames.add(sub.name);
          if (await writeSkillPackage(sub.name, sub.contents)) changed.push(sub.name);
        }
        // hasUpdate 归位（legacy /refresh 语义）：文件已刷成服务端最新，重装
        // 重置 installed_at 让徽标下一轮消失。停用的技能不归位，避免把用户
        // 的停用状态翻转成启用。
        if (item.hasUpdate && item.enabled) {
          await session.client.installSkill(session.accessToken, uuid);
        }
      } catch (error) {
        if (isAuthError(error)) authExpired = true;
        errors.push(`技能 ${item.name} 同步失败: ${errorMessage(error)}`);
      }
    }
    changed.sort((left, right) => left.localeCompare(right));
    let removed: string[] = [];
    try {
      removed = await removeObsoleteSkills(names);
    } catch (error) {
      errors.push(`清理过期技能目录失败: ${errorMessage(error)}`);
    }
    if (changed.length > 0 || removed.length > 0) {
      logger.debug(
        undefined,
        `server v2 skills synced changed=${changed.length} removed=${removed.length} total=${names.size}`,
      );
    }
    return {
      changed,
      removed,
      names: [...names].sort((left, right) => left.localeCompare(right)),
      disabledNames: [...disabledNames].sort((left, right) => left.localeCompare(right)),
      errors,
      offline: false,
      authExpired,
      skippedNotLoggedIn: false,
    };
  }

  async function runSyncCatalog(
    session: ServerV2ResourceSession,
  ): Promise<ServerSkillCatalogSyncResult> {
    const [catalog, featured] = await Promise.all([loadCatalog(session), loadFeatured(session)]);
    lastCatalog = catalog;
    lastFeatured = featured;
    return catalogResult(lastCatalog, lastFeatured);
  }

  async function syncAfterWrite(
    session: ServerV2ResourceSession,
    context: string,
  ): Promise<ServerSkillSyncResult> {
    try {
      return await runSync(session);
    } catch (error) {
      return failedResult(error, context);
    }
  }

  async function runInstall(
    session: ServerV2ResourceSession,
    name: string,
  ): Promise<ServerSkillSyncResult> {
    const uuid = await resolveSkillUuid(session, name);
    await session.client.installSkill(session.accessToken, uuid);
    return syncAfterWrite(session, "安装后读取技能落盘集失败");
  }

  async function runUninstall(session: ServerV2ResourceSession, name: string): Promise<void> {
    const uuid = await resolveSkillUuid(session, name);
    try {
      await session.client.uninstallSkill(session.accessToken, uuid);
    } catch (error) {
      if (!(error instanceof ServerV2ApiError) || error.status !== 404) {
        throw new Error(`卸载失败（服务端未确认）: ${errorMessage(error)}`);
      }
    }
    await rm(join(resolveServerSkillRoot(), name), { recursive: true, force: true });
  }

  async function runSetFavorite(
    session: ServerV2ResourceSession,
    name: string,
    favorited: boolean,
  ): Promise<ServerSkillCatalogSyncResult> {
    const uuid = await resolveSkillUuid(session, name);
    if (favorited) await session.client.favoriteSkill(session.accessToken, uuid);
    else await session.client.unfavoriteSkill(session.accessToken, uuid);
    const refreshed = await runSyncCatalog(session);
    const errors = refreshed.errors.map((entry) => `收藏已生效，但${entry}`);
    return errors.length > 0 ? { ...refreshed, errors } : refreshed;
  }

  async function runGetDetail(
    session: ServerV2ResourceSession,
    name: string,
  ): Promise<ServerSkillDetail> {
    const skill = await resolveCatalogItem(session, name);
    const uuid = await resolveSkillUuid(session, name);
    const contents = await downloadPackage(session, uuid);
    const files = contents.attachments.map((attachment) => ({
      path: attachment.path,
      size: attachment.bytes.length,
      sha256: sha256hex(attachment.bytes),
      executable: attachment.executable,
    }));
    return {
      skill,
      content: contents.content,
      allowedTools: parseAllowedTools(contents.content),
      files,
      filesTotalBytes: files.reduce((sum, file) => sum + file.size, 0),
      // 修复原因（2026-11-30）：ServerSkillDetail 新增必填字段 subSkills（打包技能的子技能清单），
      // 此路径经 downloadPackage 只接受单技能包（子技能数 ≠1 时直接抛错），按类型注释
      // 「单技能包为空数组」的语义补空数组，修复上游漏同步导致的 TS2741。
      subSkills: [],
    };
  }

  return {
    sync: () =>
      enqueue(async () => {
        try {
          return await reactorServer.withSession(runSync);
        } catch (error) {
          return isNotLoggedInError(error)
            ? skippedResult()
            : failedResult(error, "读取技能落盘集失败");
        }
      }),
    syncCatalog: () =>
      enqueue(async () => {
        try {
          return await reactorServer.withSession(runSyncCatalog);
        } catch (error) {
          if (isNotLoggedInError(error)) {
            return catalogResult(lastCatalog, lastFeatured, { skippedNotLoggedIn: true });
          }
          return catalogResult(lastCatalog, lastFeatured, {
            errors: [`读取技能市场目录失败: ${errorMessage(error)}`],
            offline: !isAuthError(error),
            authExpired: isAuthError(error),
          });
        }
      }),
    install: (name: string) =>
      enqueue(async () => {
        if (!isServerSkillNameFileSafe(name)) throw new Error(`非法技能名: ${name}`);
        try {
          return await reactorServer.withSession((session) => runInstall(session, name));
        } catch (error) {
          if (isNotLoggedInError(error)) throw new Error("未登录企业服务端，无法安装技能");
          throw error;
        }
      }),
    uninstall: (name: string) =>
      enqueue(async () => {
        if (!isServerSkillNameFileSafe(name)) throw new Error(`非法技能名: ${name}`);
        try {
          await reactorServer.withSession((session) => runUninstall(session, name));
        } catch (error) {
          if (isNotLoggedInError(error)) {
            throw new Error("未登录企业服务端，无法卸载（本地只删会被下次同步写回）");
          }
          throw error;
        }
      }),
    refreshFromServer: (name: string) =>
      enqueue(async () => {
        if (!isServerSkillNameFileSafe(name)) throw new Error(`非法技能名: ${name}`);
        try {
          return await reactorServer.withSession(runSync);
        } catch (error) {
          return isNotLoggedInError(error) ? skippedResult() : failedResult(error, "刷新技能失败");
        }
      }),
    setFavorite: (name: string, favorited: boolean) =>
      enqueue(async () => {
        if (!isServerSkillNameFileSafe(name)) throw new Error(`非法技能名: ${name}`);
        try {
          return await reactorServer.withSession((session) =>
            runSetFavorite(session, name, favorited),
          );
        } catch (error) {
          if (isNotLoggedInError(error)) throw new Error("未登录企业服务端，无法收藏技能");
          throw error;
        }
      }),
    getCatalog: async () => lastCatalog,
    getDetail: async (name: string) => {
      if (!isServerSkillNameFileSafe(name)) throw new Error(`非法技能名: ${name}`);
      return reactorServer.withSession((session) => runGetDetail(session, name));
    },
  };
}
