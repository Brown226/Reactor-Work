-- Reactor：运行资源包增加组件维度。
-- 一个平台可以并存多个组件（docs / office / dwg），每个组件各自保留版本历史；
-- 旧数据 component 为空串，保持「一个平台一个包」的既有语义。
ALTER TABLE reactor_resource_pack
    ADD COLUMN component text NOT NULL DEFAULT '',
    ADD COLUMN display_name text,
    ADD COLUMN description text;

ALTER TABLE reactor_resource_pack
    DROP CONSTRAINT uq_reactor_resource_pack_platform_version;

CREATE UNIQUE INDEX uq_reactor_resource_pack_component_platform_version
    ON reactor_resource_pack (component, platform, version);

CREATE INDEX idx_reactor_resource_pack_component_lookup
    ON reactor_resource_pack (platform, component, published, published_at DESC);
