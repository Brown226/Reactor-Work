BEGIN;

CREATE TABLE reactor_kb_publications (
    kb_id uuid PRIMARY KEY REFERENCES knowledge_bases (id) ON DELETE CASCADE,
    is_public boolean NOT NULL DEFAULT false,
    review_status text NOT NULL DEFAULT 'none',
    pending_action text,
    submitted_at timestamptz,
    reviewed_by_user_id uuid REFERENCES users (id),
    reviewed_at timestamptz,
    review_comment text NOT NULL DEFAULT '',
    published_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT reactor_kb_publications_review_status_check CHECK (
        review_status IN ('none', 'pending', 'approved', 'rejected')
    ),
    CONSTRAINT reactor_kb_publications_pending_action_check CHECK (
        pending_action IS NULL OR pending_action IN ('publish', 'unpublish')
    ),
    CONSTRAINT reactor_kb_publications_pending_state_check CHECK (
        (review_status = 'pending') = (pending_action IS NOT NULL)
    ),
    CONSTRAINT reactor_kb_publications_published_at_check CHECK (
        published_at IS NULL OR is_public
    )
);

CREATE INDEX reactor_kb_publications_public_idx
    ON reactor_kb_publications (published_at DESC, kb_id)
    WHERE is_public;

CREATE INDEX reactor_kb_publications_pending_idx
    ON reactor_kb_publications (submitted_at, kb_id)
    WHERE review_status = 'pending';

COMMIT;
