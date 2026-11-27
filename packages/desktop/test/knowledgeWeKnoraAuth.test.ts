import { describe, expect, it } from "vitest";

import {
  buildTokenInjectionScript,
  looksLikeLoginPage,
} from "#src/main/knowledgeViewController.js";
import {
  generateWeKnoraPassword,
  mapUidToWeKnoraIdentity,
  parseJwtClaims,
} from "#src/main/weknoraAuthService.js";
import { resolveWeKnoraConfig } from "#src/main/knowledgeIntegration.js";

describe("mapUidToWeKnoraIdentity", () => {
  it("普通 uid 直接映射为 reactor_ 前缀用户名与保留域邮箱", () => {
    expect(mapUidToWeKnoraIdentity("zhangsan")).toEqual({
      username: "reactor_zhangsan",
      email: "zhangsan@reactor.local",
    });
  });

  it("邮箱统一小写，保证同一 uid 跨机器映射到同一用户", () => {
    expect(mapUidToWeKnoraIdentity("ZhangSan").email).toBe("zhangsan@reactor.local");
  });

  it("超长 uid 截断用户名但保留稳定哈希后缀，避免超 WeKnora 的 50 字符上限", () => {
    const longUid = "a".repeat(60);
    const first = mapUidToWeKnoraIdentity(longUid);
    const second = mapUidToWeKnoraIdentity(longUid);
    expect(first.username.length).toBeLessThanOrEqual(50);
    // 同一 uid 必须得到同一结果，否则会重复建号。
    expect(first.username).toBe(second.username);
    // 邮箱不受用户名截断影响。
    expect(first.email).toBe(`${longUid}@reactor.local`);
  });

  it("不同超长 uid 产生不同用户名，避免哈希碰撞覆盖", () => {
    const left = mapUidToWeKnoraIdentity(`${"a".repeat(40)}x`);
    const right = mapUidToWeKnoraIdentity(`${"a".repeat(40)}y`);
    expect(left.username).not.toBe(right.username);
  });

  it("uid 首尾空白被裁剪", () => {
    expect(mapUidToWeKnoraIdentity("  alice  ").email).toBe("alice@reactor.local");
  });
});

describe("generateWeKnoraPassword", () => {
  it("生成足够长度且每次不同的密码", () => {
    const first = generateWeKnoraPassword();
    const second = generateWeKnoraPassword();
    expect(first.length).toBeGreaterThanOrEqual(32);
    expect(first).not.toBe(second);
  });

  it("只含 URL/JSON 安全字符，避免注入脚本时转义问题", () => {
    for (let index = 0; index < 20; index += 1) {
      expect(generateWeKnoraPassword()).toMatch(/^[A-Za-z0-9_-]+$/);
    }
  });
});

describe("buildTokenInjectionScript", () => {
  it("脚本写入三个 WeKnora 前端约定的 localStorage 键", () => {
    const script = buildTokenInjectionScript({
      accessToken: "access-abc",
      refreshToken: "refresh-def",
      tenantId: 7,
    });
    expect(script).toContain("weknora_token");
    expect(script).toContain("weknora_refresh_token");
    expect(script).toContain("weknora_selected_tenant_id");
    expect(script).toContain("access-abc");
    expect(script).toContain("refresh-def");
  });

  it("tenantId 为 null 时清除该键，而不是写入字符串 null", () => {
    const script = buildTokenInjectionScript({
      accessToken: "a",
      refreshToken: "b",
      tenantId: null,
    });
    expect(script).toContain("removeItem");
    expect(script).not.toContain('setItem("weknora_selected_tenant_id", "null")');
  });

  it("含引号/反斜杠的 token 被正确转义，不会破坏脚本", () => {
    const script = buildTokenInjectionScript({
      accessToken: 'tok"en\\with\'quote',
      refreshToken: "r",
      tenantId: 1,
    });
    // JSON.stringify 会把内部引号转义，脚本本身仍是合法表达式。
    expect(() => new Function(`return ${script}`)).not.toThrow();
  });
});

describe("looksLikeLoginPage", () => {
  it("识别登录页路径", () => {
    expect(looksLikeLoginPage("https://kb.example.com/login")).toBe(true);
    expect(looksLikeLoginPage("https://kb.example.com/app/login")).toBe(true);
  });

  it("业务页面不误判", () => {
    expect(looksLikeLoginPage("https://kb.example.com/knowledge")).toBe(false);
    expect(looksLikeLoginPage("https://kb.example.com/")).toBe(false);
  });

  it("非法 URL 返回 false 而不是抛错", () => {
    expect(looksLikeLoginPage("not a url")).toBe(false);
  });
});

describe("resolveWeKnoraConfig", () => {
  const env = {
    REACTOR_KNOWLEDGE_ADMIN_EMAIL: "admin@example.com",
    REACTOR_KNOWLEDGE_ADMIN_PASSWORD: "secret",
  } as NodeJS.ProcessEnv;

  it("未填地址时返回 null，入口据此显示「去配置」", () => {
    expect(resolveWeKnoraConfig({}, env)).toBeNull();
  });

  it("省略 webUrl 时从 api 根推导站点根", () => {
    const config = resolveWeKnoraConfig(
      { knowledgeBaseUrl: "https://kb.example.com/api/v1" },
      env,
    );
    expect(config).toEqual({
      baseUrl: "https://kb.example.com/api/v1",
      webUrl: "https://kb.example.com",
      adminEmail: "admin@example.com",
      adminPassword: "secret",
    });
  });

  it("显式 webUrl 优先于推导值", () => {
    const config = resolveWeKnoraConfig(
      {
        knowledgeBaseUrl: "https://api.example.com/api/v1",
        knowledgeWebUrl: "https://ui.example.com",
      },
      env,
    );
    expect(config?.webUrl).toBe("https://ui.example.com");
  });

  it("去掉尾部斜杠，避免拼出双斜杠 URL", () => {
    const config = resolveWeKnoraConfig(
      { knowledgeBaseUrl: "https://kb.example.com/api/v1/" },
      env,
    );
    expect(config?.baseUrl).toBe("https://kb.example.com/api/v1");
  });

  it("缺少管理员凭据时仍返回配置（由 auth 层报 CONFIG_MISSING）", () => {
    const config = resolveWeKnoraConfig(
      { knowledgeBaseUrl: "https://kb.example.com/api/v1" },
      {} as NodeJS.ProcessEnv,
    );
    expect(config?.adminEmail).toBe("");
    expect(config?.adminPassword).toBe("");
  });
});

describe("parseJwtClaims", () => {
  /** 造一个只含 payload 的假 JWT（签名段任意）。 */
  const fakeJwt = (claims: Record<string, unknown>): string =>
    [
      Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
      Buffer.from(JSON.stringify(claims)).toString("base64url"),
      "signature-not-verified",
    ].join(".");

  it("解出 exp 与 tenant_id（WeKnora 实测的真实结构）", () => {
    const claims = parseJwtClaims(
      fakeJwt({
        email: "u@reactor.local",
        exp: 1795838593,
        iat: 1795752193,
        tenant_id: 10005,
        type: "access",
        user_id: "cd07edc1-d77b-492f-a51e-43420ce68749",
      }),
    );
    expect(claims.exp).toBe(1795838593);
    expect(claims.tenantId).toBe(10005);
  });

  it("非 JWT 结构返回空值，不抛错", () => {
    expect(parseJwtClaims("not-a-jwt")).toEqual({ exp: null, tenantId: null });
    expect(parseJwtClaims("")).toEqual({ exp: null, tenantId: null });
    expect(parseJwtClaims("a.b")).toEqual({ exp: null, tenantId: null });
  });

  it("payload 不是合法 JSON 时返回空值", () => {
    const broken = ["header", Buffer.from("not json").toString("base64url"), "sig"].join(".");
    expect(parseJwtClaims(broken)).toEqual({ exp: null, tenantId: null });
  });

  it("缺少 exp 或 tenant_id 时对应字段为 null", () => {
    expect(parseJwtClaims(fakeJwt({ user_id: "x" }))).toEqual({ exp: null, tenantId: null });
    expect(parseJwtClaims(fakeJwt({ exp: 123 }))).toEqual({ exp: 123, tenantId: null });
  });

  it("类型不对的 exp/tenant_id 被丢弃而不是透传", () => {
    expect(parseJwtClaims(fakeJwt({ exp: "1795838593", tenant_id: "10005" }))).toEqual({
      exp: null,
      tenantId: null,
    });
  });
});
