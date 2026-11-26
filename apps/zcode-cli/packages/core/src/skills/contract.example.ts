/**
 * skill-live-catalog 标准调用示例：用实时目录快照与有效历史收集本次要追加的列表行。
 */
import { collectSkillsListingAttachment } from "./listing.js";
import type { SkillLoadOutcome } from "@zcode/contracts";
import type { RuntimeMessageEntry } from "../agent/message-history.js";

export function exampleSkillsListing(
  outcome: SkillLoadOutcome,
  entries: readonly RuntimeMessageEntry[],
) {
  // 只读取内存快照与历史 metadata；没有新行时返回 undefined。
  return collectSkillsListingAttachment({
    outcome,
    entries,
    tools: [{ name: "Skill" }],
  });
}
