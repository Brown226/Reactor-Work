/**
 * [本地定制] Bot 视图的侧栏开关桥。
 *
 * 背景：Bot 主视图下 Reactor 自己的侧栏是强制收起的
 * （`WorkspaceShellLayout` 的 `isSidebarPanelVisible = isSidebarVisible && !isBotMainView`），
 * 于是窗口左上角那个「切换侧边栏」按钮点下去只是翻转了一个**不生效**的布尔值，
 * 界面上毫无反应——用户会认为按钮坏了。
 *
 * 这里把 Bot 自己侧栏的开关（`actions.toggleLeftHidden`）注册出来，供 Reactor 外壳在
 * Bot 视图下转发。本模块不持有业务状态：注册方是 `shell/team.js`，调用方是外壳，
 * 两者生命周期独立，所以注册/注销都按「只清自己」的语义做。
 */

type Toggle = () => void;

let registered: Toggle | null = null;

/** 注册 Bot 侧栏开关；返回注销函数（只注销自己注册的那一个）。 */
export function registerBotSidebarToggle(toggle: Toggle | null): () => void {
  if (!toggle) {
    registered = null;
    return () => {};
  }
  registered = toggle;
  return () => {
    if (registered === toggle) registered = null;
  };
}

/** 当前是否有可用的 Bot 侧栏开关（没有就是 Bot 视图尚未挂载）。 */
export function hasBotSidebarToggle(): boolean {
  return registered !== null;
}

/** 转发一次开关；返回是否真的转发成功，便于外壳在无 Bot 时保持原行为。 */
export function toggleBotSidebar(): boolean {
  if (!registered) return false;
  registered();
  return true;
}
