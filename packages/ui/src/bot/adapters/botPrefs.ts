/**
 * Agents 集群的本地偏好（主 Bot、主题、消息布局等）。
 *
 * 单独成文件只为守住 `botStore.ts` 的行数上限：这些偏好既不属于花名册
 * （`rosterSource.ts` 负责从项目树推导），也不属于群设置，是纯粹的本地视图偏好。
 */
const PREFS_KEY = "reactor-bot-prefs-v1";

export function readPrefs(): Record<string, unknown> {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
}

export function writePrefs(value: Record<string, unknown>): void {
  try {
    localStorage?.setItem(PREFS_KEY, JSON.stringify(value));
  } catch {
    /* 配额满：偏好退回默认。 */
  }
}
