-- Reactor：技能市场后台策展元数据。
-- featured 是管理员推荐位，与 user_skill_state.favorited 的用户收藏无关。
CREATE TABLE skill_curation (
    skill_id uuid PRIMARY KEY REFERENCES skills (id) ON DELETE CASCADE,
    featured boolean NOT NULL DEFAULT false,
    weight integer NOT NULL DEFAULT 0,
    auto_install boolean NOT NULL DEFAULT false,
    category text,
    author text,
    version text,
    icon text,
    updated_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT skill_curation_weight_check CHECK (weight BETWEEN 0 AND 100),
    CONSTRAINT skill_curation_category_check CHECK (
        category IS NULL OR char_length(category) <= 64
    ),
    CONSTRAINT skill_curation_author_check CHECK (
        author IS NULL OR char_length(author) <= 64
    ),
    CONSTRAINT skill_curation_version_check CHECK (
        version IS NULL OR char_length(version) <= 32
    ),
    CONSTRAINT skill_curation_icon_check CHECK (
        icon IS NULL OR char_length(icon) <= 512
    )
);

CREATE INDEX idx_skill_curation_featured ON skill_curation (featured, weight DESC)
    WHERE featured;
