-- Reactor：专家/Agent 预设与市场展示元数据。
-- 与 experts 资源本体分表，避免改写上游专家 CRUD SQL；删除专家时级联删除预设。
CREATE TABLE expert_preset (
    expert_id uuid PRIMARY KEY REFERENCES experts (id) ON DELETE CASCADE,
    model_id uuid REFERENCES models (id) ON DELETE SET NULL,
    session_type text,
    policy_mode text,
    thinking_level text,
    starters jsonb NOT NULL DEFAULT '[]'::jsonb,
    official boolean NOT NULL DEFAULT false,
    author text,
    category text,
    published_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT expert_preset_session_type_check CHECK (
        session_type IS NULL OR session_type IN ('code', 'work', 'general')
    ),
    CONSTRAINT expert_preset_policy_mode_check CHECK (
        policy_mode IS NULL OR policy_mode IN ('plan', 'build', 'edit', 'yolo')
    ),
    CONSTRAINT expert_preset_thinking_level_check CHECK (
        thinking_level IS NULL OR thinking_level IN (
            'auto', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'
        )
    ),
    CONSTRAINT expert_preset_starters_check CHECK (
        jsonb_typeof(starters) = 'array'
        AND jsonb_array_length(starters) <= 6
    ),
    CONSTRAINT expert_preset_author_check CHECK (
        author IS NULL OR char_length(author) <= 64
    ),
    CONSTRAINT expert_preset_category_check CHECK (
        category IS NULL OR char_length(category) <= 64
    )
);

CREATE INDEX idx_expert_preset_category ON expert_preset (category)
    WHERE category IS NOT NULL;

CREATE INDEX idx_expert_preset_published ON expert_preset (published_at DESC)
    WHERE published_at IS NOT NULL;

-- 升级前已存在的专家原本就在 Agent 目录可见；回填为已上架，避免升级后突然变成草稿。
INSERT INTO expert_preset (expert_id, published_at)
SELECT id, created_at
FROM experts
ON CONFLICT (expert_id) DO NOTHING;
