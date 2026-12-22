import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getConversationWorkspaceDir } from "../paths.js";

export interface AppSettingsRepairResult {
  changed: boolean;
  rewroteLegacyDraft: boolean;
  resetDesktopControlEngine: boolean;
}

export interface AppSettingsRepairOptions {
  conversationWorkspace?: string;
  computerControlIncluded: boolean;
}

/** 旧版无项目对话使用的临时草稿工作区；不属于当前 conversation workspace。 */
export function isLegacyDraftWorkspacePath(workspacePath: string): boolean {
  return /(?:^|[\\/])\.reactor[\\/]workspace[\\/]draft-[^\\/]+[\\/]?$/i.test(workspacePath.trim());
}

function writeJsonAtomic(filePath: string, value: unknown, label: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${label}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    renameSync(tmp, filePath);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  if (!existsSync(filePath)) return null;
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    return raw as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function repairLegacyAppSettings(
  settingsPath: string,
  options: AppSettingsRepairOptions,
): AppSettingsRepairResult {
  const result: AppSettingsRepairResult = {
    changed: false,
    rewroteLegacyDraft: false,
    resetDesktopControlEngine: false,
  };
  const parsed = readJsonObject(settingsPath);
  if (!parsed) return result;
  const conversationWorkspace = options.conversationWorkspace ?? getConversationWorkspaceDir();
  const active = parsed.lastActiveWorkspace as
    | { kind?: unknown; workspacePath?: unknown }
    | null
    | undefined;
  if (
    active &&
    typeof active === "object" &&
    active.kind === "local" &&
    typeof active.workspacePath === "string" &&
    isLegacyDraftWorkspacePath(active.workspacePath)
  ) {
    parsed.lastActiveWorkspace = {
      kind: "local",
      workspacePath: conversationWorkspace,
      workspacePurpose: "conversation",
    };
    parsed.lastActiveTabIndex = 0;
    result.rewroteLegacyDraft = true;
    result.changed = true;
  }
  if (Array.isArray(parsed.lastWorkspaceSession)) {
    const filtered = parsed.lastWorkspaceSession.filter((entry) => {
      if (!entry || typeof entry !== "object") return false;
      const candidate = entry as { kind?: unknown; workspacePath?: unknown };
      return !(
        candidate.kind === "local" &&
        typeof candidate.workspacePath === "string" &&
        isLegacyDraftWorkspacePath(candidate.workspacePath)
      );
    });
    if (filtered.length !== parsed.lastWorkspaceSession.length) {
      parsed.lastWorkspaceSession = filtered;
      result.changed = true;
    }
  }
  // V1.5 发布阶段没有电脑控制能力，旧版落盘的 deskdive 选择回到默认 auto（缺省即 auto）。
  if (!options.computerControlIncluded && parsed.desktopControlEngine === "deskdive") {
    delete parsed.desktopControlEngine;
    result.resetDesktopControlEngine = true;
    result.changed = true;
  }
  if (result.changed) writeJsonAtomic(settingsPath, parsed, "upgrade-repair");
  return result;
}

const DEPRECATED_COMPUTER_CONTROL_PLUGIN_PATTERN = /^(?:computer-use|zcode-cua)(?:@|$)/i;

export interface PluginStateRepairOptions {
  computerControlIncluded: boolean;
  dataRoot: string;
}

/** V1.5 发布阶段移除旧包落盘的电脑控制插件启用项与官方缓存，保留其他配置。 */
export function repairLegacyPluginState(
  userConfigPath: string,
  options: PluginStateRepairOptions,
): boolean {
  if (options.computerControlIncluded) return false;
  let changed = false;
  const parsed = readJsonObject(userConfigPath);
  if (parsed) {
    const plugins = parsed.plugins;
    if (plugins && typeof plugins === "object" && !Array.isArray(plugins)) {
      const pluginRecord = plugins as Record<string, unknown>;
      const enabled = pluginRecord.enabledPlugins;
      if (enabled && typeof enabled === "object" && !Array.isArray(enabled)) {
        const enabledRecord = enabled as Record<string, unknown>;
        for (const key of Object.keys(enabledRecord)) {
          if (DEPRECATED_COMPUTER_CONTROL_PLUGIN_PATTERN.test(key)) {
            delete enabledRecord[key];
            changed = true;
          }
        }
      }
      if (Array.isArray(pluginRecord.suppressedBuiltins)) {
        const filtered = pluginRecord.suppressedBuiltins.filter(
          (item) =>
            !(
              typeof item === "string" &&
              DEPRECATED_COMPUTER_CONTROL_PLUGIN_PATTERN.test(item)
            ),
        );
        if (filtered.length !== pluginRecord.suppressedBuiltins.length) {
          pluginRecord.suppressedBuiltins = filtered;
          changed = true;
        }
      }
    }
    if (changed) writeJsonAtomic(userConfigPath, parsed, "upgrade-plugin-cleanup");
  }
  for (const name of ["computer-use", "zcode-cua"]) {
    const cacheDir = join(options.dataRoot, "marketplaces", "zcode-plugins-official", name);
    if (existsSync(cacheDir)) {
      rmSync(cacheDir, { recursive: true, force: true });
      changed = true;
    }
  }
  return changed;
}
