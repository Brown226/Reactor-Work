import { createRoot } from "react-dom/client";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { KnowledgeSettingsSection } from "@/settings/KnowledgeSettingsSection.js";
import type { IPlatformService } from "@zcode/shared";
import "@/styles.css";

const params = new URLSearchParams(location.search);
document.documentElement.className =
  params.get("theme") === "light" ? "light theme-zai-light" : "dark theme-zai-dark";
const platform = {
  getLocalKnowledgeGatewayAuth: async () => ({
    url: "http://127.0.0.1:4319",
    token: "integration-token",
  }),
} as IPlatformService;

function Fixture() {
  return (
    <ZCodeIntlProvider initialLocale={params.get("locale") === "en-US" ? "en-US" : "zh-CN"}>
      <PlatformProvider platform={platform}>
        <main className="mx-auto min-h-screen w-full max-w-4xl bg-background px-4 py-6 text-foreground lg:px-8">
          <h1 className="mb-6 text-ui-xl font-semibold">Knowledge</h1>
          <KnowledgeSettingsSection isDesktop />
        </main>
      </PlatformProvider>
    </ZCodeIntlProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
