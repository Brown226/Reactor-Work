-- Reactor：记录技能安装时刻，供桌面端计算 hasUpdate（装完之后服务端技能内容是否更新过）。
-- 存量已装技能回填为该行 updated_at（上次状态变更时刻），保守视为"已归位"，不误报有更新。
ALTER TABLE user_skill_state ADD COLUMN installed_at timestamptz;

UPDATE user_skill_state
SET installed_at = updated_at
WHERE installed = true AND installed_at IS NULL;
