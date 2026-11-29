import {
  TID_V4_DRAFT_INTERFACE_MODE_TOGGLE,
} from "@zcode/shared/test-ids";

import { SegmentedTabs } from "@/components/ui/segmented-tabs.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  DEFAULT_AVAILABLE_INTERFACE_MODES,
} from "@/lib/interfaceMode.js";
import { modeOptionIcons } from "@/onboarding/occupationOptions.js";
import { useZCodeStore } from "@/store/StoreProvider.js";

/**
 * 草稿首页（主面板）的界面模式快捷切换：编程 / 办公。
 *
 * 只是 `store.interfaceMode` 的又一个入口：不保留本地副本，也不新增持久化路径，
 * 与首次引导、快捷键改的是同一份状态（见 docs/已完成/已完成-interface-mode.md）。
 * 图标与 onboarding 的模式选择同源，避免同一模式出现两套标识。
 *
 * 审查档已并入办公档：办公档在推荐池之外固定展示审查类型卡片，
 * 不再有独立的第三档入口。
 *
 * 编程档受服务端受众控制（见 docs/已完成/已完成-编程模式权限-方案-v1.md）：只渲染
 * `availableInterfaceModes` 内的档位。策略未就绪（弹窗期间）时按白名单关闭默认过滤，
 * 与 store 的兜底口径一致；但当前实际档位始终保留在控件里 —— store 在策略未就绪时
 * 特意不动当前档（保护已授权编程的用户），控件若把它藏掉就成了「显示办公、行为编程」。
 */
export function DraftInterfaceModeToggle() {
  const { intl } = useZCodeIntl();
  const interfaceMode = useZCodeStore((state) => state.interfaceMode);
  const setInterfaceMode = useZCodeStore((state) => state.setInterfaceMode);
  const availableInterfaceModes = useZCodeStore((state) => state.availableInterfaceModes);
  const CodingIcon = modeOptionIcons.coding;
  const OfficeIcon = modeOptionIcons.office;

  const allowed = availableInterfaceModes ?? [...DEFAULT_AVAILABLE_INTERFACE_MODES];
  const items = [
    {
      value: "coding" as const,
      label: intl.formatMessage({ id: "settings.interfaceMode.coding" }),
      icon: <CodingIcon aria-hidden="true" />,
    },
    {
      value: "office" as const,
      label: intl.formatMessage({ id: "settings.interfaceMode.office" }),
      icon: <OfficeIcon aria-hidden="true" />,
    },
  ].filter(
    (item) =>
      allowed.includes(item.value) ||
      // 策略未就绪（availableInterfaceModes 为 null）时，兜底白名单可能不含当前档
      //（如已授权编程的用户登出后本地仍存着 coding）。若把当前档从控件里藏掉，
      // 会出现「显示办公、行为编程」的错位：问候语、推荐池都按编程档渲染，
      // 而用户点唯一的「办公」段又因值相同不触发切换，永远回不到真正的办公档。
      // 控件必须如实反映实际档位；策略到达后 store 会原子兜底当前档，这里随之收敛。
      item.value === interfaceMode,
  );

  return (
    <div data-testid={TID_V4_DRAFT_INTERFACE_MODE_TOGGLE}>
      <SegmentedTabs
        // items 已并入当前档，value 直接用实际档位即不会越界（含策略刚到达的极短窗口）。
        value={interfaceMode}
        size="lg"
        ariaLabel={intl.formatMessage({ id: "settings.interfaceMode" })}
        items={items}
        onValueChange={setInterfaceMode}
      />
    </div>
  );
}
