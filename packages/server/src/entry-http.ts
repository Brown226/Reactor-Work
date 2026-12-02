import {
  createServerHostServices,
  createTopicResourcePeers,
  getAppConfigDir,
  getZCodeDataRootDir,
} from "@zcode/services/node";
import { ServiceCollection } from "@zcode/services";
import { join } from "node:path";
import {
  materializeBundledZCodeBuiltinProviderConfig,
  readBundledZCodeBuiltinProviderConfig,
} from "./bundledZCodeBuiltinProviderConfig.js";
import { createHttpServer, resolveHttpServerId } from "./http.js";

async function main(): Promise<void> {
  const port = Number(process.env["PORT"]) || 3030;
  const host =
    process.env["ZCODE_SERVER_HOST"]?.trim() || process.env["HOST"]?.trim() || undefined;
  const staticRoot = process.env["ZCODE_WEB_STATIC_ROOT"]?.trim() || undefined;
  const identityUrl = process.env["REACTOR_IDENTITY_URL"]?.trim() || undefined;
  const sessionAuth = process.env["REACTOR_WEB_SESSION_AUTH"]?.trim() === "1";
  const webWorker = process.env["ZCODE_WEB_WORKER"]?.trim() === "1";

  if (sessionAuth) {
    if (!identityUrl) {
      console.error(
        "[zcode-server:http] REACTOR_WEB_SESSION_AUTH=1 但未配置 REACTOR_IDENTITY_URL，无法登录",
      );
      process.exitCode = 1;
      return;
    }
    createHttpServer(new ServiceCollection(), port, {
      ...(host ? { host } : {}),
      ...(staticRoot ? { staticRoot, spaFallback: true } : {}),
      sessionAuth: true,
      identityUrl,
    });
    return;
  }

  const zcodeBuiltinProviderConfigFilePath = await materializeBundledZCodeBuiltinProviderConfig({
    environmentConfigRoot: getAppConfigDir(),
    content: readBundledZCodeBuiltinProviderConfig(),
  });
  const authToken = process.env["ZCODE_SERVER_AUTH_TOKEN"]?.trim() || undefined;
  const topicResourcePeers = createTopicResourcePeers();
  const serverId = resolveHttpServerId();
  const { services, workspaceIdentityMapper, migrationFailedPathCount } =
    await createServerHostServices({
      topicResourceRelayChannel: (request) => topicResourcePeers.getChannel(request),
      sourceServerId: serverId,
      zcodeBuiltinProviderConfigFilePath,
      providerProvisioningTargetEnabled: !webWorker && Boolean(authToken),
    });

  createHttpServer(services, port, {
    serverId,
    workspaceIdentityMapper,
    migrationFailedPathCount,
    virtualProjects: true,
    topicResourcePeers,
    knowledgeDataRoot: join(getZCodeDataRootDir(), "knowledge"),
    ...(host ? { host } : {}),
    ...(staticRoot ? { staticRoot, spaFallback: true } : {}),
    ...(authToken ? { authToken, authRequired: true } : {}),
    ...(identityUrl ? { identityUrl } : {}),
    ...(webWorker ? { webWorker: true } : {}),
  });
}

void main().catch((error: unknown) => {
  console.error("[zcode-server:http] startup failed", error);
  process.exitCode = 1;
});
