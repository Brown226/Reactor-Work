-- 回滚图标文件化：恢复手填图标地址列，删除上传图标相关列。
ALTER TABLE plugin_marketplace
    DROP COLUMN IF EXISTS icon_size_bytes,
    DROP COLUMN IF EXISTS icon_content_type,
    DROP COLUMN IF EXISTS icon_s3_key;

-- 旧版手填地址无法还原（图标文件已随列删除），恢复为空列以保持结构一致。
ALTER TABLE plugin_marketplace
    ADD COLUMN IF NOT EXISTS icon text NOT NULL DEFAULT '';
