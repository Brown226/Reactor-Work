import type { BotCommand } from "@zcode/shared";

function splitCommand(text: string): { name: string; rest: string } | null {
  const trimmed = text.trim();
  // Bugfix：上游 0.3.10 的卡片作答是 `!card <code> <答案>`（感叹号前缀），
  // 早期只认 `/`，导致 `!card` 永远落进 message 分支、卡片答案被当成普通消息。
  // 两种前缀共用同一条解析路径：`!` 只放行 card，其余命令仍只认 `/`。
  const bang = trimmed.startsWith("!");
  if (!trimmed.startsWith("/") && !bang) {
    return null;
  }
  const body = trimmed.slice(1);
  const firstSpace = body.search(/\s/u);
  const name = (firstSpace === -1 ? body : body.slice(0, firstSpace)).toLowerCase();
  // `!` 只承载 card；别的 `!foo` 不冒充命令，交回普通消息。
  if (bang && name !== "card") {
    return null;
  }
  if (firstSpace === -1) {
    return { name, rest: "" };
  }
  return {
    name,
    rest: body.slice(firstSpace + 1).trim(),
  };
}

export function parseBotCommand(text: string): BotCommand {
  const parsed = splitCommand(text);
  if (!parsed) {
    return text.trim() === "0" ? { type: "selection.cancel" } : { type: "message", text };
  }

  const { name, rest } = parsed;
  switch (name) {
    case "leave":
      return { type: "topic.leave" };
    case "history":
      return !rest || rest === "on" || rest === "off"
        ? { type: "group.history", ...(rest ? { enabled: rest === "on" } : {}) }
        : { type: "unknown", name, raw: text };
    case "queue-cancel":
      return rest
        ? { type: "queue.cancel", commandId: rest }
        : { type: "unknown", name, raw: text };
    case "enable":
      return { type: "group.enable" };
    case "disable":
      return { type: "group.disable" };
    case "bind":
      return rest ? { type: "bind", code: rest } : { type: "unknown", name, raw: text };
    case "help":
    case "帮助":
      return { type: "help" };
    case "cancel":
    case "取消":
      return { type: "selection.cancel" };
    case "status":
    case "状态":
      return { type: "status" };
    case "new":
    case "clear":
    case "新建":
      return { type: "new" };
    case "reconnect":
    case "重连":
      return { type: "reconnect" };
    case "workspace":
    case "project":
    case "项目":
      return rest ? { type: "workspace.set", value: rest } : { type: "workspace.list" };
    case "model":
    case "模型":
      if (!rest) {
        return { type: "model.list" };
      }
      if (rest.startsWith("provider ")) {
        return { type: "model.provider.set", value: rest.slice("provider ".length).trim() };
      }
      if (rest.startsWith("model ")) {
        return { type: "model.set", value: rest.slice("model ".length).trim() };
      }
      return { type: "model.set", value: rest };
    case "mode":
    case "模式":
      return rest ? { type: "mode.set", value: rest } : { type: "mode.list" };
    case "thoughtlevel":
    case "thought_level":
    case "thought-level":
    case "think":
    case "思考":
      return rest ? { type: "thoughtLevel.set", value: rest } : { type: "thoughtLevel.list" };
    case "task":
      return rest ? { type: "task.set", value: rest } : { type: "task.list" };
    case "reply":
    case "回复":
      return rest ? { type: "reply.set", value: rest } : { type: "reply.list" };
    case "stop":
    case "停止":
      return { type: "stop" };
    case "permission":
      return rest
        ? { type: "permission.respond", value: rest }
        : { type: "unknown", name, raw: text };
    case "elicitation":
    case "answer":
    case "回答":
      if (!rest) {
        return { type: "unknown", name, raw: text };
      }
      if (["submit", "done", "完成", "提交"].includes(rest.toLowerCase())) {
        return { type: "elicitation.submit" };
      }
      return { type: "elicitation.respond", value: rest };
    // Bugfix: 上游 0.3.10 (#1118/#2014/#2018/#2031) 让 IM 群里的问题卡/视图卡/表单卡
    // 用 `!card <code> <答案>` 显式寻址。群聊里可能同时有多个成员各自等卡片，
    // 只按「最新一张卡」隐式匹配会把答案交给错的成员。这里把 `!card` 解析成带
    // 卡片编号的显式命令，由 BotsService 校验编号属于当前群且仍然有效。
    case "card": {
      const match = /^(V[1-9]\d*)(?:\s+([\s\S]*))?$/iu.exec(rest);
      if (!match) {
        return { type: "unknown", name, raw: text };
      }
      return {
        type: "card.answer",
        code: match[1]!.toUpperCase(),
        value: (match[2] ?? "").trim(),
      };
    }
    case "approve": {
      const [requestId, optionId] = rest.split(/\s+/u);
      return requestId && optionId
        ? { type: "approve", requestId, optionId }
        : { type: "unknown", name, raw: text };
    }
    case "deny":
      return rest ? { type: "deny", requestId: rest } : { type: "unknown", name, raw: text };
    default:
      return { type: "unknown", name, raw: text };
  }
}
