-- 模型供应商：对齐旧版 ai_providers 的最小可用子集。
--
-- 为什么需要它：V2 的 models 表把 base_url / api_key 直接挂在每个模型上，
-- 管理台因此没有"供应商"这一层 —— 同一上游的多个模型要重复填地址和密钥，
-- 也无法统一做连通性测试与模型发现。本表只做"可复用的连接配置"，
-- 模型仍以自身 base_url / api_key 为准（provider_ref 仅用于分组与预填）。
CREATE TABLE IF NOT EXISTS model_providers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL,
    name text NOT NULL,
    base_url text NOT NULL,
    api_key text NOT NULL DEFAULT '',
    api text NOT NULL DEFAULT 'openai-chat',
    headers jsonb NOT NULL DEFAULT '{}'::jsonb,
    direct_base_url text,
    enabled boolean NOT NULL DEFAULT true,
    model_type text NOT NULL DEFAULT 'chat',
    sort integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CONSTRAINT model_providers_headers_check CHECK (jsonb_typeof(headers) = 'object')
);

CREATE UNIQUE INDEX IF NOT EXISTS model_providers_code_key
    ON model_providers (code)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS model_providers_model_type_idx
    ON model_providers (model_type)
    WHERE deleted_at IS NULL;

ALTER TABLE models
    ADD COLUMN IF NOT EXISTS provider_ref uuid
    REFERENCES model_providers (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS models_provider_ref_idx
    ON models (provider_ref)
    WHERE provider_ref IS NOT NULL;
