import type { ICredentialService } from "../credential/credential.js";
import type { ServerV2ResourceSession } from "./serverV2Contract.js";
import type { ServerV2Client } from "./serverV2Client.js";
import { parseStoredModelApiKey, type StoredModelApiKey } from "./serverV2Mapping.js";

const MCP_KEY_ROTATE_MARGIN_MS = 7 * 24 * 60 * 60_000;

export function createManagedMcpAccessor(options: {
  credentials: ICredentialService;
  credentialKey: string;
  keyName: string;
  now: () => number;
  getSession: () => Promise<ServerV2ResourceSession | null>;
}) {
  let cached: StoredModelApiKey | null | undefined;

  async function load(): Promise<StoredModelApiKey | null> {
    if (cached !== undefined) return cached;
    cached = parseStoredModelApiKey(await options.credentials.load(options.credentialKey));
    return cached;
  }

  async function save(key: StoredModelApiKey): Promise<void> {
    cached = key;
    await options.credentials.save(options.credentialKey, JSON.stringify(key));
  }

  async function revoke(client: ServerV2Client, accessToken: string, key: StoredModelApiKey) {
    await client.revokeApiKey(accessToken, key.id).catch(() => undefined);
  }

  async function getConnection(): Promise<{ serverUrl: string; apiKey: string } | null> {
    const session = await options.getSession();
    if (!session) return null;
    let key = await load();
    const expiring = !key || Date.parse(key.expiresAt) - options.now() <= MCP_KEY_ROTATE_MARGIN_MS;
    if (expiring) {
      const created = await session.client.createApiKey(session.accessToken, {
        name: options.keyName,
        scopes: ["mcp:invoke"],
        expiresInDays: 90,
      });
      const next: StoredModelApiKey = {
        id: created.id,
        apiKey: created.api_key,
        name: created.name,
        scopes: [...created.scopes],
        expiresAt: created.expires_at,
      };
      if (key) await revoke(session.client, session.accessToken, key);
      await save(next);
      key = next;
    }
    if (!key) return null;
    return { serverUrl: session.serverUrl, apiKey: key.apiKey };
  }

  async function clear(): Promise<void> {
    const key = await load();
    const session = await options.getSession().catch(() => null);
    if (key && session) await revoke(session.client, session.accessToken, key);
    cached = null;
    await options.credentials.delete(options.credentialKey).catch(() => undefined);
  }

  return { getConnection, clear };
}
