/**
 * 壁纸自动轮换的纯逻辑：间隔选项、轮换池、下一张的选择。
 *
 * 为什么单独成文件：`backgroundTheme.ts` 顶部 import 了壁纸位图资源（Vite 资产），
 * Node 环境（tsx 单测）解析不了 `@/assets/*.jpg`。把不依赖资源的轮换判定拆出来，
 * 单测就能直接跑，不必为了测试去伪造图片模块。
 */

/** 自动轮换可选的间隔（小时）；0 表示关闭。 */
export const BACKGROUND_ROTATION_HOUR_OPTIONS = [0, 1, 3, 6, 12, 24] as const;

/**
 * 轮换池：只收风景族位图壁纸。
 *
 * 与 `backgroundTheme.ts` 的 `PRESET_BITMAP_IMAGE` 一一对应——新增风景壁纸时
 * 两处都要加，否则新图不会进入轮换。渐变族是抽象底色，轮换到它会让人以为壁纸丢了。
 */
export const BACKGROUND_ROTATION_POOL = [
  "highland-mist",
  "lakeside-lodge",
  "dusk-grass",
  "pink-willow",
  "moon-terraces",
  "bird-perch",
] as const;

export type RotationPresetId = (typeof BACKGROUND_ROTATION_POOL)[number];

export function rotationIntervalMs(hours: number): number {
  return Math.max(0, hours) * 60 * 60 * 1000;
}

/** 轮换池里的下一张；当前不在池里（none / 自定义 / 渐变）时从第一张开始。 */
export function nextRotationPreset(current: string): RotationPresetId {
  const index = BACKGROUND_ROTATION_POOL.indexOf(current as RotationPresetId);
  return BACKGROUND_ROTATION_POOL[(index + 1) % BACKGROUND_ROTATION_POOL.length] ?? "highland-mist";
}
