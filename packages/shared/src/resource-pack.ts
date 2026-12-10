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
  "cancelled",
]);
export type ResourcePackError = z.infer<typeof resourcePackErrorSchema>;

/** 安装记录写在 `current/.reactor-pack.json`，是「本机装了什么」的唯一事实来源。 */
export const installedResourcePackSchema = z.strictObject({
  version: z.string().min(1),
  platform: z.string().min(1),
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

export interface ResourcePackSnapshot {
  installed: InstalledResourcePack | null;
  progress: ResourcePackProgress | null;
  error: ResourcePackError | null;
}
