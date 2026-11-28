-- Reactor：把旧版 TS 服务端的反馈历史映射到 V2。
--
-- 幂等口径：
-- - 工单以 legacy_ticket_id 去重；
-- - 评论以旧 message_id 去重；
-- - 事件以旧 event id 去重；
-- - 附件以旧 attachment id 去重。
-- 重复执行只补缺失行，不覆盖已迁移数据。
--
-- 旧表不存在时整段跳过，可在只有 V2 结构的库上正常执行。

DO $$
BEGIN
    IF to_regclass('feedback_ticket') IS NOT NULL THEN
        INSERT INTO feedbacks (
            id, user_id, category, content, rating, platform, client_version, state,
            request_id, idempotency_key, request_hash, created_at, updated_at,
            title, legacy_status, legacy_type, severity, module, contact, environment,
            reporter_uid, reporter_display, reporter_dept, device_mid, assignee_id,
            assignee_display, unread, last_user_activity_at, locale, source,
            legacy_payload, legacy_ticket_id
        )
        SELECT
            CASE
                WHEN reactor_feedback_try_uuid(t.id) IS NOT NULL
                 AND NOT EXISTS (
                     SELECT 1 FROM feedbacks existing
                     WHERE existing.id = reactor_feedback_try_uuid(t.id)
                 )
                THEN reactor_feedback_try_uuid(t.id)
                ELSE gen_random_uuid()
            END,
            reporter.id,
            CASE lower(coalesce(t.type, ''))
                WHEN 'bug' THEN 'bug'
                WHEN 'feature' THEN 'feature'
                WHEN 'performance' THEN 'bug'
                ELSE 'experience'
            END,
            left(coalesce(nullif(t.description, ''), t.title, ''), 5000),
            NULL,
            CASE lower(coalesce(t.environment ->> 'platform', t.environment ->> 'osPlatform', ''))
                WHEN 'desktop' THEN 'desktop'
                WHEN 'win32' THEN 'desktop'
                WHEN 'windows' THEN 'desktop'
                WHEN 'darwin' THEN 'desktop'
                WHEN 'macos' THEN 'desktop'
                WHEN 'linux' THEN 'desktop'
                WHEN 'mobile' THEN 'mobile'
                WHEN 'android' THEN 'mobile'
                WHEN 'ios' THEN 'mobile'
                WHEN 'web' THEN 'web'
                ELSE 'other'
            END,
            left(coalesce(t.environment ->> 'appVersion', t.environment ->> 'version', ''), 64),
            CASE t.status
                WHEN '已解决' THEN 'resolved'
                WHEN '已上线' THEN 'resolved'
                WHEN '答复关闭' THEN 'resolved'
                WHEN '已拒绝' THEN 'ignored'
                WHEN '已归档' THEN 'ignored'
                ELSE 'new'
            END,
            '',
            '',
            'legacy:' || t.id,
            coalesce(t.created_at, now()),
            coalesce(t.updated_at, t.created_at, now()),
            coalesce(nullif(btrim(t.title), ''), left(coalesce(t.description, ''), 80), '历史反馈'),
            CASE
                WHEN t.status IN ('已提交', '信息不足', '已采纳', '答复关闭', '已归档',
                                  '已拒绝', '开发中', '已解决', '已上线')
                THEN t.status
                ELSE NULL
            END,
            CASE
                WHEN lower(t.type) IN ('bug', 'usage', 'feature', 'performance')
                THEN lower(t.type)
                ELSE NULL
            END,
            CASE
                WHEN t.severity IN ('P1-高', 'P2-中', 'P3-低') THEN t.severity
                WHEN t.severity = 'P1' THEN 'P1-高'
                WHEN t.severity = 'P2' THEN 'P2-中'
                WHEN t.severity = 'P3' THEN 'P3-低'
                ELSE NULL
            END,
            t.module,
            t.contact,
            t.environment,
            t.reporter_uid,
            t.reporter_display,
            t.reporter_dept,
            t.device_mid,
            t.assignee_id,
            t.assignee_display,
            coalesce(t.unread, false),
            t.last_user_activity_at,
            t.locale,
            coalesce(t.source, t.environment ->> 'source'),
            to_jsonb(t),
            t.id
        FROM feedback_ticket t
        LEFT JOIN users reporter
            ON reporter.id = reactor_feedback_try_uuid(t.reporter_uid)
        WHERE NOT EXISTS (
            SELECT 1 FROM feedbacks existing
            WHERE existing.legacy_ticket_id = t.id
        );
    END IF;

    IF to_regclass('feedback_comment') IS NOT NULL THEN
        INSERT INTO feedback_compat_messages (
            feedback_id, legacy_message_id, sender_type, author_user_id,
            author_display_name, body, legacy_payload, created_at
        )
        SELECT
            feedback.id,
            comment.message_id,
            CASE
                WHEN lower(comment.sender_type) IN ('staff', 'admin') THEN 'staff'
                ELSE 'user'
            END,
            reactor_feedback_try_uuid(comment.author_user_id),
            comment.author_display_name,
            comment.body,
            to_jsonb(comment),
            coalesce(comment.created_at, now())
        FROM feedback_comment comment
        JOIN feedbacks feedback ON feedback.legacy_ticket_id = comment.ticket_id
        WHERE NOT EXISTS (
            SELECT 1 FROM feedback_compat_messages existing
            WHERE existing.legacy_message_id = comment.message_id
        );
    END IF;

    IF to_regclass('feedback_event') IS NOT NULL THEN
        INSERT INTO feedback_events (
            feedback_id, type, summary, actor_display_name, payload,
            legacy_event_id, created_at
        )
        SELECT
            feedback.id,
            event.type,
            event.summary,
            event.actor_display_name,
            event.payload,
            event.id::text,
            coalesce(event.created_at, now())
        FROM feedback_event event
        JOIN feedbacks feedback ON feedback.legacy_ticket_id = event.ticket_id
        WHERE NOT EXISTS (
            SELECT 1 FROM feedback_events existing
            WHERE existing.legacy_event_id = event.id::text
        );
    END IF;

    IF to_regclass('feedback_attachment') IS NOT NULL THEN
        INSERT INTO feedback_attachments (
            id, feedback_id, object_key, mime_type, byte_size, width, height,
            sha256, state, created_at, kind, file_name, message_id,
            legacy_attachment_id, legacy_payload
        )
        SELECT
            gen_random_uuid(),
            feedback.id,
            'legacy-file:' || coalesce(attachment.stored_name, ''),
            coalesce(nullif(attachment.content_type, ''), 'application/octet-stream'),
            greatest(coalesce(attachment.size_bytes, 0), 1),
            0,
            0,
            CASE
                WHEN attachment.sha256 ~ '^[0-9a-f]{64}$' THEN attachment.sha256
                ELSE repeat('0', 64)
            END,
            'failed',
            coalesce(attachment.created_at, now()),
            CASE
                WHEN attachment.kind IN ('log', 'image', 'other') THEN attachment.kind
                ELSE 'other'
            END,
            coalesce(attachment.file_name, ''),
            attachment.message_id,
            attachment.id::text,
            to_jsonb(attachment)
        FROM feedback_attachment attachment
        JOIN feedbacks feedback ON feedback.legacy_ticket_id = attachment.ticket_id
        WHERE NOT EXISTS (
            SELECT 1 FROM feedback_attachments existing
            WHERE existing.legacy_attachment_id = attachment.id::text
        );
    END IF;
END;
$$;
