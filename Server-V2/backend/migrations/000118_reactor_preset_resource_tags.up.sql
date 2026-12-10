-- Reactor：预设技能/专家分类标签。
--
-- 标签管理是资源分类的唯一入口：技能与专家的编辑弹层共用同一个标签选择器，
-- 这里把两套分类名预先写入 tags，管理员直接勾选即可，不需要手工建 24 个标签。
--
-- 标签需要 created_by_user_id。全新部署的迁移早于初始管理员创建，此时跳过；
-- 有管理员的库（存量升级）会正常补齐。回滚只删除没有任何资源引用的预设标签，
-- 已被技能/专家使用的标签保留，避免回滚时丢分类。

DO $$
DECLARE
    admin_id uuid;
BEGIN
    SELECT id INTO admin_id
    FROM users
    WHERE role = 'admin' AND deleted_at IS NULL
    ORDER BY created_at, id
    LIMIT 1;

    IF admin_id IS NULL THEN
        RAISE NOTICE '跳过预设标签：库中尚无管理员账号';
        RETURN;
    END IF;

    INSERT INTO tags (name, created_by_user_id)
    SELECT preset.name, admin_id
    FROM (VALUES
        -- 技能分类
        ('办公协同'),
        ('开发工具'),
        ('投资理财'),
        ('效率工具'),
        ('内容创作'),
        ('信息资讯'),
        ('教育学习'),
        ('数据分析'),
        ('网站部署'),
        ('生活服务'),
        ('商业运营'),
        ('知识与学习'),
        -- 专家分类（与技能重名的只保留一条）
        ('产品设计'),
        ('技术工程'),
        ('金融投资'),
        ('全球发展'),
        ('游戏空间'),
        ('数据智能'),
        ('营销增长'),
        ('销售商务'),
        ('运营人力'),
        ('健康医疗'),
        ('法务安全'),
        ('行业顾问')
    ) AS preset(name)
    WHERE NOT EXISTS (
        SELECT 1
        FROM tags t
        WHERE lower(t.name) = lower(preset.name)
          AND t.deleted_at IS NULL
    );
END $$;
