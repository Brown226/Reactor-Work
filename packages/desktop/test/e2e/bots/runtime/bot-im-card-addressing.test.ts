import { parseBotCommand } from "../../../../../services/src/bots/commandParser.js";

/**
 * BOT-E2E-CARD-01：IM 群卡片显式寻址（上游 0.3.10 #1118）。
 *
 * 真实问题：群聊里可能同时有多个成员各自等卡片，只按「最新一张卡」隐式匹配
 * 会把答案交给错的成员。这里锁定 `!card <code> <答案>` 的解析契约——
 * 编号必须是大写 V+数字、答案可以是空（由服务端拒绝）、非法编号不冒充答案。
 */
describe("BOT-E2E-CARD-01 IM group card addressing", () => {
  it("parses `!card V1 allow` into an addressed answer", () => {
    expect(parseBotCommand("!card V1 allow")).toEqual({
      type: "card.answer",
      code: "V1",
      value: "allow",
    });
  });

  it("keeps multi-word answers whole", () => {
    expect(parseBotCommand("!card V12 用第二个方案，但保留回滚")).toEqual({
      type: "card.answer",
      code: "V12",
      value: "用第二个方案，但保留回滚",
    });
  });

  it("normalizes a lowercase code to upper case", () => {
    expect(parseBotCommand("!card v7 yes")).toEqual({
      type: "card.answer",
      code: "V7",
      value: "yes",
    });
  });

  it("accepts a bare code and leaves the answer empty for the service to refuse", () => {
    expect(parseBotCommand("!card V3")).toEqual({
      type: "card.answer",
      code: "V3",
      value: "",
    });
  });

  it("does not treat a non-V code as an answer", () => {
    // `!card X1 ...` 不是有效编号：必须落回 unknown，不能当成「最新一张卡」的答案。
    expect(parseBotCommand("!card X1 allow").type).toBe("unknown");
    expect(parseBotCommand("!card 1 allow").type).toBe("unknown");
    expect(parseBotCommand("!card V0 allow").type).toBe("unknown");
  });

  it("leaves ordinary text alone", () => {
    // 没有前缀的 `card` 是普通消息。
    expect(parseBotCommand("card V1 allow").type).toBe("message");
    // `!` 只承载 card：别的 `!foo` 落回普通消息，不冒充命令。
    expect(parseBotCommand("!cards V1 allow").type).toBe("message");
    expect(parseBotCommand("!stop").type).toBe("message");
  });

  it("still routes the existing elicitation forms", () => {
    // 新分支不能吃掉原有命令。
    expect(parseBotCommand("/answer yes")).toEqual({
      type: "elicitation.respond",
      value: "yes",
    });
    expect(parseBotCommand("/elicitation submit")).toEqual({
      type: "elicitation.submit",
    });
  });
});
