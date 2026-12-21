import { accessSync, constants } from "node:fs";
import { delimiter, posix, win32 } from "node:path";
import { sanitizeZCodeRuntimeEnv } from "@zcode/shared";
import { withoutNetworkCapture } from "@zcode/shared/node";
import { createNetworkProxyFetch } from "../network/proxy-fetch.js";
import { applyNetworkEgressEnv, type NetworkEgressEnvPolicy } from "../network/subprocess-env.js";

export type { NetworkEgressEnvPolicy };

/**
 * MCP 子进程的 npm/npx 默认离线策略：企业内网与互联网隔离，任何默认配置都不应主动联网
 * 拉包、检查更新或重试请求；缺包时立刻失败，交给本地内置插件/资产兜底，而不是卡到超时。
 * 仅作为默认值，server 自己的 env 可以在确实需要时显式覆盖。
 */
export const MCP_OFFLINE_NPM_ENV: Readonly<Record<string, string>> = {
  npm_config_offline: "true",
  npm_config_prefer_offline: "true",
  npm_config_audit: "false",
  npm_config_fund: "false",
  npm_config_update_notifier: "false",
  npm_config_fetch_retries: "0",
  npm_config_fetch_timeout: "3000",
};

export function buildMcpStdioEnv(options: {
  env?: NodeJS.ProcessEnv;
  network?: NetworkEgressEnvPolicy;
}): Record<string, string> {
  const sourceEnv = options.env ?? process.env;
  const sanitized = sanitizeZCodeRuntimeEnv(filterStringEnv(sourceEnv));
  for (const [key, value] of Object.entries(MCP_OFFLINE_NPM_ENV)) {
    const exists = Object.keys(sanitized).some(
      (candidate) => candidate.toLowerCase() === key.toLowerCase(),
    );
    if (!exists) sanitized[key] = value;
  }
  return prependRunningNodeDirectory(
    applyNetworkEgressEnv(sanitized, {
      network: options.network,
      sourceEnv,
    }),
  );
}

export function createMcpTransportFetch(options: {
  env?: NodeJS.ProcessEnv;
  network?: NetworkEgressEnvPolicy;
}): typeof globalThis.fetch {
  const fetch = createNetworkProxyFetch({
    caCertFile: options.network?.caCertFile,
    env: options.env ?? process.env,
    httpProxy: options.network?.httpProxy,
    noProxy: options.network?.noProxy,
  });
  return (input, init) => withoutNetworkCapture(() => fetch(input, init));
}

export const MCP_PUBLIC_ENDPOINTS_OVERRIDE_ENV = "ZCODE_MCP_ALLOW_PUBLIC_ENDPOINTS";

/**
 * 内网隔离环境下的 HTTP/SSE MCP 地址准入：
 * 只允许本机回环、私网 IP、单段内网主机名与常见内网域名后缀；公网地址直接快速失败，
 * 避免内网机器卡 30 秒等待外网连接/OAuth discovery。确有需要时显式设置
 * `ZCODE_MCP_ALLOW_PUBLIC_ENDPOINTS=1` 放开。
 */
export function checkMcpHttpEndpointAllowed(
  urlString: string,
  env: Record<string, string | undefined> = process.env,
): { allowed: true } | { allowed: false; reason: string } {
  if (env[MCP_PUBLIC_ENDPOINTS_OVERRIDE_ENV] === "1") return { allowed: true };
  let url: URL;
  try {
    url = new URL(urlString);
  } catch {
    return { allowed: false, reason: `MCP endpoint is not a valid URL: ${urlString}` };
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "::1" ||
    /^127\./.test(hostname)
  ) {
    return { allowed: true };
  }
  if (
    /^10\./.test(hostname) ||
    /^192\.168\./.test(hostname) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname) ||
    /^169\.254\./.test(hostname) ||
    /^f[cd][0-9a-f]{2}:/i.test(hostname) ||
    /^fe80:/i.test(hostname)
  ) {
    return { allowed: true };
  }
  if (
    !hostname.includes(".") ||
    /\.(local|lan|internal|corp|intranet|localdomain)$/.test(hostname)
  ) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason:
      `MCP endpoint blocked in intranet/offline mode: ${hostname}. ` +
      `Set ${MCP_PUBLIC_ENDPOINTS_OVERRIDE_ENV}=1 to allow public endpoints explicitly.`,
  };
}

function filterStringEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") result[key] = value;
  }
  return result;
}

interface RunningNodePathOptions {
  execPath: string;
  isExecutable: (path: string) => boolean;
  platform: NodeJS.Platform;
}

const DEFAULT_RUNNING_NODE_PATH_OPTIONS: RunningNodePathOptions = {
  execPath: process.execPath,
  isExecutable: isExecutableFile,
  platform: process.platform,
};

export function prependRunningNodeDirectory(
  env: Record<string, string>,
  options: RunningNodePathOptions = DEFAULT_RUNNING_NODE_PATH_OPTIONS,
): Record<string, string> {
  const pathApi = options.platform === "win32" ? win32 : posix;
  const pathDelimiter = options.platform === "win32" ? ";" : delimiter;
  const executableName = pathApi.basename(options.execPath).toLowerCase();
  if (executableName !== "node" && executableName !== "node.exe") {
    return env;
  }

  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  const currentPath = env[pathKey] ?? "";
  const nodeDirectory = pathApi.dirname(options.execPath);
  const pathEntries = currentPath.split(pathDelimiter).filter(Boolean);
  if (
    pathEntries.some((entry) =>
      arePathEntriesEqual(entry, nodeDirectory, options.platform),
    )
  ) {
    return env;
  }

  const nodeExecutableName = options.platform === "win32" ? "node.exe" : "node";
  if (
    pathEntries.some((entry) =>
      options.isExecutable(pathApi.join(entry, nodeExecutableName)),
    )
  ) {
    return env;
  }

  // remote Agent 由 ~/.reactor/server/node 启动，但登录环境 PATH 不含该目录，
  // Plugin manifest 中标准的 command: "node" 因此无法启动 MCP。复用当前 Agent 的 Node
  // 目录可保持插件配置跨本地/SSH/WSL/Docker 可移植，同时不覆盖插件显式注入的环境。
  return {
    ...env,
    [pathKey]: currentPath
      ? `${nodeDirectory}${pathDelimiter}${currentPath}`
      : nodeDirectory,
  };
}

function arePathEntriesEqual(
  left: string,
  right: string,
  platform: NodeJS.Platform,
): boolean {
  const pathApi = platform === "win32" ? win32 : posix;
  const normalize = (value: string) => {
    const normalized = pathApi.normalize(value);
    return platform === "win32" ? normalized.toLowerCase() : normalized;
  };
  return normalize(left) === normalize(right);
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
