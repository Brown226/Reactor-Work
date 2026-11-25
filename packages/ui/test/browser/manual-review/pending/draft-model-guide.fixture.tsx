import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ModelConfigSelect, type ModelConfigSelectGuide } from "@/ModelConfigSelect.js";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { ZCodeIntlProvider } from "@/i18n/IntlProvider.js";
import "@/styles.css";

const params = new URLSearchParams(location.search);
document.documentElement.className = `theme-zai-${params.get("theme") ?? "light"}`;
const groups = [
  {
    key: "a",
    label: "Provider A",
    items: [
      { key: "one", value: "one", name: "Model One" },
      { key: "two", value: "two", name: "Model Two" },
    ],
  },
];
const SHORT_MESSAGE = "Draft model switched by the server rule.";
const LONG_MESSAGE = `Draft model switched: ${"the new rule keeps this draft on the latest model. ".repeat(6)}`.trim();

function Fixture() {
  const [model, setModel] = useState("one");
  const [guide, setGuide] = useState<ModelConfigSelectGuide | null>(null);
  const [shown, setShown] = useState(0);
  const [dismissed, setDismissed] = useState(0);
  useEffect(() => {
    setGuide({
      message: params.get("long") ? LONG_MESSAGE : SHORT_MESSAGE,
      dismissLabel: "Dismiss",
      onShown: () => setShown((value) => value + 1),
      onDismiss: () => {
        setDismissed((value) => value + 1);
        setGuide(null);
      },
    });
  }, []);
  return (
    <main className="h-screen bg-background text-foreground">
      <div
        data-testid="composer"
        className="absolute inset-x-0 bottom-0 flex items-center justify-end rounded-t-2xl bg-background p-2"
      >
        <ModelConfigSelect
          modelGroups={groups}
          normalizedValue={model}
          triggerLabel={groups[0]!.items.find((item) => item.value === model)!.name}
          showManageModelsAction={false}
          lockReasonMessage="Unavailable"
          isItemLocked={() => false}
          onValueChange={setModel}
          tooltipTitle="Select model"
          guide={guide}
          composerOptions={{
            providerLabel: "Provider",
            modelsLabel: "Models",
            effortLabel: "Effort",
            selectModelLabel: "Select model",
            levels: [
              { value: "low", label: "Low" },
              { value: "high", label: "High" },
            ],
            value: "high",
            onValueChange: () => {},
          }}
        />
      </div>
      <output data-testid="guide-shown">{shown}</output>
      <output data-testid="guide-dismissed">{dismissed}</output>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <ZCodeIntlProvider initialLocale="en-US">
    <TooltipProvider>
      <Fixture />
    </TooltipProvider>
  </ZCodeIntlProvider>,
);
