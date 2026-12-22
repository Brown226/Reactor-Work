// 网页端轻办公界面减法的端侧隔离回归（docs/specs/2026-12-22-web-office-focus-mode.md）。
// 运行：npx tsx --test packages/ui/test/webOfficeFocusGuard.test.ts
// 为什么值得钉：轻办公 UI 复用桌面共享组件，若误伤桌面账号或手机远控，
// 会静默删掉终端、项目树或设置分区。桌面端/手机远控必须恒 false。
import assert from "node:assert/strict";
import test from "node:test";
import { resolveWebOfficeFocused } from "../src/project-sidebar/contract.ts";
import { createSettingsPageConfig } from "../src/settings/settingsPageConfig.ts";

test("轻办公判据：只有普通网页 + 非远控 + 非研发账号为 true", () => {
  const base = {
    webSessionAuth: true,
    canOpenLocalFiles: false as boolean | undefined,
    isWebRemoteControl: false,
    developmentAllowed: false as boolean | null,
  };
  assert.equal(resolveWebOfficeFocused(base), true);
  // 策略未就绪（null）fail-closed，仍按办公账号处理
  assert.equal(resolveWebOfficeFocused({ ...base, developmentAllowed: null }), true);
  // 网页端研发/管理员（developmentAllowed=true）保持完整界面
  assert.equal(resolveWebOfficeFocused({ ...base, developmentAllowed: true }), false);
});

test("轻办公判据：桌面端与手机远控恒 false（即使账号为办公账号）", () => {
  const desktopOffice = {
    webSessionAuth: false,
    canOpenLocalFiles: true,
    isWebRemoteControl: false,
    developmentAllowed: false,
  };
  assert.equal(resolveWebOfficeFocused(desktopOffice), false);
  // 桌面本地未登录态 developmentAllowed=true 同样 false
  assert.equal(
    resolveWebOfficeFocused({ ...desktopOffice, developmentAllowed: true }),
    false,
  );
  assert.equal(
    resolveWebOfficeFocused({
      webSessionAuth: true,
      canOpenLocalFiles: false,
      isWebRemoteControl: true,
      developmentAllowed: false,
    }),
    false,
  );
});

test("轻办公设置白名单：仅保留 7 个办公分区，隐藏分区自动回退 general", () => {
  const normal = createSettingsPageConfig();
  const focused = createSettingsPageConfig({ webOfficeFocused: true });
  const ids = focused.settingsSections.map((section) => section.id).sort();
  // knowledge 分区受仓库原有 stageAtLeast("1.7") 门控（默认 1.5 阶段未开放），不在此绕过
  const expected = ["account", "appearance", "general", "memory", "personalization", "usage"];
  if (normal.settingsSections.some((s) => s.id === "knowledge")) expected.push("knowledge");
  assert.deepEqual(ids, expected.sort());
  // 默认（桌面端）配置完全不受 webOfficeFocused 默认值影响
  assert.ok(normal.settingsSections.length > focused.settingsSections.length);
  assert.ok(normal.settingsSections.some((s) => s.id === "mcp"));
  assert.ok(!focused.settingsSections.some((s) => s.id === "mcp"));
  assert.ok(focused.settingsSectionGroups.every((g) => g.sections.length > 0));
});
