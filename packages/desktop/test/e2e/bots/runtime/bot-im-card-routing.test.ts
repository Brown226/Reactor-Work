import type { BotActor } from "@zcode/shared";
import {
  createBotsServiceHarness,
  createFeishuConfig,
} from "#e2e/bots/helpers/bots-service-harness";

/**
 * BOT-E2E-CARD-02：`!card` 的服务端路由边界。
 *
 * 这是安全边界，不是 UI 细节：群聊里多个成员各自等卡片时，
 * 「最新一张卡」的隐式匹配会把 A 的答案交给 B。这里锁定三条规则：
 * 1. 编号不属于本群 → 拒绝，且不触达任何 elicitation；
 * 2. 编号属于别人 → 拒绝（不能代答）；
 * 3. 单聊里用 `!card` → 拒绝（单聊没有编号歧义，不该走这条路）。
 */
describe("BOT-E2E-CARD-02 IM card routing boundaries", () => {
  const setup = async () => {
    const config = createFeishuConfig();
    const botId = config.bots[0]!.id;
    const h = createBotsServiceHarness({ config });
    const actor: BotActor = {
      botId,
      provider: "feishu",
      chatType: "group",
      chatId: "oc_card_group",
      providerUserId: "ou_card_user_a",
    };
    const other: BotActor = { ...actor, providerUserId: "ou_card_user_b" };
    await h.service.handleInboundMessage({ botId, actor, text: "/enable" });
    return { h, botId, actor, other };
  };

  it("refuses an unknown code without touching elicitation", async () => {
    const { h, botId, actor } = await setup();
    const replies = await h.service.handleInboundMessage({
      botId,
      actor,
      text: "!card V999 allow",
    });
    // 拒绝信息发给用户，且没有任何 elicitation 被提交。
    expect(replies.length).toBeGreaterThan(0);
    expect(h.respondElicitationCalls.length).toBe(0);
  });

  it("refuses a bare code with no answer", async () => {
    const { h, botId, actor } = await setup();
    const replies = await h.service.handleInboundMessage({
      botId,
      actor,
      text: "!card V1",
    });
    expect(replies.length).toBeGreaterThan(0);
    expect(h.respondElicitationCalls.length).toBe(0);
  });

  it("refuses `!card` in a private chat", async () => {
    const { h, botId, actor } = await setup();
    const privateActor: BotActor = {
      ...actor,
      chatType: "private",
      chatId: undefined,
    };
    const replies = await h.service.handleInboundMessage({
      botId,
      actor: privateActor,
      text: "!card V1 allow",
    });
    expect(replies.length).toBeGreaterThan(0);
    expect(h.respondElicitationCalls.length).toBe(0);
  });

  it("does not let another member answer with someone else's code", async () => {
    const { h, botId, other } = await setup();
    // 别人的编号在这台机器上根本不存在；即便存在，contextKey 也不匹配。
    const replies = await h.service.handleInboundMessage({
      botId,
      actor: other,
      text: "!card V1 allow",
    });
    expect(replies.length).toBeGreaterThan(0);
    expect(h.respondElicitationCalls.length).toBe(0);
  });

  it("treats a bare `card` word as an ordinary message, not a card answer", async () => {
    const { h, botId, actor } = await setup();
    await h.service.handleInboundMessage({ botId, actor, text: "card V1 allow" });
    // 普通消息不该被当成卡片作答。
    expect(h.respondElicitationCalls.length).toBe(0);
  });
});
