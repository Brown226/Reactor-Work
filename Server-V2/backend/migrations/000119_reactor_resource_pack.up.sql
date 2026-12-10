-- Reactor：桌面端运行资源包（LibreOffice/Pandoc/Poppler/QPDF 等）的登记与发布状态。
-- 资源包字节保存在 REACTOR_RESOURCE_PACK_DIR，数据库只保存元数据与校验和。
CREATE TABLE reactor_resource_pack (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    version text NOT NULL,
    platform text NOT NULL,
    notes text,
    file_name text,
    stored_name text,
    size_bytes bigint CHECK (size_bytes IS NULL OR size_bytes > 0),
    sha256_hex text,
    published boolean NOT NULL DEFAULT false,
    published_at timestamptz,
    created_by text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_reactor_resource_pack_platform_version UNIQUE (platform, version)
);

CREATE INDEX idx_reactor_resource_pack_lookup
    ON reactor_resource_pack (platform, published, published_at DESC);
