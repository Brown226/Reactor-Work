/**
 * 安装/升级后重置本地应急模式。
 *
 * 本地应急模式（登录页服务端地址框里的固定口令）会跳过企业登录并放行工作区，
 * 但它是运维兜底，不应在安装包升级后继承——否则新装用户会被上一个版本的
 * 应急标记直接带进工作区，无法区分“应急登录”和“登录门禁损坏”。
 *
 * 规则：应用版本变化（含首次启动）时清除 localMode 标记，强制回到登录页；
 * 同一版本内重启仍保留应急模式（应急场景本来就要求重启后可用）。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ZCODE_VERSION } from "@zcode/shared";
import { getZCodeDataRootDir } from "../paths.js";

const markerRelativePath = join("v2", "local-mode-reset.json");
let checkedInThisProcess = false;

export async function resetLocalModeAfterVersionChange(
  credentials: { delete(key: string): Promise<unknown> },
  localModeKey: string,
): Promise<boolean> {
  if (checkedInThisProcess) return false;
  checkedInThisProcess = true;

  const markerPath = join(getZCodeDataRootDir(), markerRelativePath);
  let markerVersion = "";
  try {
    markerVersion = String(JSON.parse(readFileSync(markerPath, "utf8")).version ?? "");
  } catch {
    // 首次安装没有标记文件，按版本变化处理。
  }
  if (markerVersion === ZCODE_VERSION) return false;

  try {
    await credentials.delete(localModeKey);
  } catch {
    // 凭据存储不可用时保持原状，登录门禁仍会在读取时判定未登录。
  }
  try {
    mkdirSync(dirname(markerPath), { recursive: true });
    writeFileSync(
      markerPath,
      `${JSON.stringify({ version: ZCODE_VERSION, resetAt: new Date().toISOString() })}\n`,
      "utf8",
    );
  } catch {
    // 标记写入失败最多导致下次启动再清一次，不影响登录。
  }
  return true;
}
