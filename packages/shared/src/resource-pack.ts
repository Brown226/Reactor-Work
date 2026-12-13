/**
 * 运行资源包（Runtime Resource Pack）契约。
 *
 * 资源包是服务端托管的整体 ZIP（LibreOffice / Pandoc / Poppler / QPDF 等大体积、
 * 低更新频率的运行资产），安装到 `Reactor/resources/current` 后由各组件解析器复用。
 * 这里只放主进程与渲染进程共用的类型与校验，不含路径与文件系统逻辑。
 * 设计见 docs/product/resource-pack-management.md。
 */
import { z } from "zod";

export const resourcePackReleaseSchema = z.strictObject({
  version: z.string().min(1).max(160),
  platform: z.string().min(1).max(40),
  /** 组件标识（docs / office / dwg）；历史包为空串，表示「一个平台一个包」的旧语义。 */
  component: z.string().max(64).default(""),
  displayName: z.string().max(120).nullish(),
  description: z.string().max(4000).nullish(),
  notes: z.string().max(4000).nullish(),
  fileName: z.string().min(1).max(240),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  publishedAt: z.string().max(64).nullish(),
  downloadPath: z.string().min(1).max(400),
});
export type ResourcePackRelease = z.infer<typeof resourcePackReleaseSchema>;

/** 服务端 `GET /api/v1/resource-packs` 的响应；只接受该形状，不接受额外的宽松字段。 */
export const resourcePackListResponseSchema = z.strictObject({
  packs: z.array(resourcePackReleaseSchema),
});

export const resourcePackErrorSchema = z.enum([
  "network",
  "unsupported",
  "checksum",
  "disk-space",
  "extract",
  "content",
  "cancelled",
]);
export type ResourcePackError = z.infer<typeof resourcePackErrorSchema>;

/**
 * 资源包根目录的可选清单 `pack.json`。
 *
 * 服务端与客户端过去只校验「能解开 + sha256 对得上」，传错包也会显示安装成功；
 * 清单把「这个包是什么、必须包含哪些文件」写进包内，供上传时校验身份、安装后自证完整性。
 */
export const resourcePackManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  component: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  displayName: z.string().max(120).optional(),
  description: z.string().max(4000).optional(),
  version: z.string().min(1).max(160),
  platform: z.string().min(1).max(40),
  requiredPaths: z.array(z.string().min(1).max(400)).min(1).max(200),
});
export type ResourcePackManifest = z.infer<typeof resourcePackManifestSchema>;

/** 安装记录写在 `current/.reactor-pack.json`，是「本机装了什么」的唯一事实来源。 */
export const installedResourcePackSchema = z.strictObject({
  version: z.string().min(1),
  platform: z.string().min(1),
  component: z.string().max(64).optional(),
  displayName: z.string().max(120).nullish(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  installedAt: z.iso.datetime(),
  sizeBytes: z.number().int().positive(),
  root: z.string().min(1),
});
export type InstalledResourcePack = z.infer<typeof installedResourcePackSchema>;

export const installedResourcePackFileName = ".reactor-pack.json";

export const resourcePackPhaseSchema = z.enum([
  "downloading",
  "verifying",
  "extracting",
  "activating",
]);
export type ResourcePackPhase = z.infer<typeof resourcePackPhaseSchema>;

export interface ResourcePackProgress {
  phase: ResourcePackPhase;
  receivedBytes: number;
  totalBytes: number;
}

/** 单个组件的安装状态；component 为空串表示升级前的单包目录。 */
export interface ResourcePackPackState {
  component: string;
  installed: InstalledResourcePack | null;
  progress: ResourcePackProgress | null;
  error: ResourcePackError | null;
}

export interface ResourcePackProgressEvent {
  component: string;
  progress: ResourcePackProgress | null;
}

/**
 * 安装成功后的「需要重启」提醒。
 *
 * 资源包只在进程启动时注入预装工具，所以装完不会立刻生效；main 只发这条通知，
 * 由界面弹窗让用户自己选「稍后」还是「立即重启」。
 */
export interface ResourcePackRestartNotice {
  component: string;
  displayName: string | null;
}

export interface ResourcePackSnapshot {
  packs: ResourcePackPackState[];
}
