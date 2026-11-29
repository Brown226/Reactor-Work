-- Reactor：插件图标改为「管理员上传的图片文件」，由服务端托管并下发。
--
-- 背景：客户端只渲染 https:// 开头的远端图片（packages/ui/src/lib/trustedImageUrl.ts）。
-- 让管理员手填图标 URL 在内网部署下基本不可用——既要有 https 图床，又要能过内网。
-- 改为上传图片文件后，服务端落对象存储，并通过本服务自己的公开端点下发，
-- 市场 JSON 里给出的就是本服务的地址；换域名/TLS 时地址自动跟着变。
--
-- 因此不再需要「物化的图标地址」列：地址由 icon_s3_key + PublicURL 在读路径现算。
ALTER TABLE plugin_marketplace DROP COLUMN IF EXISTS icon;

ALTER TABLE plugin_marketplace
    ADD COLUMN icon_s3_key text NOT NULL DEFAULT '',
    ADD COLUMN icon_content_type text NOT NULL DEFAULT '',
    ADD COLUMN icon_size_bytes bigint NOT NULL DEFAULT 0;

COMMENT ON COLUMN plugin_marketplace.icon_s3_key IS
    '图标在对象存储中的键；空表示未上传图标，客户端回退首字母头像';
