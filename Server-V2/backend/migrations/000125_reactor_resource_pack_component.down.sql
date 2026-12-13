DROP INDEX IF EXISTS idx_reactor_resource_pack_component_lookup;
DROP INDEX IF EXISTS uq_reactor_resource_pack_component_platform_version;

ALTER TABLE reactor_resource_pack
    ADD CONSTRAINT uq_reactor_resource_pack_platform_version UNIQUE (platform, version);

ALTER TABLE reactor_resource_pack
    DROP COLUMN description,
    DROP COLUMN display_name,
    DROP COLUMN component;
