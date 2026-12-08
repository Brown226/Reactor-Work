import finderIcon from "@/onboarding/assets/finder.png";
import terminalIcon from "@/onboarding/assets/terminal.png";
import type { DraftSuggestedPromptItem } from "@/v4/draftSuggestedPromptItems.js";

type RecommendedPrompt = DraftSuggestedPromptItem & {
  category: "development" | "office" | "utility";
};

export const officeSuggestedPrompts: RecommendedPrompt[] = [
  {
    id: "official-2",
    category: "development",
    iconUrl: "https://cdn-zcode.z.ai/zcode/official-plugin/assets/mimosa/icon.png",
    label: {
      cn: "帮我扫描这个项目的安全隐患，优先修复高风险问题",
      en: "Scan this project for security issues and prioritize high-risk fixes.",
    },
    prompt: {
      cn: "帮我扫描这个项目的安全隐患，优先修复高风险问题",
      en: "Scan this project for security issues and prioritize high-risk fixes.",
    },
    plugin: {
      stableId: "mimosa@zcode-plugins-official",
      label: {
        cn: "代码安全防护",
        en: "mimosa",
      },
    },
  },
  {
    id: "official-4",
    category: "development",
    iconUrl: "https://cdn-zcode.z.ai/zcode/official-plugin/assets/video2code/icon.png",
    label: {
      cn: "把我提供的网页录屏还原成一个可交互的页面",
      en: "Recreate my website recording as an interactive page.",
    },
    prompt: {
      cn: "把我提供的网页录屏还原成一个可交互的页面",
      en: "Recreate my website recording as an interactive page.",
    },
    plugin: {
      stableId: "video2code@zcode-plugins-official",
      label: {
        cn: "Video2Code",
        en: "video2code",
      },
    },
  },
  {
    id: "official-5",
    category: "development",
    iconUrl: "https://cdn-zcode.z.ai/zcode/official-plugin/assets/browser-use/icon.png",
    label: {
      cn: "帮我检查本地网页，找出布局和交互上的问题",
      en: "Check my local website for layout and interaction issues.",
    },
    prompt: {
      cn: "帮我检查本地网页，找出布局和交互上的问题",
      en: "Check my local website for layout and interaction issues.",
    },
    plugin: {
      stableId: "browser-use@zcode-plugins-official",
      label: {
        cn: "浏览器操作",
        en: "browser-use",
      },
    },
  },
  {
    id: "official-9",
    category: "office",
    iconUrl: "https://cdn-zcode.z.ai/zcode/official-plugin/assets/document-skills/icon.png",
    label: {
      cn: "把我的笔记整理成一份排版清晰的 Word 文档",
      en: "Turn my notes into a clearly formatted Word document.",
    },
    prompt: {
      cn: "把我的笔记整理成一份排版清晰的 Word 文档",
      en: "Turn my notes into a clearly formatted Word document.",
    },
    plugin: {
      stableId: "documents@zcode-plugins-official",
      label: {
        cn: "Word文档",
        en: "documents",
      },
    },
  },
  {
    id: "official-10",
    category: "office",
    iconUrl: "https://cdn-zcode.z.ai/zcode/official-plugin/assets/document-skills/icon.png",
    label: {
      cn: "分析这份 Excel，找出关键趋势并生成图表",
      en: "Analyze this Excel file, identify key trends and create charts.",
    },
    prompt: {
      cn: "分析这份 Excel，找出关键趋势并生成图表",
      en: "Analyze this Excel file, identify key trends and create charts.",
    },
    plugin: {
      stableId: "spreadsheets@zcode-plugins-official",
      label: {
        cn: "电子表格",
        en: "spreadsheets",
      },
    },
  },
  {
    id: "official-15",
    category: "utility",
    iconUrl: "https://cdn-zcode.z.ai/zcode/official-plugin/assets/skill-creator/icon.png",
    label: {
      cn: "把我经常重复的工作流程做成一个可复用的技能",
      en: "Turn my recurring workflow into a reusable skill.",
    },
    prompt: {
      cn: "把我经常重复的工作流程做成一个可复用的技能",
      en: "Turn my recurring workflow into a reusable skill.",
    },
    plugin: {
      stableId: "skill-creator@zcode-plugins-official",
      label: {
        cn: "技能创建器",
        en: "skill-creator",
      },
    },
  },
  {
    id: "official-16",
    category: "utility",
    iconUrl: "https://cdn-zcode.z.ai/zcode/official-plugin/assets/zcode-guide/icon.png",
    label: {
      cn: "帮我检查当前的 ZCode 配置，看看有哪些可以调整",
      en: "Review my ZCode configuration and suggest useful adjustments.",
    },
    prompt: {
      cn: "帮我检查当前的 ZCode 配置，看看有哪些可以调整",
      en: "Review my ZCode configuration and suggest useful adjustments.",
    },
    plugin: {
      stableId: "zcode-guide@zcode-plugins-official",
      label: {
        cn: "ZCode 使用指南",
        en: "zcode-guide",
      },
    },
  },
];

export function getRecommendedPromptPool(
  isOfficeMode: boolean,
  occupation?: string | null,
): DraftSuggestedPromptItem[] {
  const preferred = occupation === "finance" ? "office" : isOfficeMode ? "office" : "development";
  return [
    ...officeSuggestedPrompts.filter((item) => item.category === preferred),
    ...officeSuggestedPrompts.filter((item) => item.category !== preferred),
  ];
}

export const defaultSuggestedPrompts: DraftSuggestedPromptItem[] = [
  {
    id: "office-organize",
    iconUrl: finderIcon,
    label: {
      cn: "帮我看看我现在电脑上什么文件占用了主要空间？",
      en: "Help me see which files are taking up the most space on my computer.",
    },
    prompt: {
      cn: "帮我看看我现在电脑上什么文件占用了主要空间？",
      en: "Help me see which files are taking up the most space on my computer.",
    },
  },
  {
    id: "office-clean",
    iconUrl: terminalIcon,
    label: {
      cn: "帮我使用 Mole CLI 清理下电脑的冗余文件",
      en: "Use Mole CLI to clean redundant files on my computer.",
    },
    prompt: {
      cn: "帮我使用 Mole CLI 清理下电脑的冗余文件",
      en: "Use Mole CLI to clean redundant files on my computer.",
    },
  },
];
