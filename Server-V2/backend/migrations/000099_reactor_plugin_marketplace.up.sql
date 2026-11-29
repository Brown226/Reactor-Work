-- Reactor：服务端托管插件市场。
--
-- 背景：客户端插件源默认硬编码官方 CDN（https://cdn-zcode.z.ai/...），内网部署不可达。
-- 客户端「添加插件市场」接受任意市场 JSON 地址，插件条目支持
-- {source:"url", type:"zip", url, sha256} 私有分发，因此服务端只需托管
-- 一份 marketplace.json + 对应的插件 ZIP 即可。
--
-- 不复用 resource.CRUD：插件不是 Reactor 的 AI 资源，不需要授权/分享/标签，
-- 硬套还要改 internal/resource/store.go 里写死的 kind 列表。
CREATE TABLE plugin_marketplace (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- 插件名与版本都来自包内 plugin.json，客户端按这两个字段组装缓存目录。
    name text NOT NULL,
    version text NOT NULL,
    description text NOT NULL DEFAULT '',
    display_name text NOT NULL DEFAULT '',
    category text NOT NULL DEFAULT '',
    author text NOT NULL DEFAULT '',
    -- 客户端只信任 https:// 的远端图片（packages/ui/src/lib/trustedImageUrl.ts）。
    icon text NOT NULL DEFAULT '',
    keywords text[] NOT NULL DEFAULT '{}',
    package_s3_key text NOT NULL,
    package_file_name text NOT NULL,
    package_size_bytes bigint NOT NULL,
    -- 客户端 zip 源必填 sha256（zip-source.ts validateZipSourceInput）。
    package_sha256 text NOT NULL,
    published boolean NOT NULL DEFAULT true,
    sort_weight integer NOT NULL DEFAULT 0,
    download_count bigint NOT NULL DEFAULT 0,
    -- 乐观锁版本：管理台用 If-Match 回传，避免并发编辑互相覆盖。
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_by uuid REFERENCES users (id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT plugin_marketplace_name_check CHECK (btrim(name) <> ''),
    CONSTRAINT plugin_marketplace_version_check CHECK (btrim(version) <> '')
);

-- 唯一约束只覆盖未删除的行：软删后必须能重新上传同一 name@version，
-- 否则一次误删就让这个版本永久不可用。用部分唯一索引而不是表约束表达这一点。
CREATE UNIQUE INDEX plugin_marketplace_name_version_key
    ON plugin_marketplace (name, version)
    WHERE deleted_at IS NULL;

CREATE INDEX plugin_marketplace_published_idx ON plugin_marketplace (published, sort_weight DESC, name)
    WHERE deleted_at IS NULL;

-- 插件市场的管理权限：与技能市场同属「桌面与治理」分组。
INSERT INTO role_permission_grant (role, permission_code) VALUES
    ('admin', 'admin:plugin-market:read'),
    ('admin', 'admin:plugin-market:update')
ON CONFLICT (role, permission_code) DO NOTHING;
