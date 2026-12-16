-- 运营公告：服务端维护、全部客户端下发（暂停服务、重大更新等）。
-- 与 app_release 同属“客户端下发面”数据，沿用 app_ 前缀。
CREATE TABLE app_notice (
    id         BIGSERIAL   PRIMARY KEY,
    title_zh   TEXT        NOT NULL,
    title_en   TEXT,
    body_zh    TEXT        NOT NULL,
    body_en    TEXT,
    level      TEXT        NOT NULL DEFAULT 'info',
    display    TEXT        NOT NULL DEFAULT 'banner',
    audience   TEXT        NOT NULL DEFAULT 'all',
    published  BOOLEAN     NOT NULL DEFAULT false,
    starts_at  TIMESTAMPTZ,
    ends_at    TIMESTAMPTZ,
    created_by TEXT,
    updated_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT app_notice_level_check CHECK (level IN ('info', 'warning', 'critical')),
    CONSTRAINT app_notice_display_check CHECK (display IN ('banner', 'dialog')),
    CONSTRAINT app_notice_audience_check CHECK (audience IN ('all', 'desktop', 'web')),
    CONSTRAINT app_notice_window_check CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at),
    CONSTRAINT app_notice_title_check CHECK (btrim(title_zh) <> ''),
    CONSTRAINT app_notice_body_check CHECK (btrim(body_zh) <> '')
);

-- 公开面只按“已发布 + 生效窗口”取，索引覆盖这三个条件。
CREATE INDEX app_notice_active_idx ON app_notice (published, starts_at, ends_at);

-- 新权限点不会自动跟到既有安装的 admin 授权集合，必须在这里补齐，
-- 否则公告管理页的接口会被角色权限中间件 403 掉（见 000126 的同类处理）。
INSERT INTO role_permission_grant (role, permission_code) VALUES
    ('admin', 'admin:notices:read'),
    ('admin', 'admin:notices:update')
ON CONFLICT (role, permission_code) DO NOTHING;