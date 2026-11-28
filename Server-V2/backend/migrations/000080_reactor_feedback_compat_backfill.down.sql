-- 只删除迁移出来的兼容行；旧表、旧文件和 V2 原生反馈不动。
DELETE FROM feedback_attachments WHERE legacy_attachment_id IS NOT NULL;
DELETE FROM feedback_compat_messages WHERE legacy_message_id IS NOT NULL;
DELETE FROM feedback_events WHERE legacy_event_id IS NOT NULL;
DELETE FROM feedbacks WHERE legacy_ticket_id IS NOT NULL;
