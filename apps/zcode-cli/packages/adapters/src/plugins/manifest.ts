import { z } from "zod";
import { zcodePluginUserConfigOptionSchema } from "@zcode/shared";
import type { PluginManifest } from "@zcode/contracts";
import { isRecord } from "./helpers.js";

// 插件 manifest 的解析规则只保留一份：启动发现与项目目录插件的声明摘要都走这里，
// 避免两处对「什么是合法 manifest」判断不一致（docs/specs/workspace-plugin-dir-trust.md）。

export const PLUGIN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;
export const DEFAULT_PLUGIN_VERSION = "0.0.0";

const pluginUserConfigSchema = z.record(z.string(), zcodePluginUserConfigOptionSchema.strip());

/**
 * 解析一份插件 manifest。name 必填且必须匹配插件命名规则；version 缺省为 0.0.0；
 * userConfig 走严格校验。失败时抛错，由调用方决定是记诊断还是视为不可用。
 */
export function parsePluginManifest(parsed: unknown): PluginManifest {
  if (!isRecord(parsed)) throw new Error("Manifest must be a JSON object");
  const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
  if (!PLUGIN_NAME_PATTERN.test(name)) throw new Error(`Invalid plugin name: ${name}`);
  return {
    ...parsed,
    name,
    version: typeof parsed.version === "string" ? parsed.version : DEFAULT_PLUGIN_VERSION,
    ...(parsed.userConfig !== undefined
      ? { userConfig: pluginUserConfigSchema.parse(parsed.userConfig) }
      : {}),
  } as PluginManifest;
}
