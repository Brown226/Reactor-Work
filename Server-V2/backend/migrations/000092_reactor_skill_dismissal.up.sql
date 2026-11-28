-- 用户显式卸载后记录 dismissal；auto_install 不得再次把技能装回。
ALTER TABLE user_skill_state
    ADD COLUMN dismissed_at timestamptz;
