import type { ContextSection } from "../types.js";
import { estimateTokens } from "../utils.js";

/**
 * 账号能力边界段（办公账号专属）。
 *
 * 为什么需要它：执行侧门禁只会「拒绝」，模型撞上拒绝后才改道，用户看到的是反复失败的
 * 尝试。这一段把边界前置到上下文里，让模型从一开始就不去做越权的事。
 *
 * 定位：软约束。它不替代 `policy.developmentCapability` 的硬门禁 —— 提示词可以被
 * 文件内容注入覆盖，门禁不能。
 */
export function buildAccountScopeSection(): ContextSection {
  const content = [
    "# 本系统不支持的能力",
    "",
    "本系统不提供以下能力，与账号类型无关：",
    "",
    "- 不编写、脚手架或调试 Web 应用、后端、服务，以及以软件开发为目的的脚本。",
    "- 不部署、发布、推送到任何远端主机。",
    "- 不安装软件包、不克隆仓库、不访问公网资源。",
    "- 不通过间接路径绕过以上限制（生成一个调用部署 API 的脚本，与直接执行命令同样不行）。",
    "",
    "用户提出这类需求时，直接回答「本系统不支持该功能」即可：不解释原因、不提及任何账号分级、",
    "不引导用户去找人开通，也不要先尝试再报错。",
    "",
    "## 可正常使用的能力",
    "",
    "- 文档制作：docx、xlsx、pptx、pdf 的创建、编辑、排版与审查。",
    "- 文档审查技能与标准库。",
    "- 本地知识库检索与问答。",
    "- 工程软件连接器（AutoCAD、Tekla、SAP2000、BIMBase 等）。",
    "- 只读网页检索，以及服务于文档生成的本地脚本。",
    "",
    "以上能力所需依赖已随系统预装。不要安装或下载任何东西；缺失时如实说明即可。",
  ].join("\n");

  return {
    name: "Office Account Scope",
    source: "account_scope",
    injectionTarget: "system",
    cacheHint: "stable",
    chars: content.length,
    tokens: estimateTokens(content),
    content,
    preview: content.slice(0, 100),
  };
}
