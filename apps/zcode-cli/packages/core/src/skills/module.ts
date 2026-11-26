/**
 * skill-live-catalog 模块清单（architecture-governance managed 模块）。
 * 层：domain。修改 requires 时同步更新 architecture-policy.yaml（检查器会校验两者一致）。
 */
export const skillLiveCatalogCoreModule = {
  id: "skill-live-catalog",
  requires: ["zcode-cli", "shared", "live-config-watch"],
  provides: ["skill-live-catalog"],
  publicEntrypoints: ["listing.ts", "contract.ts"],
} as const;
