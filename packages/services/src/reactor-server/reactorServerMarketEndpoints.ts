/**
 * 企业服务端客户端的 M2 市场出口：技能详情（`GET /me/skills/:name`）。
 *
 * 为什么单独成文件：与 `reactorServerP4Endpoints.ts` 同款惯例——`reactorServerClient.ts`
 * 受 `max-lines` 约束，把新出口搬出来既不改变「唯一出网通道」的所有权（`request` 由
 * 调用方注入，这里不 new 客户端、不持状态），也让详情出口可读。
 * 形状归一化全部走 shared 契约（server-skills-market-types.ts），不在这里手写第二份 shape。
 *
 * Reactor：技能套件（`/me/bundles*`）已下线——技能与套件合并为统一的「技能」，
 * 打包分发由技能的 pack 包形态承担（见 Server-V2 REACTOR-PATCHES #45）。
 */
import { normalizeServerSkillDetail, type ServerSkillDetail } from "@zcode/shared";

/** `createReactorServerClient` 内部的请求器签名（与 P4 出口共用同一闭包）。 */
export interface ReactorServerRequester {
  <T>(
    url: string,
    init: { method: string; body?: unknown; accessToken?: string; apiKey?: string },
  ): Promise<{ data: T; renewedAccessToken?: string }>;
}

export function createReactorServerMarketEndpoints(request: ReactorServerRequester) {
  return {
    /**
     * 技能详情（M2 #2）：目录条目 + SKILL.md 正文 + allowedTools + 附件清单（仅元信息）。
     * 404（技能不存在/不可见）由 request 抛 ReactorServerHttpError。
     */
    async skillDetail(
      serverUrl: string,
      accessToken: string,
      name: string,
    ): Promise<ServerSkillDetail> {
      const { data } = await request<unknown>(
        `${serverUrl}/me/skills/${encodeURIComponent(name)}`,
        { method: "GET", accessToken },
      );
      return normalizeServerSkillDetail(data);
    },
  };
}
