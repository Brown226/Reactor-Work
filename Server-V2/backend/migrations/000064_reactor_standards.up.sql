-- Reactor：标准规范清单（治理数据）。
-- 唯一性按（编号, 名称）而不是只按编号：同一编号在源清单里可能包含现行与废止多版本行。
CREATE TABLE standard (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    standard_no text NOT NULL,
    standard_name text NOT NULL,
    status text NOT NULL DEFAULT 'current'
        CHECK (status IN ('current', 'upcoming', 'abolished', 'unknown')),
    category text,
    publish_date date,
    implement_date date,
    abolish_date date,
    replace_info text,
    ident text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX uq_standard_no_name ON standard (standard_no, standard_name);
CREATE INDEX idx_standard_status ON standard (status, standard_no);
CREATE INDEX idx_standard_category ON standard (category);
