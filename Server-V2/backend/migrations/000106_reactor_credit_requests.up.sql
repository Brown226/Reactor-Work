-- Reactor：额度申请与审批。
--
-- 用户额度不足时提交申请，管理员在管理台审批；通过后由 billing 现有
-- 账户写入路径加余额（credit_accounts + credit_ledger_entries），申请行只记录
-- 申请与审批事实，不复制余额。
CREATE TABLE credit_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users (id),
    amount numeric(24, 6) NOT NULL,
    reason text NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    requested_at timestamptz NOT NULL DEFAULT now(),
    reviewed_by_user_id uuid REFERENCES users (id),
    reviewed_at timestamptz,
    review_note text,
    CONSTRAINT credit_requests_amount_check CHECK (amount > 0),
    CONSTRAINT credit_requests_reason_check CHECK (char_length(reason) BETWEEN 1 AND 500),
    CONSTRAINT credit_requests_status_check CHECK (status IN ('pending', 'approved', 'rejected')),
    CONSTRAINT credit_requests_review_check CHECK (
        (status = 'pending' AND reviewed_by_user_id IS NULL AND reviewed_at IS NULL)
        OR (status <> 'pending' AND reviewed_by_user_id IS NOT NULL AND reviewed_at IS NOT NULL)
    ),
    CONSTRAINT credit_requests_review_note_check CHECK (
        review_note IS NULL OR char_length(review_note) <= 500
    )
);

CREATE INDEX credit_requests_status_idx ON credit_requests (status, requested_at DESC);
CREATE INDEX credit_requests_user_idx ON credit_requests (user_id, requested_at DESC);
