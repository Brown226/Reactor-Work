-- 回滚 000117：清空本次写入的中文名称，恢复上架时的空 name_i18n。
UPDATE skills SET name_i18n = '{}'::jsonb
WHERE name IN (
    'algorithmic-art', 'autocad-drawing', 'baoyu-article-illustrator', 'baoyu-comic',
    'baoyu-compress-image', 'baoyu-format-markdown', 'baoyu-infographic',
    'baoyu-markdown-to-html', 'baoyu-slide-deck', 'bid-document-pro', 'blog-post-writer',
    'daily-review', 'data-analysis', 'deep-review', 'dev-expert', 'doc-coauthoring',
    'docx', 'ffmpeg-usage', 'frontend-design', 'frontend-dev', 'fullstack-dev',
    'gongwen-docx', 'gongwen-format', 'grilling', 'guizang-ppt-skill', 'humanizer',
    'imagemagick-conversion', 'long-term-plan', 'mcp-builder', 'meeting-minutes',
    'nuwa-skill', 'pdf', 'ponytail', 'ppt-beautify', 'pptx', 'project-init',
    'pubmed-literature-search', 'remotion-video', 'skill-creator', 'tdx-yjygby',
    'theme-factory', 'webapp-testing', 'wechat-write', 'weekly-report',
    'workflow-automator', 'wps-office', 'xlsx', 'yourself-skill'
);

UPDATE experts SET name_i18n = '{}'::jsonb
WHERE name IN (
    'ai-content-creator-team', 'ai-data-copilot', 'chatlaw-team', 'douyin-strategist',
    'fbsir-eight-seat-board', 'fbsir-industry-scene-researcher', 'fbsir-super-partner-group',
    'frontend-developer', 'gaokao-advisor', 'gongyi-expert', 'lighthouse-ops',
    'long-manuscript-expert', 'meituan-living-assistant', 'opc-team', 'openspec-doc-team',
    'product-management', 'senior-developer', 'software-company', 'stock-partner-team',
    'workspace-builder', 'xiaohongshu-operations-expert'
);
