-- 回退前必须清理由兼容接口产生的匿名工单和非图片附件，否则结构约束无法恢复。
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM feedbacks WHERE user_id IS NULL) THEN
        RAISE EXCEPTION '存在匿名反馈，无法回退 000079；请先归档或补齐 user_id';
    END IF;
    IF EXISTS (
        SELECT 1 FROM feedback_attachments
        WHERE kind <> 'image' OR width <= 0 OR height <= 0 OR byte_size > 5242880
    ) THEN
        RAISE EXCEPTION '存在日志/非图片附件或超限图片，无法回退 000079；请先导出并清理附件';
    END IF;
END;
$$;

DROP TRIGGER IF EXISTS feedbacks_sync_legacy_status ON feedbacks;
DROP FUNCTION IF EXISTS reactor_feedback_sync_legacy_status();

DROP TABLE IF EXISTS feedback_compat_messages;
DROP TABLE IF EXISTS feedback_events;

DROP INDEX IF EXISTS feedback_attachments_kind_created_at_idx;
DROP INDEX IF EXISTS feedback_attachments_message_id_idx;
DROP INDEX IF EXISTS feedback_attachments_legacy_attachment_id_uidx;

ALTER TABLE feedback_attachments DROP CONSTRAINT IF EXISTS feedback_attachments_height_check;
ALTER TABLE feedback_attachments DROP CONSTRAINT IF EXISTS feedback_attachments_width_check;
ALTER TABLE feedback_attachments DROP CONSTRAINT IF EXISTS feedback_attachments_byte_size_check;
ALTER TABLE feedback_attachments DROP CONSTRAINT IF EXISTS feedback_attachments_kind_check;
ALTER TABLE feedback_attachments ADD CONSTRAINT feedback_attachments_mime_type_check
    CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp'));
ALTER TABLE feedback_attachments ADD CONSTRAINT feedback_attachments_byte_size_check
    CHECK (byte_size > 0 AND byte_size <= 5242880);
ALTER TABLE feedback_attachments ADD CONSTRAINT feedback_attachments_width_check
    CHECK (width > 0);
ALTER TABLE feedback_attachments ADD CONSTRAINT feedback_attachments_height_check
    CHECK (height > 0);

ALTER TABLE feedback_attachments DROP COLUMN IF EXISTS legacy_payload;
ALTER TABLE feedback_attachments DROP COLUMN IF EXISTS legacy_attachment_id;
ALTER TABLE feedback_attachments DROP COLUMN IF EXISTS message_id;
ALTER TABLE feedback_attachments DROP COLUMN IF EXISTS file_name;
ALTER TABLE feedback_attachments DROP COLUMN IF EXISTS kind;

DROP INDEX IF EXISTS feedbacks_unread_created_at_idx;
DROP INDEX IF EXISTS feedbacks_reporter_uid_created_at_idx;
DROP INDEX IF EXISTS feedbacks_device_mid_created_at_idx;
DROP INDEX IF EXISTS feedbacks_legacy_ticket_id_uidx;

ALTER TABLE feedbacks DROP CONSTRAINT IF EXISTS feedbacks_severity_check;
ALTER TABLE feedbacks DROP CONSTRAINT IF EXISTS feedbacks_legacy_type_check;
ALTER TABLE feedbacks DROP CONSTRAINT IF EXISTS feedbacks_legacy_status_check;

ALTER TABLE feedbacks DROP COLUMN IF EXISTS legacy_ticket_id;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS legacy_payload;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS source;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS locale;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS last_user_activity_at;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS unread;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS assignee_display;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS assignee_id;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS device_mid;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS reporter_dept;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS reporter_display;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS reporter_uid;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS environment;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS contact;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS module;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS severity;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS legacy_type;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS legacy_status;
ALTER TABLE feedbacks DROP COLUMN IF EXISTS title;
ALTER TABLE feedbacks ALTER COLUMN user_id SET NOT NULL;

DROP FUNCTION IF EXISTS reactor_feedback_try_uuid(text);
