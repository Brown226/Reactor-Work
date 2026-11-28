BEGIN;

CREATE TABLE reactor_kb_join_applications (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kb_id uuid NOT NULL REFERENCES knowledge_bases (id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users (id),
    reason text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'pending',
    reviewed_by_user_id uuid REFERENCES users (id),
    reviewed_at timestamptz,
    review_comment text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT reactor_kb_join_applications_status_check CHECK (
        status IN ('pending', 'approved', 'rejected')
    ),
    CONSTRAINT reactor_kb_join_applications_review_state_check CHECK (
        (
            status = 'pending'
            AND reviewed_by_user_id IS NULL
            AND reviewed_at IS NULL
        )
        OR (
            status IN ('approved', 'rejected')
            AND reviewed_by_user_id IS NOT NULL
            AND reviewed_at IS NOT NULL
        )
    )
);

CREATE UNIQUE INDEX reactor_kb_join_applications_pending_key
    ON reactor_kb_join_applications (kb_id, user_id)
    WHERE status = 'pending';

CREATE INDEX reactor_kb_join_applications_user_idx
    ON reactor_kb_join_applications (user_id, created_at DESC);

CREATE INDEX reactor_kb_join_applications_kb_idx
    ON reactor_kb_join_applications (kb_id, status, created_at DESC);

COMMIT;
