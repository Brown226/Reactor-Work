CREATE TABLE desktop_policy (
    id int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    policy jsonb NOT NULL CHECK (jsonb_typeof(policy) = 'object'),
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by text
);
