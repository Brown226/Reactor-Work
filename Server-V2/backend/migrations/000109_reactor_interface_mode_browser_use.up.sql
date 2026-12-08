-- Reactor：浏览器控制（Browser Use）受众策略。
-- 与界面模式、电脑控制共用单行策略，但受众相互独立：管理员可在界面模式页单独配置。
-- 默认 off：未配置时桌面端按「禁止」处理，避免升级后把浏览器自动化能力自动放开。
--
-- 为什么单独控制：browser-use 能驱动浏览器访问任意网页并执行页面脚本，等价于一条
-- 不受控的外网通道 + JS 执行通道，是安全评审点名要求严格管控的能力。
ALTER TABLE interface_mode_policy
    ADD COLUMN browser_scope_kind text NOT NULL DEFAULT 'off'
        CHECK (browser_scope_kind IN ('off', 'all', 'role', 'group', 'user')),
    ADD COLUMN browser_scope_roles text[] NOT NULL DEFAULT '{}',
    ADD COLUMN browser_scope_group_ids text[] NOT NULL DEFAULT '{}',
    ADD COLUMN browser_scope_uids text[] NOT NULL DEFAULT '{}';
