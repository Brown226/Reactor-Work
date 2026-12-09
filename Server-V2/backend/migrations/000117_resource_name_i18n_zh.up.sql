-- Reactor：技能与专家的中文名称（name_i18n）。
--
-- 背景：管理台「系统技能」「专家」两页用 localized() 读 name_i18n，客户端市场
-- 目录也展示同一套名称；但上架时只写了英文 name（服务端要求 name 是安全目录名），
-- name_i18n 一直为空，所以两个界面都显示英文。
--
-- 为什么写库而不是调 API：CRUD 改 name 时会把 name_i18n 清空（store.go:563，
-- 管理员改名的语义是「覆盖所有语言的包内翻译」），没有单独的 i18n 写入接口。
--
-- 中文名只作展示，name 仍是英文目录名（客户端落盘目录、安装关系、URL 都依赖它）。
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '算法艺术生成', 'en-US', 'Algorithmic Art') WHERE name = 'algorithmic-art';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'CAD 图纸助手', 'en-US', 'AutoCAD Drawing') WHERE name = 'autocad-drawing';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '文章智能配图', 'en-US', 'Article Illustrator') WHERE name = 'baoyu-article-illustrator';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '知识漫画创作', 'en-US', 'Knowledge Comic') WHERE name = 'baoyu-comic';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '图片压缩', 'en-US', 'Image Compression') WHERE name = 'baoyu-compress-image';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'Markdown 排版', 'en-US', 'Markdown Formatting') WHERE name = 'baoyu-format-markdown';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '信息图生成', 'en-US', 'Infographic Generator') WHERE name = 'baoyu-infographic';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'Markdown 转 HTML', 'en-US', 'Markdown to HTML') WHERE name = 'baoyu-markdown-to-html';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '幻灯片生成', 'en-US', 'Slide Deck Generator') WHERE name = 'baoyu-slide-deck';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '标书编制专家', 'en-US', 'Bid Document Pro') WHERE name = 'bid-document-pro';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '公众号文章写作', 'en-US', 'Blog Post Writer') WHERE name = 'blog-post-writer';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '每日工作回顾', 'en-US', 'Daily Review') WHERE name = 'daily-review';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '数据分析', 'en-US', 'Data Analysis') WHERE name = 'data-analysis';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '深度工作复盘', 'en-US', 'Deep Review') WHERE name = 'deep-review';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '编程专家', 'en-US', 'Dev Expert') WHERE name = 'dev-expert';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '文档协作撰写', 'en-US', 'Doc Co-authoring') WHERE name = 'doc-coauthoring';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'Word 文档处理', 'en-US', 'Word Documents') WHERE name = 'docx';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '音视频处理', 'en-US', 'FFmpeg Usage') WHERE name = 'ffmpeg-usage';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '前端界面设计', 'en-US', 'Frontend Design') WHERE name = 'frontend-design';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '前端开发', 'en-US', 'Frontend Development') WHERE name = 'frontend-dev';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '全栈开发', 'en-US', 'Full-stack Development') WHERE name = 'fullstack-dev';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '公文排版', 'en-US', 'Official Document Layout') WHERE name = 'gongwen-docx';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '公文格式规范化', 'en-US', 'Official Document Formatting') WHERE name = 'gongwen-format';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '方案压力拷问', 'en-US', 'Grilling') WHERE name = 'grilling';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '网页版 PPT', 'en-US', 'Web PPT') WHERE name = 'guizang-ppt-skill';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '去 AI 味润色', 'en-US', 'Humanizer') WHERE name = 'humanizer';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '图片格式转换', 'en-US', 'ImageMagick Conversion') WHERE name = 'imagemagick-conversion';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '长期计划管理', 'en-US', 'Long-term Planning') WHERE name = 'long-term-plan';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'MCP 服务开发', 'en-US', 'MCP Builder') WHERE name = 'mcp-builder';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '会议纪要', 'en-US', 'Meeting Minutes') WHERE name = 'meeting-minutes';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '女娲造人', 'en-US', 'Nuwa Skill') WHERE name = 'nuwa-skill';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'PDF 文档处理', 'en-US', 'PDF Toolkit') WHERE name = 'pdf';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '最简方案', 'en-US', 'Ponytail') WHERE name = 'ponytail';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'PPT 美化', 'en-US', 'PPT Beautify') WHERE name = 'ppt-beautify';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'PowerPoint 演示文稿', 'en-US', 'PowerPoint') WHERE name = 'pptx';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '项目初始化', 'en-US', 'Project Init') WHERE name = 'project-init';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'PubMed 文献检索', 'en-US', 'PubMed Literature Search') WHERE name = 'pubmed-literature-search';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'Remotion 视频制作', 'en-US', 'Remotion Video') WHERE name = 'remotion-video';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '技能创建器', 'en-US', 'Skill Creator') WHERE name = 'skill-creator';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '通达信业绩分析', 'en-US', 'Tongdaxin Earnings Analysis') WHERE name = 'tdx-yjygby';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '主题样式套用', 'en-US', 'Theme Factory') WHERE name = 'theme-factory';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'Web 应用测试', 'en-US', 'Web App Testing') WHERE name = 'webapp-testing';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '公众号文案创作', 'en-US', 'WeChat Article Writer') WHERE name = 'wechat-write';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '工作周报', 'en-US', 'Weekly Report') WHERE name = 'weekly-report';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '工作流自动化', 'en-US', 'Workflow Automator') WHERE name = 'workflow-automator';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'WPS 办公助手', 'en-US', 'WPS Office') WHERE name = 'wps-office';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', 'Excel 表格处理', 'en-US', 'Excel Spreadsheets') WHERE name = 'xlsx';
UPDATE skills SET name_i18n = jsonb_build_object('zh-CN', '数字分身', 'en-US', 'Yourself Skill') WHERE name = 'yourself-skill';

UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '内容创作专家团', 'en-US', 'AI Content Creator Team') WHERE name = 'ai-content-creator-team';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '智数分析专家团', 'en-US', 'AI Data Copilot') WHERE name = 'ai-data-copilot';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '中文法律咨询团', 'en-US', 'ChatLaw Team') WHERE name = 'chatlaw-team';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '抖音策略师', 'en-US', 'Douyin Strategist') WHERE name = 'douyin-strategist';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '独立董事审议团', 'en-US', 'Independent Board') WHERE name = 'fbsir-eight-seat-board';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '行业场景研究员', 'en-US', 'Industry Scene Researcher') WHERE name = 'fbsir-industry-scene-researcher';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '超级合伙人', 'en-US', 'Super Partner Group') WHERE name = 'fbsir-super-partner-group';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '前端开发工程师', 'en-US', 'Frontend Developer') WHERE name = 'frontend-developer';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '高考志愿顾问', 'en-US', 'Gaokao Advisor') WHERE name = 'gaokao-advisor';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '公益专家', 'en-US', 'Public Welfare Expert') WHERE name = 'gongyi-expert';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '轻量云运维专家', 'en-US', 'Lighthouse Ops') WHERE name = 'lighthouse-ops';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '长文档写作专家', 'en-US', 'Long Manuscript Expert') WHERE name = 'long-manuscript-expert';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '美团生活助手', 'en-US', 'Meituan Living Assistant') WHERE name = 'meituan-living-assistant';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '一人公司专家团', 'en-US', 'OPC Team') WHERE name = 'opc-team';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '长文档生成工坊', 'en-US', 'OpenSpec Doc Team') WHERE name = 'openspec-doc-team';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '产品管理专家', 'en-US', 'Product Management') WHERE name = 'product-management';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '高级开发工程师', 'en-US', 'Senior Developer') WHERE name = 'senior-developer';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '软件开发交付团队', 'en-US', 'Software Company') WHERE name = 'software-company';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '股票投研专家团', 'en-US', 'Stock Partner Team') WHERE name = 'stock-partner-team';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '工作台搭建师', 'en-US', 'Workspace Builder') WHERE name = 'workspace-builder';
UPDATE experts SET name_i18n = jsonb_build_object('zh-CN', '小红书运营专家', 'en-US', 'Xiaohongshu Operations Expert') WHERE name = 'xiaohongshu-operations-expert';
