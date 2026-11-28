-- Reactor：Electron 桌面端更新产物登记与发布状态。
-- 安装包字节保存在 REACTOR_UPDATE_FILE_DIR，数据库只保存元数据与校验和。
CREATE TABLE app_release (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    platform text NOT NULL,
    channel text NOT NULL CHECK (channel IN ('stable', 'preview')),
    version text NOT NULL,
    release_name text,
    release_notes_zh text,
    release_notes_en text,
    rollout_percent integer NOT NULL DEFAULT 100
        CHECK (rollout_percent BETWEEN 0 AND 100),
    published boolean NOT NULL DEFAULT false,
    published_at timestamptz,
    published_by text,
    file_name text,
    stored_name text,
    size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes > 0),
    sha512_base64 text,
    content_type text,
    created_by text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_app_release_platform_channel_version
        UNIQUE (platform, channel, version)
);

CREATE INDEX idx_app_release_published_at ON app_release (published_at DESC);
CREATE INDEX idx_app_release_lookup
    ON app_release (platform, channel, published, published_at DESC);
