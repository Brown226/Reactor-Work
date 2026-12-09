-- Reactor：workbuddy 上架技能的英文描述转中文。
--
-- 这 9 个技能的 SKILL.md frontmatter 是英文（上游写法），服务端把 frontmatter
-- 的 description 直接落库，技能市场卡片就显示英文。这里按市场展示口径统一中文。
-- WHERE 同时匹配英文原文，管理员手工改过的不会被覆盖。
UPDATE skills SET description = '读取、编辑、排版、审校、合并并校验 Word 文档（.docx），支持目录、标题、页码、页眉页脚等专业排版。'
WHERE name = 'docx' AND description LIKE 'Create, read, edit, format%';

UPDATE skills SET description = '有辨识度、可直接上线的前端界面设计：排版、配色、动效与组件规范，用于打造不落俗套的产品界面。'
WHERE name = 'frontend-design' AND description LIKE 'Distinctive, production-grade frontend%';

UPDATE skills SET description = '全栈前端开发：精品 UI 设计、电影级动效、AI 生成素材、有说服力的文案与生成艺术，产出完整且视觉出众的网页。'
WHERE name = 'frontend-dev' AND description LIKE 'Full-stack frontend development%';

UPDATE skills SET description = '全栈后端架构与前端实现：接口设计、数据建模、鉴权、部署与前后端联调，交付可运行的全栈项目。'
WHERE name = 'fullstack-dev' AND description LIKE 'Full-stack backend architecture%';

UPDATE skills SET description = '去除 AI 生成痕迹：识别并修正浮夸修辞、宣传腔、空泛分析、模糊归因、破折号滥用、三段式排比与 AI 高频词，让文字更像真人写的。'
WHERE name = 'humanizer' AND description LIKE 'Remove signs of AI-generated writing%';

UPDATE skills SET description = 'PDF 全能工具包：提取文本与表格、生成新 PDF、合并拆分、填写表单与页面处理。'
WHERE name = 'pdf' AND description LIKE 'Comprehensive PDF manipulation toolkit%';

UPDATE skills SET description = '处理任何 .pptx/.potx 文件：创建演示文稿、读取或提取文字、编辑现有幻灯片、合并拆分，以及模板、版式、备注与批注。'
WHERE name = 'pptx' AND description LIKE 'Use for anything touching .pptx%';

UPDATE skills SET description = 'Excel 表格全流程处理：创建带公式与格式的工作簿、图表与数据透视、读取清洗数据、批量改单元格、条件格式与数据验证。'
WHERE name = 'xlsx' AND description LIKE 'Full lifecycle for Excel files%';

UPDATE skills SET description = '把自己蒸馏成一个可运行的 AI 技能：从聊天记录、日记、社交媒体与照片中提炼人格与记忆模型。'
WHERE name = 'yourself-skill' AND description LIKE 'Distill yourself into an AI Skill%';
