CREATE TABLE quota_alert_rule (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    scope_type text NOT NULL CHECK (scope_type IN ('all', 'group', 'user')),
    scope_id uuid,
    threshold_percent integer NOT NULL CHECK (threshold_percent BETWEEN 1 AND 100),
    enabled boolean NOT NULL DEFAULT true,
    created_by_user_id uuid REFERENCES users (id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT quota_alert_rule_scope_check CHECK (
        (scope_type = 'all' AND scope_id IS NULL)
        OR (scope_type IN ('group', 'user') AND scope_id IS NOT NULL)
    ),
    CONSTRAINT quota_alert_rule_scope_threshold_key
        UNIQUE (scope_type, scope_id, threshold_percent)
);

-- PostgreSQL 的唯一约束不会把 NULL scope_id 视为相同值，全局规则需额外收敛。
CREATE UNIQUE INDEX quota_alert_rule_all_threshold_key
    ON quota_alert_rule (threshold_percent)
    WHERE scope_type = 'all';

CREATE INDEX quota_alert_rule_enabled_idx
    ON quota_alert_rule (enabled)
    WHERE enabled;

CREATE TABLE quota_alert_event (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    rule_id uuid NOT NULL REFERENCES quota_alert_rule (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id),
    period_start timestamptz NOT NULL,
    threshold_percent integer NOT NULL CHECK (threshold_percent BETWEEN 1 AND 100),
    percent numeric(6, 2) NOT NULL,
    quota numeric(24, 6) NOT NULL,
    balance numeric(24, 6) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    acknowledged_at timestamptz,
    CONSTRAINT quota_alert_event_rule_user_period_threshold_key
        UNIQUE (rule_id, user_id, period_start, threshold_percent)
);

CREATE INDEX quota_alert_event_user_unacknowledged_idx
    ON quota_alert_event (user_id, created_at DESC)
    WHERE acknowledged_at IS NULL;
CREATE INDEX quota_alert_event_created_at_idx
    ON quota_alert_event (created_at DESC);
CREATE INDEX quota_alert_event_rule_idx
    ON quota_alert_event (rule_id);
