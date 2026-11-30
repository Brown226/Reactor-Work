/**
 * [Reactor 本地定制] DS-Bot 通知桥适配层。
 *
 * 上游 vendor/ds-bot-client/notifications.js 通过 `window.dsBotApp` 读四个桥方法
 * （notify / setBadge / onOpenSession / notifyStatus）。Reactor 不能注入完整的
 * `window.dsBotApp`：同一全局还被 settings.js（dataLocation()）、sidebar.js（ready()）、
 * index.js（updates/browser/computer）无条件读取，塞残缺对象会让设置页抛错。
 *
 * 因此改用专用键 `window.__reactorNotifyBridge`，只承载通知契约，并在此映射到
 * Reactor 真正的底层能力 `IPlatformService`：
 *   - showTaskNotification → 桌面走原生通知，Web 桩走浏览器 Notification API；
 *   - syncWindowUnreadCount → Dock / 任务栏徽标（Web 桩 no-op）；
 *   - onTaskNotificationClick → 点击通知回到对应会话（Web 桩 no-op）。
 *
 * 是否发通知、发给谁由 notify.js 的 notifyKind + ds-bot:notify 偏好决定；本层只负责
 * 「能不能发 / 怎么发 / 点击回到哪个会话」，不重复实现通知策略。
 */
import type { IPlatformService, TaskNotificationPayload } from "@zcode/shared";

/** vendor 传给桥的通知负载（notifications.js 的 shellNotify）。 */
interface NotifyNotice {
  sessionId?: string;
  title?: string;
  body?: string;
  kind?: "reply" | "question";
}

interface ReactorNotifyBridge {
  notify: (notice: NotifyNotice) => void;
  setBadge: (count: number) => void;
  onOpenSession: (handler: (sessionId: string) => void) => void;
  notifyStatus: () => string | Promise<string>;
}

declare global {
  interface Window {
    __reactorNotifyBridge?: ReactorNotifyBridge;
  }
}

let platform: IPlatformService | null = null;
let openSessionHandler: ((sessionId: string) => void) | null = null;
let clickDisposer: (() => void) | null = null;

/** 把 kind 映射成 TaskNotificationPayload.status；reply 一律视为一次完成回执。 */
function statusOf(kind: NotifyNotice["kind"]): TaskNotificationPayload["status"] {
  return kind === "question" ? "permission_request" : "completed";
}

const bridge: ReactorNotifyBridge = {
  notify(notice) {
    if (!platform || !notice?.sessionId) return;
    try {
      platform.showTaskNotification({
        taskId: notice.sessionId,
        status: statusOf(notice.kind),
        // [本地定制] 系统通知的默认标题面向用户，用本产品名而不是上游品牌名。
        title: notice.title || "Reactor Bot",
        body: notice.body || "",
      });
    } catch {
      // 通知失败不能打断 Bot 视图；Web 桩在无权限时本来就是静默 no-op。
    }
  },
  setBadge(count) {
    if (!platform) return;
    try {
      platform.syncWindowUnreadCount(count);
    } catch {
      // 徽标同步失败同样不打断主流程。
    }
  },
  onOpenSession(handler) {
    openSessionHandler = handler;
    // 订阅只建立一次；平台变化时由 bindNotifyPlatform 重建。
    if (!clickDisposer && platform) {
      clickDisposer = platform.onTaskNotificationClick((taskId) => {
        openSessionHandler?.(taskId);
      });
    }
  },
  notifyStatus() {
    // 桌面 renderer 的 Notification.permission 默认为 granted；Web 桩里读真实浏览器权限，
    // NotificationsRow 据此在权限被拒时给出「未读标记仍可用」的提示。
    if (typeof Notification !== "undefined") return Notification.permission;
    return "granted";
  },
};

// 模块加载即挂载专用桥；vendor 的组件 effect 在首次渲染时就能读到它。
if (typeof window !== "undefined") {
  window.__reactorNotifyBridge = bridge;
}

/**
 * 注入当前平台。可重复调用（幂等）：平台变化时先退订旧的点击回调，再重建订阅，
 * 避免桌面 / Web 切换或严格模式重挂载后留下失效监听。
 */
export function bindNotifyPlatform(next: IPlatformService | null): void {
  platform = next;
  clickDisposer?.();
  clickDisposer = null;
  if (platform && openSessionHandler) {
    clickDisposer = platform.onTaskNotificationClick((taskId) => {
      openSessionHandler?.(taskId);
    });
  }
}
