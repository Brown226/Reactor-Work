-- 回滚前需要先删除或改回 mysql 类型的数据源，否则约束无法重建。
ALTER TABLE analytics_data_source
    DROP CONSTRAINT analytics_data_source_kind_check,
    ADD CONSTRAINT analytics_data_source_kind_check CHECK (kind IN ('postgres'));