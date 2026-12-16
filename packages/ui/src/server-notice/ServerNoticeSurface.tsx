import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button.js";
import {
  browserGlobalNoticeStore,
  type GlobalNoticeEnvelope,
  type GlobalNoticeStore,
} from "@/global-notice/globalNoticeStore.js";
import { useOptionalZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  SERVER_NOTICE_TYPE,
  readServerNoticePayload,
  resolveServerNoticeText,
  type ServerNoticeLevel,
} from "@/server-notice/serverNotice.js";

const subscribeNoop = () => () => undefined;
const getNullSnapshot = () => null;

/** 级别只用一个 6px 圆点表达：色条和图标会把一条通知变成“警报贴纸”，反而失焦。 */
const LEVEL_DOT: Record<ServerNoticeLevel, string> = {
  info: "bg-sky-500",
  warning: "bg-amber-500",
  critical: "bg-red-500",
};

/**
 * 服务端运营公告的渲染面。
 *
 * 为什么另起一个 Surface：全局通知槽位在侧栏底部，宽度只够一张小卡；而“服务暂停”这类
 * 消息必须一眼看见，所以这里用 fixed 覆盖层自己定位，不改动 SidebarBottomActivity
 * 与 highspeed 分享卡既有的布局契约。两者共享同一个 store，互斥由 store 的 latest 保证。
 */
export function ServerNoticeSurface({
  store = browserGlobalNoticeStore,
  onAcknowledge,
}: {
  store?: GlobalNoticeStore | null;
  /** 已阅回调：由上层负责上报服务端；缺省时退化为仅本地关闭。 */
  onAcknowledge?: (notice: GlobalNoticeEnvelope) => void;
} = {}) {
  const notice = useSyncExternalStore(
    store?.subscribe ?? subscribeNoop,
    store ? () => store.getVisible() : getNullSnapshot,
    getNullSnapshot,
  );
  if (!notice || notice.type !== SERVER_NOTICE_TYPE) return null;
  return (
    <ServerNoticeCard
      notice={notice}
      onAcknowledge={() => {
        if (onAcknowledge) onAcknowledge(notice);
        else store?.dismiss(notice.noticeId);
      }}
    />
  );
}

function ServerNoticeCard({
  notice,
  onAcknowledge,
}: {
  notice: GlobalNoticeEnvelope;
  onAcknowledge: () => void;
}) {
  const intl = useOptionalZCodeIntl();
  const payload = readServerNoticePayload(notice);
  const text = payload ? resolveServerNoticeText(payload, intl?.locale ?? "zh-CN") : null;
  if (!payload || !text) return null;

  const acknowledgeLabel =
    intl?.intl.formatMessage({ id: "serverNotice.understood" }) ?? "我已知晓";

  const content = (
    <div className="flex items-start gap-3">
      <span
        className={`mt-[9px] size-1.5 shrink-0 rounded-full ${LEVEL_DOT[payload.level]}`}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <h2 className="text-[15px] font-semibold leading-6 tracking-tight break-words">
          {text.title}
        </h2>
        {text.body ? (
          <p className="mt-1.5 max-h-[38vh] overflow-y-auto text-[13.5px] leading-[1.7] break-words whitespace-pre-line text-muted-foreground">
            {text.body}
          </p>
        ) : null}
      </div>
    </div>
  );

  const acknowledgeButton = (
    <Button
      type="button"
      variant="secondary"
      onClick={onAcknowledge}
      className="h-8 shrink-0 px-3.5 text-[13px]"
    >
      {acknowledgeLabel}
    </Button>
  );

  if (payload.display === "dialog") {
    return (
      <div
        className="fixed inset-0 z-[80] flex items-center justify-center bg-black/45 p-6"
        role="presentation"
      >
        <div
          role="alertdialog"
          aria-modal="true"
          aria-label={text.title}
          className="w-full max-w-[560px] overflow-hidden rounded-2xl border border-border/70 bg-background shadow-[0_24px_64px_-20px_rgba(0,0,0,0.4)]"
        >
          <div className="px-7 py-6">{content}</div>
          <div className="flex justify-end border-t border-border/60 px-7 py-4">
            {acknowledgeButton}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none fixed inset-x-0 top-12 z-[80] flex justify-center px-4">
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-auto w-full max-w-[720px] rounded-2xl border border-border/70 bg-background/95 shadow-[0_16px_48px_-16px_rgba(0,0,0,0.3)] backdrop-blur"
      >
        <div className="flex items-start gap-4 px-6 py-5">
          <div className="min-w-0 flex-1">{content}</div>
          {acknowledgeButton}
        </div>
      </div>
    </div>
  );
}