/**
 * 发布阶段门控。
 *
 * Reactor 的版本是“功能批次”而不是提交时间线：同一份代码要按 1.5 → 2.1 分批发包，
 * 后续版本的能力在早期版本里必须真的缺失（不注册入口/工具/协议），而不是只隐藏 UI。
 *
 * 取值由构建期常量 `__REACTOR_RELEASE_STAGE__` 注入（Vite / tsup define），
 * 未注入时退回运行环境变量；开发态保持 `latest`，全部能力开放。
 */
export type ReleaseStage =
  | "1.5"
  | "1.6"
  | "1.7"
  | "1.7.5"
  | "1.8"
  | "1.9"
  | "2.0"
  | "2.1"
  | "latest";

const STAGE_ORDER: readonly ReleaseStage[] = [
  "1.5",
  "1.6",
  "1.7",
  "1.7.5",
  "1.8",
  "1.9",
  "2.0",
  "2.1",
  "latest",
];

declare const __REACTOR_RELEASE_STAGE__: string | undefined;

function normalizeStage(value: string | undefined): ReleaseStage {
  const stage = value?.trim().toLowerCase();
  return (STAGE_ORDER as readonly string[]).includes(stage ?? "")
    ? (stage as ReleaseStage)
    : "latest";
}

function readBuildStage(): ReleaseStage {
  if (typeof __REACTOR_RELEASE_STAGE__ === "string")
    return normalizeStage(__REACTOR_RELEASE_STAGE__);
  if (typeof process !== "undefined" && process.env?.["REACTOR_RELEASE_STAGE"]) {
    return normalizeStage(process.env["REACTOR_RELEASE_STAGE"]);
  }
  return "latest";
}

export const RELEASE_STAGE: ReleaseStage = readBuildStage();

/** 当前构建是否已达到某个发布阶段；`latest`（开发态）视为全部满足。 */
export function stageAtLeast(min: ReleaseStage): boolean {
  if (RELEASE_STAGE === "latest") return true;
  return STAGE_ORDER.indexOf(RELEASE_STAGE) >= STAGE_ORDER.indexOf(min);
}
