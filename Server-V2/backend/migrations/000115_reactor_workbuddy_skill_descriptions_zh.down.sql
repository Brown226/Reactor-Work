-- 回滚 000115：把已改的中文描述恢复成英文原文。
-- 只回滚描述文案，不影响技能包与授权。
UPDATE skills SET description = 'Create, read, edit, format, review, merge, and validate Microsoft Word .docx documents. Use when the user mentions Word, DOCX, office documents, reports, or document formatting.'
WHERE name = 'docx' AND description LIKE '读取、编辑、排版、审校%';

UPDATE skills SET description = 'Distinctive, production-grade frontend interface design: typography, color, motion and component systems for memorable product UIs.'
WHERE name = 'frontend-design' AND description LIKE '有辨识度、可直接上线的前端界面设计%';

UPDATE skills SET description = 'Full-stack frontend development combining premium UI design, cinematic animations, AI-generated media assets, persuasive copywriting, and visual art.'
WHERE name = 'frontend-dev' AND description LIKE '全栈前端开发：精品 UI 设计%';

UPDATE skills SET description = 'Full-stack backend architecture and frontend implementation: API design, data modeling, auth, deployment and integration.'
WHERE name = 'fullstack-dev' AND description LIKE '全栈后端架构与前端实现%';

UPDATE skills SET description = 'Remove signs of AI-generated writing from text. Detects and fixes inflated symbolism, promotional language, vague attributions and AI vocabulary.'
WHERE name = 'humanizer' AND description LIKE '去除 AI 生成痕迹%';

UPDATE skills SET description = 'Comprehensive PDF manipulation toolkit for extracting text and tables, creating new PDFs, merging/splitting documents, and handling forms.'
WHERE name = 'pdf' AND description LIKE 'PDF 全能工具包%';

UPDATE skills SET description = 'Use for anything touching .pptx/.potx: creating decks, extracting text, editing slides, templates, layouts and speaker notes.'
WHERE name = 'pptx' AND description LIKE '处理任何 .pptx/.potx 文件%';

UPDATE skills SET description = 'Full lifecycle for Excel files: create workbooks with formulas and formatting, build charts and pivot tables, read and clean data.'
WHERE name = 'xlsx' AND description LIKE 'Excel 表格全流程处理%';

UPDATE skills SET description = 'Distill yourself into an AI Skill. Deconstruct chat history, diaries, social media, and photos into a runnable digital self.'
WHERE name = 'yourself-skill' AND description LIKE '把自己蒸馏成一个可运行的 AI 技能%';
