-- Reactor：技能与套件合并为统一的「技能」概念。
-- 1) 技能新增两种包形态：single（根 SKILL.md）与 pack（打包技能，
--    顶层每个子目录一个子技能；客户端解包后平铺为多个本地技能目录——
--    CLI 技能扫描只认根目录与一层子目录的 SKILL.md，pack 不能嵌套落盘）。
--    package_contents 记录包内子技能清单供管理台展示。
-- 2) 删除技能套件（skill_bundle/skill_bundle_item）：技能打包改由 pack
--    形态承担，套件的"一键分发"语义由 pack 下载与 autoInstall 覆盖。
ALTER TABLE skills ADD COLUMN package_kind text NOT NULL DEFAULT 'single';
ALTER TABLE skills ADD COLUMN package_contents jsonb NOT NULL DEFAULT '{}'::jsonb;

DROP TABLE IF EXISTS skill_bundle_item;
DROP TABLE IF EXISTS skill_bundle;
