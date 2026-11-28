-- Reactor：技能/专家用户态与技能套件。
-- 资源可见性沿用 skills/experts 的 ownership_type + resource_access_grants；
-- 本迁移只保存用户态和套件，不复制资源授权。
CREATE TABLE user_skill_state (
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    skill_id uuid NOT NULL REFERENCES skills (id) ON DELETE CASCADE,
    installed boolean NOT NULL DEFAULT false,
    enabled boolean NOT NULL DEFAULT true,
    favorited boolean NOT NULL DEFAULT false,
    used_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, skill_id)
);

CREATE INDEX idx_user_skill_state_skill ON user_skill_state (skill_id);

CREATE TABLE user_expert_state (
    user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    expert_id uuid NOT NULL REFERENCES experts (id) ON DELETE CASCADE,
    installed boolean NOT NULL DEFAULT false,
    favorited boolean NOT NULL DEFAULT false,
    used_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, expert_id)
);

CREATE INDEX idx_user_expert_state_expert ON user_expert_state (expert_id);

CREATE TABLE skill_bundle (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    description text,
    enabled boolean NOT NULL DEFAULT true,
    created_by_user_id uuid NOT NULL REFERENCES users (id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT skill_bundle_name_key UNIQUE (name),
    CONSTRAINT skill_bundle_name_check CHECK (btrim(name) <> '')
);

CREATE INDEX idx_skill_bundle_enabled ON skill_bundle (enabled);

CREATE TABLE skill_bundle_item (
    bundle_id uuid NOT NULL REFERENCES skill_bundle (id) ON DELETE CASCADE,
    skill_id uuid NOT NULL REFERENCES skills (id) ON DELETE CASCADE,
    position integer NOT NULL CHECK (position >= 0),
    PRIMARY KEY (bundle_id, skill_id)
);

CREATE INDEX idx_skill_bundle_item_skill ON skill_bundle_item (skill_id);
CREATE INDEX idx_skill_bundle_item_position ON skill_bundle_item (bundle_id, position);
