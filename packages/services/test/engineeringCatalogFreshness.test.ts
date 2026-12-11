import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ENGINEERING_CATALOG_TTL_MS,
  isEngineeringCatalogStale,
  resolveEngineeringConnectorCatalogPath,
} from "../src/engineering/engineeringConnectorSync.js";

/**
 * 目录新鲜度是「服务端停用后客户端还能不能连」的最后一道闸：
 * 缓存可以被离线沿用，但只能在窗口内沿用。这里锁住三种边界的判定，
 * 避免以后有人把 TTL 判断挪进 UI 或直接去掉。
 */
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
let home = "";

function writeCatalog(fetchedAt?: string): void {
  const path = resolveEngineeringConnectorCatalogPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({ revision: "rev-1", connectors: [], ...(fetchedAt ? { fetchedAt } : {}) }),
    "utf8",
  );
}

describe("工程连接器目录新鲜度", () => {
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "reactor-engineering-"));
    process.env.HOME = home;
    process.env.USERPROFILE = home;
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = originalUserProfile;
    rmSync(home, { recursive: true, force: true });
  });

  it("没有缓存 = 从未与服务端对齐，不算过期", () => {
    expect(isEngineeringCatalogStale()).toBe(false);
  });

  it("窗口内同步过视为新鲜", () => {
    writeCatalog(new Date().toISOString());
    expect(isEngineeringCatalogStale()).toBe(false);
  });

  it("超过 TTL 视为过期：离线沿用不能无限期", () => {
    writeCatalog(new Date(Date.now() - ENGINEERING_CATALOG_TTL_MS - 1_000).toISOString());
    expect(isEngineeringCatalogStale()).toBe(true);
  });

  it("缺少 fetchedAt 的旧缓存按过期处理", () => {
    writeCatalog();
    expect(isEngineeringCatalogStale()).toBe(true);
  });
});
