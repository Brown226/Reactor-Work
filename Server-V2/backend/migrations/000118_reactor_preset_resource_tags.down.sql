-- 回滚预设标签：只删除没有任何资源引用的标签，避免已分类的技能/专家丢标签。
DELETE FROM tags t
WHERE lower(t.name) IN (
    '办公协同', '开发工具', '投资理财', '效率工具', '内容创作', '信息资讯',
    '教育学习', '数据分析', '网站部署', '生活服务', '商业运营', '知识与学习',
    '产品设计', '技术工程', '金融投资', '全球发展', '游戏空间', '数据智能',
    '营销增长', '销售商务', '运营人力', '健康医疗', '法务安全', '行业顾问'
)
AND t.deleted_at IS NULL
AND NOT EXISTS (
    SELECT 1 FROM resource_tags rt WHERE rt.tag_id = t.id
);
