/**
 * 壁纸自动轮换：按用户选择的间隔，在风景族壁纸之间切换。
 *
 * 为什么放在应用根节点：轮换不是某个页面的行为——用户停留在对话页、设置页甚至
 * 无操作时都应该继续，所以只能挂在 Root，跟 `useBackgroundImageSource` 同级。
 *
 * 为什么用 30s 轮询而不是一次性 setTimeout：系统休眠 / 修改系统时间 / 长时间挂起
 * 都会让一次性定时器漂移；轮询到期时间是最稳的做法，代价只是每 30s 比较一个数字。
 *
 * 边界：
 *   - `rotationHours = 0`：关闭，不安排任务。
 *   - 自定义图片存在：图片优先级高于预置，轮换改不动它，直接跳过。
 *   - 到期时间缺失（老数据 / 刚开启）：立即补一次，然后按间隔继续。
 */

import { useEffect } from "react";
import { nextRotationPreset, rotationIntervalMs } from "@/lib/backgroundTheme.js";
import { useZCodeStore } from "@/store/StoreProvider.js";

/** 检查间隔：到期时间只精确到分钟级别，30s 足够且开销可忽略。 */
const ROTATION_TICK_MS = 30_000;

export function useBackgroundRotation(): void {
  const rotationHours = useZCodeStore((state) => state.backgroundTheme.rotationHours);
  const rotationNextAt = useZCodeStore((state) => state.backgroundTheme.rotationNextAt);
  const presetId = useZCodeStore((state) => state.backgroundTheme.presetId);
  const imagePath = useZCodeStore((state) => state.backgroundTheme.imagePath);
  const setBackgroundTheme = useZCodeStore((state) => state.setBackgroundTheme);

  useEffect(() => {
    if (rotationHours <= 0) return;
    // 自定义图片优先：轮换只改 presetId，开着也不会生效，省掉无意义的写入。
    if (imagePath) return;

    const tick = () => {
      const now = Date.now();
      if (rotationNextAt !== null && now < rotationNextAt) return;
      setBackgroundTheme({
        presetId: nextRotationPreset(presetId),
        rotationNextAt: now + rotationIntervalMs(rotationHours),
      });
    };

    // 启动先对一次表：应用关了一整天再打开时，壁纸应当直接换到下一张，
    // 而不是再等满一个间隔。
    tick();
    const timer = setInterval(tick, ROTATION_TICK_MS);
    return () => clearInterval(timer);
  }, [imagePath, presetId, rotationHours, rotationNextAt, setBackgroundTheme]);
}
