-- 旧版反馈历史迁移 dry-run（只读，不写入）。
-- 用法：psql "$MONKEYAI_DATABASE_URL" -f migrations/000080_reactor_feedback_compat_backfill.dryrun.sql
-- 旧表不存在时，to_regclass 返回 NULL；后续明细查询应跳过。

\echo '== 旧表存在性 =='
SELECT
    to_regclass('feedback_ticket') AS feedback_ticket,
    to_regclass('feedback_comment') AS feedback_comment,
    to_regclass('feedback_event') AS feedback_event,
    to_regclass('feedback_attachment') AS feedback_attachment;

\echo '== 旧工单总量与状态映射 =='
SELECT
    status,
    CASE status
        WHEN '已解决' THEN 'resolved'
        WHEN '已上线' THEN 'resolved'
        WHEN '答复关闭' THEN 'resolved'
        WHEN '已拒绝' THEN 'ignored'
        WHEN '已归档' THEN 'ignored'
        ELSE 'new'
    END AS mapped_state,
    count(*) AS rows
FROM feedback_ticket
GROUP BY status
ORDER BY status;

\echo '== 无法识别的旧状态（会保留在 legacy_payload） =='
SELECT status, count(*) AS rows
FROM feedback_ticket
WHERE status NOT IN ('已提交', '信息不足', '已采纳', '答复关闭', '已归档',
                     '已拒绝', '开发中', '已解决', '已上线')
GROUP BY status
ORDER BY status;

\echo '== 旧类型/严重度分布 =='
SELECT type, count(*) AS rows FROM feedback_ticket GROUP BY type ORDER BY type;
SELECT severity, count(*) AS rows FROM feedback_ticket GROUP BY severity ORDER BY severity;

\echo '== 旧 ID 与 V2 feedbacks 冲突（冲突时迁移会生成新 UUID 并保留 legacy_ticket_id） =='
SELECT count(*) AS conflicts
FROM feedback_ticket ticket
JOIN feedbacks feedback ON feedback.id::text = ticket.id;

\echo '== reporter_uid 无法关联 V2 用户（保留原值，user_id 置空） =='
SELECT count(*) AS rows
FROM feedback_ticket ticket
LEFT JOIN users reporter
    ON reporter.id::text = ticket.reporter_uid
WHERE nullif(btrim(ticket.reporter_uid), '') IS NOT NULL
  AND reporter.id IS NULL;

\echo '== 评论/事件/附件数量 =='
SELECT
    (SELECT count(*) FROM feedback_comment) AS comments,
    (SELECT count(*) FROM feedback_event) AS events,
    (SELECT count(*) FROM feedback_attachment) AS attachments;

\echo '== 附件按 kind/大小/类型分布 =='
SELECT kind, count(*) AS rows, min(size_bytes) AS min_bytes, max(size_bytes) AS max_bytes
FROM feedback_attachment
GROUP BY kind
ORDER BY kind;

SELECT kind, content_type, count(*) AS rows
FROM feedback_attachment
GROUP BY kind, content_type
ORDER BY kind, content_type;

\echo '== 已存在的迁移结果（重复执行前应稳定） =='
SELECT
    (SELECT count(*) FROM feedbacks WHERE legacy_ticket_id IS NOT NULL) AS migrated_tickets,
    (SELECT count(*) FROM feedback_compat_messages WHERE legacy_message_id IS NOT NULL) AS migrated_comments,
    (SELECT count(*) FROM feedback_events WHERE legacy_event_id IS NOT NULL) AS migrated_events,
    (SELECT count(*) FROM feedback_attachments WHERE legacy_attachment_id IS NOT NULL) AS migrated_attachments;
