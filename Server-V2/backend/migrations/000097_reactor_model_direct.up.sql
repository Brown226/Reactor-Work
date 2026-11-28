-- Reactor：直连模式开关。开启后该模型在 /api/v1/models 下发自身上游地址与解密密钥，
-- 桌面端按用户自己的出口 IP 直连上游（旧版 direct_base_url/direct_api_key 语义），
-- 用于本地部署上游并发受限（如并发上限 4）时避免网关集中打满。
ALTER TABLE models ADD COLUMN direct_enabled boolean NOT NULL DEFAULT false;
