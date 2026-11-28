CREATE TABLE desktop_audit_event (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id text NOT NULL UNIQUE,
    ts timestamptz NOT NULL,
    received_at timestamptz NOT NULL DEFAULT now(),
    user_id text NOT NULL,
    session_id text,
    session_type text,
    action text NOT NULL,
    tool_name text,
    target text,
    outcome text,
    approval_decision text,
    policy_mode text,
    duration_ms integer,
    error_code text,
    summary text,
    model text,
    provider text,
    input_tokens bigint,
    output_tokens bigint,
    total_tokens bigint,
    cost numeric(16, 6),
    currency text,
    details jsonb,
    CONSTRAINT desktop_audit_summary_short CHECK (summary IS NULL OR char_length(summary) <= 500)
);

CREATE INDEX idx_desktop_audit_user_ts ON desktop_audit_event (user_id, ts DESC);
CREATE INDEX idx_desktop_audit_ts ON desktop_audit_event (ts DESC);
CREATE INDEX idx_desktop_audit_action ON desktop_audit_event (action);
