import { createRoot } from "react-dom/client";
import { useStore } from "zustand";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { AppearanceSectionContent } from "@/settingsCodePreview.js";
import { createZCodeStore } from "@/store/index.js";
import { StoreContext } from "@/store/StoreProvider.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import type { IPlatformService } from "@zcode/shared";
import type { Theme } from "@/useTheme.js";
import "@/styles.css";

const query = new URLSearchParams(location.search);
const platform = query.get("platform");
document.documentElement.classList.toggle("platform-mac-desktop", platform === "mac");
const channel = new BroadcastChannel("font-smoothing-test");
const windowWithProbe = window as Window & {
  sent: number;
  store: ReturnType<typeof createZCodeStore>;
};
windowWithProbe.sent = 0;
const store = createZCodeStore({
  send(message) {
    windowWithProbe.sent++;
    channel.postMessage(message);
  },
  onMessage(callback) {
    channel.onmessage = (event) => callback(event.data);
    return () => {
      channel.onmessage = null;
    };
  },
});
store.getState().setTheme(`zai-${query.get("theme")}` as Theme);
windowWithProbe.store = store;

function Fixture() {
  const state = useStore(store);
  return (
    <PlatformProvider
      platform={{ canSelectFilePath: false } as unknown as IPlatformService}
    >
      <StoreContext.Provider value={store}>
      <ZCodeIntlProvider initialLocale={query.get("locale") ?? "zh-CN"}>
      <main className="bg-background text-foreground p-4" style={{ height: "100vh", overflow: "auto" }}>
        <AppearanceSectionContent
          isMacDesktop={platform === "mac"}
          fontSmoothingEnabled={state.fontSmoothingEnabled}
          setFontSmoothingEnabled={state.setFontSmoothingEnabled}
          theme={state.theme}
          setTheme={state.setTheme}
          uiFontSizePx={state.uiFontSizePx}
          setUiFontSizePx={state.setUiFontSizePx}
          codePreviewSettings={state.codePreviewSettings}
          setCodePreviewSettings={state.setCodePreviewSettings}
        />
      </main>
      </ZCodeIntlProvider>
      </StoreContext.Provider>
    </PlatformProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
