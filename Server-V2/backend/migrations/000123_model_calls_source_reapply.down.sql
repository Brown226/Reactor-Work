-- 回滚 000123：只撤销本次补出的列与索引。
-- 注意：计费结算依赖该列，回滚后 model_calls 插入会重新被镜像触发器打回。
DROP INDEX IF EXISTS model_calls_direct_event_idx;
ALTER TABLE model_calls DROP CONSTRAINT IF EXISTS model_calls_source_check;
ALTER TABLE model_calls DROP COLUMN IF EXISTS source;
