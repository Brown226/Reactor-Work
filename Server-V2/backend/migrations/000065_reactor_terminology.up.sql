-- Reactor：术语白名单（治理数据）。内置词条由服务启动时幂等 seed，is_builtin 行不可删除。
CREATE TABLE terminology (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    term text NOT NULL,
    category text NOT NULL DEFAULT '自定义',
    aliases text,
    is_builtin boolean NOT NULL DEFAULT false,
    created_by text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_terminology_term_category ON terminology (term, category);
CREATE INDEX idx_terminology_category ON terminology (category, term);
CREATE INDEX idx_terminology_updated_at ON terminology (updated_at);
