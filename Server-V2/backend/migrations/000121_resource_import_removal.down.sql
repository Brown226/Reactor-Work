-- 回滚：按原结构重建资源包导入相关表（000017 / 000027 / 000046 的 DDL）。
-- 汇总视图 resource_import_history 由 000030 定义；回滚后需重跑 000030 或手工重建该视图。
CREATE TABLE resource_imports (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    publisher text NOT NULL CHECK (publisher = btrim(publisher) AND char_length(publisher) BETWEEN 1 AND 128),
    release_id uuid NOT NULL,
    version bigint NOT NULL CHECK (version > 0),
    manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^sha256:[0-9a-f]{64}$'),
    actor_user_id uuid NOT NULL REFERENCES users(id),
    status text NOT NULL CHECK (status IN ('succeeded', 'failed')),
    result_counts jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(result_counts) = 'object'),
    failure_code text,
    created_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((status = 'succeeded') = (failure_code IS NULL))
);
CREATE UNIQUE INDEX resource_imports_publisher_version_succeeded_key
    ON resource_imports (publisher, version) WHERE status = 'succeeded';
CREATE UNIQUE INDEX resource_imports_publisher_release_succeeded_key
    ON resource_imports (publisher, release_id) WHERE status = 'succeeded';
CREATE INDEX resource_imports_publisher_created_at_idx
    ON resource_imports (publisher, created_at DESC);

CREATE TABLE resource_import_uploads (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id uuid NOT NULL REFERENCES users(id),
    files jsonb NOT NULL CHECK (jsonb_typeof(files) = 'array'),
    total_size bigint NOT NULL CHECK (total_size BETWEEN 1 AND 2147483648),
    status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready', 'imported', 'cancelled')),
    package_sha256 text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
    CHECK ((status IN ('ready', 'imported')) = (package_sha256 ~ '^sha256:[0-9a-f]{64}$'))
);
CREATE INDEX resource_import_uploads_actor_created_idx ON resource_import_uploads (actor_user_id, created_at DESC);

CREATE TABLE resource_import_chunks (
    upload_id uuid NOT NULL REFERENCES resource_import_uploads(id) ON DELETE CASCADE,
    index integer NOT NULL CHECK (index BETWEEN 0 AND 31),
    size bigint NOT NULL CHECK (size BETWEEN 1 AND 67108864),
    sha256 text NOT NULL CHECK (sha256 ~ '^sha256:[0-9a-f]{64}$'),
    PRIMARY KEY (upload_id, index)
);

CREATE TABLE resource_import_bindings (
    publisher text NOT NULL CHECK (publisher = btrim(publisher) AND char_length(publisher) BETWEEN 1 AND 128),
    slug text NOT NULL CHECK (slug = btrim(slug) AND char_length(slug) BETWEEN 1 AND 128),
    resource_type text NOT NULL CHECK (resource_type IN ('skill', 'rule', 'connector', 'expert')),
    resource_id uuid NOT NULL,
    source_sha256 text NOT NULL CHECK (source_sha256 ~ '^sha256:[0-9a-f]{64}$'),
    applied_sha256 text NOT NULL CHECK (applied_sha256 ~ '^sha256:[0-9a-f]{64}$'),
    last_import_id uuid NOT NULL REFERENCES resource_imports(id),
    retired_at timestamptz,
    retired_import_id uuid REFERENCES resource_imports(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((retired_at IS NULL) = (retired_import_id IS NULL)),
    PRIMARY KEY (publisher, slug),
    UNIQUE (resource_type, resource_id)
);

CREATE TABLE resource_import_sections (
    upload_id uuid NOT NULL REFERENCES resource_import_uploads(id),
    section text NOT NULL CHECK (section IN ('agent','design')),
    status text NOT NULL CHECK (status IN ('succeeded','failed')),
    plan_digest text NOT NULL,
    result jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (upload_id, section)
);
