import { describe, expect, it } from "vitest";
import { OFFICIAL_DESIGN_REQUIRED_SEED_PATHS } from "../../../apps/zcode-cli/packages/bootstrap/src/app/official-plugin-definitions.js";
import { REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS } from "../src/remote/zcodeAgentOfficialPluginAssets.js";

// design 的规则文件与脚本是会话里按需读取/执行的，远端缺一份只会在用到时失败；远端部署前的必需路径
// 因此要覆盖本地 seed 的全部必需路径。server 运行时不依赖 bootstrap，这里机械对照两份清单。
describe("remote official plugin required paths", () => {
  it("design 覆盖本地 seed 的全部必需路径（11 份 references、7 个脚本、hook）", () => {
    const remote = new Set<string>(REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS);
    const missing = OFFICIAL_DESIGN_REQUIRED_SEED_PATHS.map((path) => `design-plugin/${path}`).filter(
      (path) => !remote.has(path),
    );
    expect(missing).toEqual([]);
    const seeds: readonly string[] = OFFICIAL_DESIGN_REQUIRED_SEED_PATHS;
    // 数量随 design 插件升版变化：0.8.0（aabce6ae）把 references 从 7 扩到 11、脚本从 4 扩到 7。
    // 这里断言具体数量是为了在清单被误删时立刻失败，远端清单本身由上面的 missing 覆盖。
    expect(seeds.filter((path) => path.startsWith("skills/design/references/"))).toHaveLength(11);
    expect(seeds.filter((path) => path.startsWith("skills/design/scripts/"))).toHaveLength(7);
  });
});
