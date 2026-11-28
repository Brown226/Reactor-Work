-- Reactor：规范库与条文。管理面写入，Agent 面只下发 published 库中 enabled 的条文。
CREATE TABLE rule_library (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    description text,
    source_file_name text,
    status text NOT NULL DEFAULT 'draft'
        CHECK (status IN ('draft', 'published', 'archived')),
    standard_no text,
    created_by text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_rule_library_name ON rule_library (name);
CREATE INDEX idx_rule_library_status ON rule_library (status);

CREATE TABLE rule_library_item (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    library_id bigint NOT NULL REFERENCES rule_library(id) ON DELETE CASCADE,
    rule_code text,
    rule_name text,
    category text,
    clause_text text,
    check_prompt text,
    severity text NOT NULL DEFAULT 'warning'
        CHECK (severity IN ('error', 'warning', 'info')),
    mandatory text NOT NULL DEFAULT 'mandatory'
        CHECK (mandatory IN ('mandatory', 'guidance')),
    source_location text,
    clause_hash text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_rule_library_item_hash
    ON rule_library_item (library_id, clause_hash);
CREATE INDEX idx_rule_library_item_library
    ON rule_library_item (library_id, enabled);
