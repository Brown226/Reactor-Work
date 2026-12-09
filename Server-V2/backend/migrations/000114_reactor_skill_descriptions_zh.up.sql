-- Reactor：技能市场 19 个英文介绍改成中文。
--
-- 技能包 SKILL.md 的 frontmatter 是英文（上游打包口径），但技能市场卡片与
-- 详情弹层展示的是服务端 skills.description。按「市场展示面向使用者」的口径
-- 统一中文，WHERE 同时匹配英文原文，管理员已手工改过的不覆盖。
UPDATE skills SET description = '用 p5.js 创作算法艺术，支持种子随机与交互式参数探索。适用于生成艺术、流场或粒子系统的编程创作。'
WHERE name = 'algorithmic-art' AND description LIKE 'Creating algorithmic art%';

UPDATE skills SET description = '分析文章结构，找出需要配图的位置，按「类型 × 风格」两个维度生成插图。适用于为文章配图、生成配图或添加图片。'
WHERE name = 'baoyu-article-illustrator' AND description LIKE 'Analyzes article structure%';

UPDATE skills SET description = '知识漫画生成器，支持多种画风与语气，可生成带分镜布局的原创教育漫画，并逐格生成画面。适用于知识漫画、教育漫画、传记漫画、教程漫画。'
WHERE name = 'baoyu-comic' AND description LIKE 'Knowledge comic creator%';

UPDATE skills SET description = '把图片压缩为 WebP（默认）或 PNG，自动选择最优工具。适用于压缩图片、优化图片、转换为 webp 或减小图片体积。'
WHERE name = 'baoyu-compress-image' AND description LIKE 'Compresses images%';

UPDATE skills SET description = '将纯文本或 Markdown 排版为规范格式，自动补充 frontmatter、标题、摘要、分级标题、加粗、列表与代码块，输出 {文件名}-formatted.md。'
WHERE name = 'baoyu-format-markdown' AND description LIKE 'Formats plain text%';

UPDATE skills SET description = '专业信息图生成器，内置 20 种版式与 17 种视觉风格，分析内容后推荐版式 × 风格组合并生成可直接发布的信息图。'
WHERE name = 'baoyu-infographic' AND description LIKE 'Generates professional infographics%';

UPDATE skills SET description = '将 Markdown 转换为带样式的 HTML，兼容微信公众号主题，支持代码高亮、数学公式、PlantUML、脚注、提示块与信息图。'
WHERE name = 'baoyu-markdown-to-html' AND description LIKE 'Converts Markdown to styled HTML%';

UPDATE skills SET description = '从内容生成专业幻灯片图片，先生成大纲与风格设定，再逐页生成幻灯片图。'
WHERE name = 'baoyu-slide-deck' AND description LIKE 'Generates professional slide deck images%';

UPDATE skills SET description = '引导用户按结构化流程协作撰写文档，适用于文档、方案、技术规格、决策文档等结构化内容。'
WHERE name = 'doc-coauthoring' AND description LIKE 'Guide users through a structured workflow%';

UPDATE skills SET description = '创建、读取、编辑和操作 Word 文档（.docx），支持目录、标题、页码、页眉等格式，以及内容提取、图片替换、查找替换、修订与批注处理。'
WHERE name = 'docx' AND description LIKE 'Use this skill whenever the user wants to create%';

UPDATE skills SET description = '使用 ImageMagick 处理图片，支持格式转换、缩放、批量处理、质量调整与图像变换，适用于图片转换、批量处理或生成缩略图。'
WHERE name = 'imagemagick-conversion' AND description LIKE 'Convert and manipulate images with ImageMagick%';

UPDATE skills SET description = '指导创建高质量 MCP（Model Context Protocol）服务器，让大模型通过设计良好的工具调用外部 API 或服务，支持 Python（FastMCP）与 Node/TypeScript（MCP SDK）。'
WHERE name = 'mcp-builder' AND description LIKE 'Guide for creating high-quality MCP%';

UPDATE skills SET description = '处理 PDF 文件，支持读取与提取文本/表格、合并、拆分、旋转页面、添加水印、生成 PDF、填写表单、加解密、提取图片以及对扫描件做 OCR。'
WHERE name = 'pdf' AND description LIKE 'Use this skill whenever the user wants to do anything with PDF%';

UPDATE skills SET description = '最省事的可行方案：最简单、最短、最小实现（YAGNI，优先标准库/原生能力）。支持 lite/full/ultra 三档，适用于任何编码任务，也可用于审查 diff、审计仓库、梳理技术债清单。'
WHERE name = 'ponytail' AND description LIKE 'Laziest solution that works%';

UPDATE skills SET description = '处理 .pptx 文件，支持创建演示文稿、读取或提取文字、编辑现有演示文稿、合并或拆分幻灯片，以及模板、版式、备注与批注处理。'
WHERE name = 'pptx' AND description LIKE 'Use this skill any time a .pptx file is involved%';

UPDATE skills SET description = '指导创建高质量技能，为 Agent 扩展专业知识、工作流或工具集成。'
WHERE name = 'skill-creator' AND description LIKE 'Guide for creating effective skills%';

UPDATE skills SET description = '为幻灯片、文档、报告、HTML 落地页等成品套用主题样式的工具包，内置 10 套配色与字体预设，也可即时生成新主题。'
WHERE name = 'theme-factory' AND description LIKE 'Toolkit for styling artifacts%';

UPDATE skills SET description = '使用 Playwright 操作与测试本地 Web 应用，支持前端功能验证、UI 行为调试、浏览器截图与日志查看。'
WHERE name = 'webapp-testing' AND description LIKE 'Toolkit for interacting with and testing local web applications%';

UPDATE skills SET description = '处理表格文件（.xlsx/.xlsm/.csv/.tsv），支持读取、编辑、清洗数据、添加列、公式计算、格式化、图表制作以及表格格式转换。'
WHERE name = 'xlsx' AND description LIKE 'Use this skill any time a spreadsheet file%';
