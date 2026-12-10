-- Reactor：标签按资源类型分组。
--
-- 旧的 24 个标签没有类型归属，技能、专家、插件共用同一套分类，
-- 于是「办公协同」这种名字既可能被技能用也可能被专家用，无法在各自页面
-- 单独展示和筛选。这里给 tags 加 kind 单值列，一个标签只属于一类。
--
-- 标签唯一性也随之按类型划分：同一名称可以同时是技能标签和专家标签。
-- 旧的 24 个标签没有可判定的归属，直接软删除，按现有资源内容重新编排。

ALTER TABLE tags ADD COLUMN kind text NOT NULL DEFAULT 'skill';

ALTER TABLE tags ADD CONSTRAINT tags_kind_check
    CHECK (kind IN ('skill', 'expert', 'plugin', 'kb'));

DROP INDEX IF EXISTS tags_name_active_key;
CREATE UNIQUE INDEX tags_name_active_key ON tags (lower(name), kind)
    WHERE deleted_at IS NULL;

-- 插件也要能挂标签。
ALTER TABLE resource_tags DROP CONSTRAINT IF EXISTS resource_tags_resource_type_check;
ALTER TABLE resource_tags ADD CONSTRAINT resource_tags_resource_type_check
    CHECK (resource_type IN ('model', 'skill', 'rule', 'connector', 'expert', 'kb', 'plugin'));

-- 专家的「分类」与标签语义重复，管理台已移除该字段，数据一并清空。
UPDATE expert_preset SET category = NULL WHERE category IS NOT NULL;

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
        RAISE NOTICE '跳过标签编排：库中尚无管理员账号';
        RETURN;
    END IF;

    -- 旧标签没有类型归属，连同资源关联一起作废。
    DELETE FROM resource_tags
    WHERE tag_id IN (SELECT id FROM tags WHERE deleted_at IS NULL);
    UPDATE tags SET deleted_at = now(), updated_at = now() WHERE deleted_at IS NULL;

    INSERT INTO tags (name, kind, created_by_user_id) VALUES
        -- 技能
        ('文档办公', 'skill', admin_id),
        ('演示文稿', 'skill', admin_id),
        ('公文写作', 'skill', admin_id),
        ('编程开发', 'skill', admin_id),
        ('内容创作', 'skill', admin_id),
        ('思维决策', 'skill', admin_id),
        ('科研学术', 'skill', admin_id),
        ('金融投资', 'skill', admin_id),
        ('工程图纸', 'skill', admin_id),
        -- 专家
        ('编程开发', 'expert', admin_id),
        ('经营管理', 'expert', admin_id),
        ('内容创作', 'expert', admin_id),
        ('数据分析', 'expert', admin_id),
        ('法律咨询', 'expert', admin_id),
        ('文档办公', 'expert', admin_id),
        ('教育学习', 'expert', admin_id),
        ('效率工具', 'expert', admin_id),
        ('产品管理', 'expert', admin_id),
        -- 插件
        ('文档处理', 'plugin', admin_id),
        ('数据分析', 'plugin', admin_id),
        ('工程图纸', 'plugin', admin_id),
        ('知识笔记', 'plugin', admin_id),
        ('科研学术', 'plugin', admin_id),
        ('开发工具', 'plugin', admin_id);

    INSERT INTO resource_tags (resource_type, resource_id, tag_id, assigned_by_user_id)
    SELECT 'skill', s.id, t.id, admin_id
    FROM (VALUES
        ('docx', '文档办公'),
        ('pdf', '文档办公'),
        ('xlsx', '文档办公'),
        ('wps-office', '文档办公'),
        ('meeting-minutes', '文档办公'),
        ('weekly-report', '文档办公'),
        ('pptx', '演示文稿'),
        ('ppt-beautify', '演示文稿'),
        ('guizang-ppt-skill', '演示文稿'),
        ('gongwen-docx', '公文写作'),
        ('gongwen-format', '公文写作'),
        ('bid-document-pro', '公文写作'),
        ('dev-expert', '编程开发'),
        ('fullstack-dev', '编程开发'),
        ('frontend-dev', '编程开发'),
        ('frontend-design', '编程开发'),
        ('wechat-write', '内容创作'),
        ('humanizer', '内容创作'),
        ('grilling', '思维决策'),
        ('nuwa-skill', '思维决策'),
        ('yourself-skill', '思维决策'),
        ('pubmed-literature-search', '科研学术'),
        ('tdx-yjygby', '金融投资'),
        ('autocad-drawing', '工程图纸')
    ) AS m(skill_name, tag_name)
    JOIN skills s ON s.name = m.skill_name AND s.deleted_at IS NULL
    JOIN tags t ON t.name = m.tag_name AND t.kind = 'skill' AND t.deleted_at IS NULL
    ON CONFLICT DO NOTHING;

    INSERT INTO resource_tags (resource_type, resource_id, tag_id, assigned_by_user_id)
    SELECT 'expert', e.id, t.id, admin_id
    FROM (VALUES
        ('code-reviewer', '编程开发'),
        ('frontend-developer', '编程开发'),
        ('senior-developer', '编程开发'),
        ('software-company', '编程开发'),
        ('fbsir-eight-seat-board', '经营管理'),
        ('fbsir-industry-scene-researcher', '经营管理'),
        ('fbsir-super-partner-group', '经营管理'),
        ('opc-team', '经营管理'),
        ('ai-content-creator-team', '内容创作'),
        ('long-manuscript-expert', '内容创作'),
        ('openspec-doc-team', '内容创作'),
        ('ai-data-copilot', '数据分析'),
        ('chatlaw-team', '法律咨询'),
        ('office-doc-helper', '文档办公'),
        ('gaokao-advisor', '教育学习'),
        ('workspace-builder', '效率工具'),
        ('产品管理专家', '产品管理')
    ) AS m(expert_name, tag_name)
    JOIN experts e ON e.name = m.expert_name AND e.deleted_at IS NULL
    JOIN tags t ON t.name = m.tag_name AND t.kind = 'expert' AND t.deleted_at IS NULL
    ON CONFLICT DO NOTHING;

    INSERT INTO resource_tags (resource_type, resource_id, tag_id, assigned_by_user_id)
    SELECT 'plugin', p.id, t.id, admin_id
    FROM (VALUES
        ('file-tools', '文档处理'),
        ('ocr-tools', '文档处理'),
        ('analytics', '数据分析'),
        ('accounting-and-reporting', '数据分析'),
        ('visualize', '数据分析'),
        ('dwg-tools', '工程图纸'),
        ('obsidian', '知识笔记'),
        ('research', '科研学术'),
        ('zcode-mcp-app-dev', '开发工具')
    ) AS m(plugin_name, tag_name)
    JOIN plugin_marketplace p ON p.name = m.plugin_name AND p.deleted_at IS NULL
    JOIN tags t ON t.name = m.tag_name AND t.kind = 'plugin' AND t.deleted_at IS NULL
    ON CONFLICT DO NOTHING;
END $$;
