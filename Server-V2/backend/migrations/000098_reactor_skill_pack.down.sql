ALTER TABLE skills DROP COLUMN package_contents;
ALTER TABLE skills DROP COLUMN package_kind;

-- 恢复套件表（数据不可恢复，仅恢复结构）。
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
