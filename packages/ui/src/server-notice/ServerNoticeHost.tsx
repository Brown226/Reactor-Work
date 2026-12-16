import type { IServiceAccessor } from "@zcode/services";
import { ServerNoticeSurface } from "@/server-notice/ServerNoticeSurface.js";
import { useServerNotices } from "@/server-notice/useServerNotices.js";

/**
 * 挂载点：把“拉取服务端公告”和“渲染公告”放在同一个根级组件里，
 * Root 只需要声明一次，不用关心内部是轮询还是推送。
 */
export function ServerNoticeHost({
  service,
  isDesktop,
}: {
  service: IServiceAccessor["reactorServerService"] | undefined;
  isDesktop: boolean;
}) {
  const { acknowledge } = useServerNotices({
    service,
    platform: isDesktop ? "desktop" : "web",
  });
  return <ServerNoticeSurface onAcknowledge={acknowledge} />;
}