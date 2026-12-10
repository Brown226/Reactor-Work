-- 回滚标签分组。
--
-- 注意：000120 清空了 expert_preset.category，也重排了资源与标签的关联，
-- 这两项无法还原成迁移前的原始值，回滚只恢复表结构并把旧标签重新启用。

DELETE FROM tags
WHERE deleted_at IS NULL
  AND (lower(name), kind) IN (
    ('文档办公', 'skill'), ('演示文稿', 'skill'), ('公文写作', 'skill'),
    ('编程开发', 'skill'), ('内容创作', 'skill'), ('思维决策', 'skill'),
    ('科研学术', 'skill'), ('金融投资', 'skill'), ('工程图纸', 'skill'),
    ('编程开发', 'expert'), ('经营管理', 'expert'), ('内容创作', 'expert'),
    ('数据分析', 'expert'), ('法律咨询', 'expert'), ('文档办公', 'expert'),
    ('教育学习', 'expert'), ('效率工具', 'expert'), ('产品管理', 'expert'),
    ('文档处理', 'plugin'), ('数据分析', 'plugin'), ('工程图纸', 'plugin'),
    ('知识笔记', 'plugin'), ('科研学术', 'plugin'), ('开发工具', 'plugin')
  );

UPDATE tags SET deleted_at = NULL
WHERE deleted_at IS NOT NULL
  AND lower(name) IN (
    '产品设计', '信息资讯', '健康医疗', '全球发展', '内容创作', '办公协同',
    '商业运营', '开发工具', '技术工程', '投资理财', '效率工具', '教育学习',
    '数据分析', '数据智能', '法务安全', '游戏空间', '生活服务', '知识与学习',
    '网站部署', '营销增长', '行业顾问', '运营人力', '金融投资', '销售商务'
  );

ALTER TABLE resource_tags DROP CONSTRAINT IF EXISTS resource_tags_resource_type_check;
ALTER TABLE resource_tags ADD CONSTRAINT resource_tags_resource_type_check
    CHECK (resource_type IN ('model', 'skill', 'rule', 'connector', 'expert', 'kb'));

DROP INDEX IF EXISTS tags_name_active_key;
CREATE UNIQUE INDEX tags_name_active_key ON tags (lower(name))
    WHERE deleted_at IS NULL;

ALTER TABLE tags DROP CONSTRAINT IF EXISTS tags_kind_check;
ALTER TABLE tags DROP COLUMN IF EXISTS kind;
