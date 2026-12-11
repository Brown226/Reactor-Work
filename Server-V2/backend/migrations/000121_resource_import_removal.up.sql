-- 移除「资源包导入」：相关表整体下线，改由管理台人工维护资源。
-- 数据无保留需求（导入功能停用，批次表为空）。
-- 000030 建的汇总视图依赖导入表，先删视图再删表。
DROP VIEW IF EXISTS resource_import_history;
-- 依赖顺序：外键指向 uploads 的 imports 必须先于 uploads 删除。
DROP TABLE IF EXISTS resource_import_sections;
DROP TABLE IF EXISTS resource_import_chunks;
DROP TABLE IF EXISTS resource_import_bindings;
DROP TABLE IF EXISTS resource_imports;
DROP TABLE IF EXISTS resource_import_uploads;
