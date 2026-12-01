import { useTranslation } from "react-i18next"

import { Marquee } from "@/components/motion/marquee"

/**
 * 登录页右侧滚动的能力胶囊。
 *
 * 面板底色固定为 `bg-neutral-950`（不随主题切换），所以胶囊文字必须写死不透明
 * 浅色。早期版本用 `text-neutral-950/60` 配 `dark:` 变体，浅色主题下等于黑字压
 * 黑底，实测对比度约 1.1:1，几乎不可读。
 *
 * 内容也刻意不写上游模型名（GPT-6 / Claude 之类内网连不到），改成业务场景、
 * 产出格式与真实技能三类，和「企业办公助手」的定位一致。
 */
export function LoginMarquees() {
  const { t } = useTranslation()
  // 未翻译的语言会回退到 fallbackLng；若连回退也没有，t(..., {returnObjects:true})
  // 会返回键名字符串而不是数组，直接 map 会抛错。这里统一收敛成数组。
  const list = (key: string, fallback: string[]): string[] => {
    const value = t(key, { returnObjects: true })
    if (!Array.isArray(value) || value.length === 0) return fallback
    return value.filter((item): item is string => typeof item === "string")
  }
  const rows = [
    {
      id: "scenes",
      items: list("login.marqueeScenes", [
        "起草通知",
        "整理周报",
        "会议纪要",
        "台账汇总",
        "规范查询",
        "报告审查",
      ]),
      direction: "left",
      speed: 32,
    },
    {
      id: "outputs",
      items: list("login.marqueeOutputs", [
        "Word 文档",
        "Excel 表格",
        "PPT 演示",
        "数据图表",
        "检索结论",
      ]),
      direction: "right",
      speed: 38,
    },
    {
      id: "skills",
      items: list("login.marqueeSkills", [
        "docx",
        "xlsx",
        "pptx",
        "pdf",
        "data-analysis",
        "deep-review",
      ]),
      direction: "left",
      speed: 35,
    },
  ] as const

  return (
    <div
      aria-hidden="true"
      dir="ltr"
      className="absolute inset-0 z-10 flex flex-col justify-center gap-8 py-12"
    >
      {rows.map(({ id, items, direction, speed }) => (
        <Marquee
          key={id}
          direction={direction}
          speed={speed}
          pauseOnHover={true}
          fade={true}
          gap="0.75rem"
          className="w-full"
        >
          {items.map((item) => (
            <span
              key={item}
              dir="auto"
              className="inline-flex h-10 items-center rounded-full border border-white/10 bg-white/10 px-4 text-sm font-medium whitespace-nowrap text-neutral-50/85 backdrop-blur-sm"
            >
              {item}
            </span>
          ))}
        </Marquee>
      ))}
    </div>
  )
}
