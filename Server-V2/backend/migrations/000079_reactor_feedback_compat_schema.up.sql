-- Reactor：旧版反馈工单兼容结构。
--
-- 设计口径：
-- 1. feedbacks.state 仍是 V2 内部 5 态；旧版 9 态原值写入 legacy_status，
--    二者由 reactor_feedback_sync_legacy_status 触发器保持一致。
-- 2. 匿名反馈没有 V2 用户，因此 user_id 允许为空；带 token 的提交仍写 user_id。
-- 3. 旧评论/匿名补充单独放 feedback_compat_messages，不改 feedback_messages 事实表。
-- 4. 旧附件元数据进 feedback_attachments，字节通过旧目录回退或对象存储读取。

ALTER TABLE feedbacks ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS title text NOT NULL DEFAULT '';
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS legacy_status text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS legacy_type text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS severity text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS module text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS contact text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS environment jsonb;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS reporter_uid text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS reporter_display text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS reporter_dept text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS device_mid text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS assignee_id text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS assignee_display text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS unread boolean NOT NULL DEFAULT false;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS last_user_activity_at timestamptz;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS locale text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS legacy_payload jsonb;
ALTER TABLE feedbacks ADD COLUMN IF NOT EXISTS legacy_ticket_id text;

ALTER TABLE feedbacks DROP CONSTRAINT IF EXISTS feedbacks_legacy_status_check;
ALTER TABLE feedbacks ADD CONSTRAINT feedbacks_legacy_status_check CHECK (
    legacy_status IS NULL OR legacy_status IN (
        '已提交', '信息不足', '已采纳', '答复关闭', '已归档',
        '已拒绝', '开发中', '已解决', '已上线'
    )
);
ALTER TABLE feedbacks DROP CONSTRAINT IF EXISTS feedbacks_legacy_type_check;
ALTER TABLE feedbacks ADD CONSTRAINT feedbacks_legacy_type_check CHECK (
    legacy_type IS NULL OR legacy_type IN ('bug', 'usage', 'feature', 'performance')
);
ALTER TABLE feedbacks DROP CONSTRAINT IF EXISTS feedbacks_severity_check;
ALTER TABLE feedbacks ADD CONSTRAINT feedbacks_severity_check CHECK (
    severity IS NULL OR severity IN ('P1-高', 'P2-中', 'P3-低')
);

CREATE UNIQUE INDEX IF NOT EXISTS feedbacks_legacy_ticket_id_uidx
    ON feedbacks (legacy_ticket_id)
    WHERE legacy_ticket_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS feedbacks_device_mid_created_at_idx
    ON feedbacks (device_mid, created_at DESC)
    WHERE device_mid IS NOT NULL AND device_mid <> '';
CREATE INDEX IF NOT EXISTS feedbacks_reporter_uid_created_at_idx
    ON feedbacks (reporter_uid, created_at DESC)
    WHERE reporter_uid IS NOT NULL AND reporter_uid <> '';
CREATE INDEX IF NOT EXISTS feedbacks_unread_created_at_idx
    ON feedbacks (unread, created_at DESC)
    WHERE unread = true;

CREATE TABLE IF NOT EXISTS feedback_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    feedback_id uuid NOT NULL REFERENCES feedbacks (id) ON DELETE CASCADE,
    type text NOT NULL,
    summary text NOT NULL,
    actor_user_id uuid,
    actor_display_name text,
    payload jsonb,
    legacy_event_id text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS feedback_events_legacy_event_id_uidx
    ON feedback_events (legacy_event_id)
    WHERE legacy_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS feedback_events_feedback_created_at_idx
    ON feedback_events (feedback_id, created_at, id);

CREATE TABLE IF NOT EXISTS feedback_compat_messages (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    feedback_id uuid NOT NULL REFERENCES feedbacks (id) ON DELETE CASCADE,
    legacy_message_id text,
    sender_type text NOT NULL CHECK (sender_type IN ('user', 'staff')),
    author_user_id uuid,
    author_display_name text,
    body text NOT NULL,
    legacy_payload jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS feedback_compat_messages_legacy_message_id_uidx
    ON feedback_compat_messages (legacy_message_id)
    WHERE legacy_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS feedback_compat_messages_feedback_created_at_idx
    ON feedback_compat_messages (feedback_id, created_at, id);

ALTER TABLE feedback_attachments ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'image';
ALTER TABLE feedback_attachments ADD COLUMN IF NOT EXISTS file_name text NOT NULL DEFAULT '';
ALTER TABLE feedback_attachments ADD COLUMN IF NOT EXISTS message_id text;
ALTER TABLE feedback_attachments ADD COLUMN IF NOT EXISTS legacy_attachment_id text;
ALTER TABLE feedback_attachments ADD COLUMN IF NOT EXISTS legacy_payload jsonb;

ALTER TABLE feedback_attachments DROP CONSTRAINT IF EXISTS feedback_attachments_kind_check;
ALTER TABLE feedback_attachments ADD CONSTRAINT feedback_attachments_kind_check
    CHECK (kind IN ('log', 'image', 'other'));
-- 旧版日志、压缩包和 PDF 不走图片校验；类型白名单由应用层按 kind/后缀执行。
ALTER TABLE feedback_attachments DROP CONSTRAINT IF EXISTS feedback_attachments_mime_type_check;
ALTER TABLE feedback_attachments DROP CONSTRAINT IF EXISTS feedback_attachments_byte_size_check;
ALTER TABLE feedback_attachments ADD CONSTRAINT feedback_attachments_byte_size_check
    CHECK (byte_size > 0);
ALTER TABLE feedback_attachments DROP CONSTRAINT IF EXISTS feedback_attachments_width_check;
ALTER TABLE feedback_attachments DROP CONSTRAINT IF EXISTS feedback_attachments_height_check;
ALTER TABLE feedback_attachments ADD CONSTRAINT feedback_attachments_width_check
    CHECK (width >= 0);
ALTER TABLE feedback_attachments ADD CONSTRAINT feedback_attachments_height_check
    CHECK (height >= 0);

CREATE UNIQUE INDEX IF NOT EXISTS feedback_attachments_legacy_attachment_id_uidx
    ON feedback_attachments (legacy_attachment_id)
    WHERE legacy_attachment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS feedback_attachments_message_id_idx
    ON feedback_attachments (feedback_id, message_id)
    WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS feedback_attachments_kind_created_at_idx
    ON feedback_attachments (kind, created_at);

-- 旧数据可能把非 UUID 文本放在 UUID 语义字段里；迁移时安全转换，失败即 NULL。
CREATE OR REPLACE FUNCTION reactor_feedback_try_uuid(value text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
    IF value IS NULL OR btrim(value) = '' THEN
        RETURN NULL;
    END IF;
    RETURN value::uuid;
EXCEPTION WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$$;

-- V2 核心管理接口只改 state 时，同步旧版展示状态。
-- 兼容管理接口会同时显式写 legacy_status；此时不覆盖调用方选择的目标状态。
CREATE OR REPLACE FUNCTION reactor_feedback_sync_legacy_status()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.state IS DISTINCT FROM OLD.state
       AND NEW.legacy_status IS NOT DISTINCT FROM OLD.legacy_status THEN
        NEW.legacy_status := CASE NEW.state
            WHEN 'resolved' THEN '已解决'
            WHEN 'ignored' THEN '已拒绝'
            ELSE '已提交'
        END;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS feedbacks_sync_legacy_status ON feedbacks;
CREATE TRIGGER feedbacks_sync_legacy_status
    BEFORE UPDATE OF state ON feedbacks
    FOR EACH ROW
    EXECUTE FUNCTION reactor_feedback_sync_legacy_status();
