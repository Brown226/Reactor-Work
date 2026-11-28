CREATE TABLE feedback_messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    feedback_id uuid NOT NULL REFERENCES feedbacks (id) ON DELETE CASCADE,
    author_user_id uuid NOT NULL REFERENCES users (id),
    author_role text NOT NULL CHECK (author_role IN ('user', 'admin')),
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX feedback_messages_feedback_created_at_idx
    ON feedback_messages (feedback_id, created_at, id);
