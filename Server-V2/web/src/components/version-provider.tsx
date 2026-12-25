import { useEffect, useState, type ReactNode } from "react"

import { api } from "@/lib/api"
import {
  isNewerVersion,
  secureUpgradeURL,
  VersionContext,
  type Release,
} from "@/lib/version-context"

// 服务端版本接口不可用时仍展示一个可读版本，避免「关于」卡片显示空破折号。
const FALLBACK_CURRENT_VERSION = "1.5.12"

export function VersionProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<string | null>(FALLBACK_CURRENT_VERSION)
  const [release, setRelease] = useState<Release | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void api<{ version: string }>("/api/admin/v1/version", {
      signal: controller.signal,
    })
      .then((value) => {
        if (!controller.signal.aborted) setCurrent(value.version)
      })
      .catch(() => {})
    void api<Release>("/api/admin/v1/version/release", {
      signal: controller.signal,
    })
      .then((value) => {
        if (!controller.signal.aborted) setRelease(value)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  const upgradeURL =
    current && release?.version && isNewerVersion(release.version, current)
      ? secureUpgradeURL(release.upgrade_url)
      : null

  return (
    <VersionContext.Provider value={{ current, release, upgradeURL }}>
      {children}
    </VersionContext.Provider>
  )
}
