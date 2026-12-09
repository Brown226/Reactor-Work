-- 回滚 000114：把 19 个技能的中文描述恢复成英文原文。
-- 只回滚描述文案，不影响技能包与授权。
UPDATE skills SET description = 'Creating algorithmic art using p5.js with seeded randomness and interactive parameter exploration. Use this when users request creating art using code, generative art, algorithmic art, flow fields, or particle systems. Create original algorithmic art rather than copying existing artists'' work to avoid copyright violations.'
WHERE name = 'algorithmic-art' AND description LIKE '用 p5.js 创作算法艺术%';

UPDATE skills SET description = 'Analyzes article structure, identifies positions requiring visual aids, generates illustrations with Type × Style two-dimension approach. Use when user asks to "illustrate article", "add images", "generate images for article", or "为文章配图".'
WHERE name = 'baoyu-article-illustrator' AND description LIKE '分析文章结构，找出需要配图的位置%';

UPDATE skills SET description = 'Knowledge comic creator supporting multiple art styles and tones. Creates original educational comics with detailed panel layouts and sequential image generation. Use when user asks to create "知识漫画", "教育漫画", "biography comic", "tutorial comic", or "Logicomix-style comic".'
WHERE name = 'baoyu-comic' AND description LIKE '知识漫画生成器%';

UPDATE skills SET description = 'Compresses images to WebP (default) or PNG with automatic tool selection. Use when user asks to "compress image", "optimize image", "convert to webp", or reduce image file size.'
WHERE name = 'baoyu-compress-image' AND description LIKE '把图片压缩为 WebP%';

UPDATE skills SET description = 'Formats plain text or markdown files with frontmatter, titles, summaries, headings, bold, lists, and code blocks. Use when user asks to "format markdown", "beautify article", "add formatting", or improve article layout. Outputs to {filename}-formatted.md.'
WHERE name = 'baoyu-format-markdown' AND description LIKE '将纯文本或 Markdown 排版为规范格式%';

UPDATE skills SET description = 'Generates professional infographics with 20 layout types and 17 visual styles. Analyzes content, recommends layout×style combinations, and generates publication-ready infographics. Use when user asks to create "infographic", "信息图", "visual summary", or "可视化".'
WHERE name = 'baoyu-infographic' AND description LIKE '专业信息图生成器%';

UPDATE skills SET description = 'Converts Markdown to styled HTML with WeChat-compatible themes. Supports code highlighting, math, PlantUML, footnotes, alerts, and infographics. Use when user asks for "markdown to html", "convert md to html", "md转html", or needs styled HTML output from markdown.'
WHERE name = 'baoyu-markdown-to-html' AND description LIKE '将 Markdown 转换为带样式的 HTML%';

UPDATE skills SET description = 'Generates professional slide deck images from content. Creates outlines with style instructions, then generates individual slide images. Use when user asks to "create slides", "make a presentation", "generate deck", "slide deck", or "PPT".'
WHERE name = 'baoyu-slide-deck' AND description LIKE '从内容生成专业幻灯片图片%';

UPDATE skills SET description = 'Guide users through a structured workflow for co-authoring documentation. Use when user wants to write documentation, proposals, technical specs, decision docs, or similar structured content.'
WHERE name = 'doc-coauthoring' AND description LIKE '引导用户按结构化流程协作撰写文档%';

UPDATE skills SET description = 'Convert and manipulate images with ImageMagick. Covers format conversion, resizing, batch processing, quality adjustment, and image transformations. Use when user mentions image conversion, resizing images, ImageMagick, magick command, batch image processing, or thumbnail generation.'
WHERE name = 'imagemagick-conversion' AND description LIKE '使用 ImageMagick 处理图片%';

UPDATE skills SET description = 'Guide for creating high-quality MCP (Model Context Protocol) servers that enable LLMs to interact with external services through well-designed tools. Use when building MCP servers to integrate external APIs or services, whether in Python (FastMCP) or Node/TypeScript (MCP SDK).'
WHERE name = 'mcp-builder' AND description LIKE '指导创建高质量 MCP%';

UPDATE skills SET description = 'Laziest solution that works: simplest, shortest, most minimal (YAGNI; stdlib/native first). Levels lite/full/ultra. Use on ANY coding task, or when the user says "ponytail", "be lazy", "simplest solution", "yagni", "do less", or complains about over-engineering or bloat. Also: review a diff ("what can we delete"), audit a whole repo ("audit this codebase", "find bloat"), harvest `ponytail:` deferrals into a debt ledger ("ponytail debt", "list the shortcuts"). Coding only.'
WHERE name = 'ponytail' AND description LIKE '最省事的可行方案%';

UPDATE skills SET description = 'Guide for creating effective skills. This skill should be used when users want to create a new skill (or update an existing skill) that extends Claude''s capabilities with specialized knowledge, workflows, or tool integrations.'
WHERE name = 'skill-creator' AND description LIKE '指导创建高质量技能%';

UPDATE skills SET description = 'Toolkit for styling artifacts with a theme. These artifacts can be slides, docs, reportings, HTML landing pages, etc. There are 10 pre-set themes with colors/fonts that you can apply to any artifact that has been creating, or can generate a new theme on-the-fly.'
WHERE name = 'theme-factory' AND description LIKE '为幻灯片、文档、报告%';

UPDATE skills SET description = 'Toolkit for interacting with and testing local web applications using Playwright. Supports verifying frontend functionality, debugging UI behavior, capturing browser screenshots, and viewing browser logs.'
WHERE name = 'webapp-testing' AND description LIKE '使用 Playwright 操作与测试本地 Web 应用%';

UPDATE skills SET description = 'Use this skill any time a spreadsheet file is the primary input or output. This means any task where the user wants to: open, read, edit, or fix an existing .xlsx, .xlsm, .csv, or .tsv (e.g. adding columns, computing formulas, formatting, charting, cleaning messy data); create a new spreadsheet from scratch or from other data sources.'
WHERE name = 'xlsx' AND description LIKE '处理表格文件%';

UPDATE skills SET description = 'Use this skill whenever the user wants to create, read, edit, or manipulate Word documents (.docx files). Triggers include: any mention of "Word doc", "word document", ".docx", or requests to produce professional documents with formatting like tables of contents, headings, page numbers, or letterheads.'
WHERE name = 'docx' AND description LIKE '读取、编辑、排版、审校%';

UPDATE skills SET description = 'Use this skill whenever the user wants to do anything with PDF files. This includes reading or extracting text/tables from PDFs, combining or merging multiple PDFs into one, splitting PDFs apart, rotating pages, adding watermarks, creating new PDFs, filling PDF forms, encrypting/decrypting PDFs, extracting images, and OCR on scanned PDFs to make them searchable.'
WHERE name = 'pdf' AND description LIKE 'PDF 全能工具包%';

UPDATE skills SET description = 'Use this skill any time a .pptx file is involved in any way — as input, output, or both. This includes: creating slide decks, pitch decks, or presentations; reading, parsing, or extracting text from any .pptx file; editing, modifying, or updating existing presentations; combining or splitting slide files; working with templates, layouts, speaker notes, or comments.'
WHERE name = 'pptx' AND description LIKE '处理任何 .pptx/.potx 文件%';
