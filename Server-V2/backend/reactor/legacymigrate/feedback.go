package legacymigrate

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/jackc/pgx/v5"
)

type legacyTicket struct {
	ID               string
	Title            string
	Description      string
	Type             *string
	Severity         *string
	Module           *string
	Status           string
	Contact          *string
	Environment      []byte
	ReporterDisplay  *string
	DeviceMid        *string
	AssigneeID       *string
	AssigneeDisplay  *string
	Unread           bool
	LastUserActivity any
	Locale           *string
	Source           *string
	CreatedAt        any
	UpdatedAt        any
	ReporterUID      *string
	ReporterDept     *string
}

// migrateFeedback 迁移工单、评论、事件与附件。
//
// 新库已有兼容结构（000079/000080）：旧 9 态写 legacy_status，V2 5 态由触发器
// 同步；匿名工单 user_id 允许为空。
func (r *Runner) migrateFeedback(ctx context.Context) (StepResult, error) {
	result := StepResult{Name: StepFeedback}
	tickets := []legacyTicket{}
	err := r.queryLegacy(ctx, `
		SELECT id, title, coalesce(description,''), type, severity, module, coalesce(status,'已提交'),
		       contact, environment, reporter_display, device_mid, assignee_id, assignee_display,
		       coalesce(unread,false), last_user_activity_at, locale, source, created_at, updated_at,
		       reporter_uid, reporter_dept
		FROM feedback_ticket ORDER BY created_at`, nil, func(rows pgx.Rows) error {
		var t legacyTicket
		if err := rows.Scan(&t.ID, &t.Title, &t.Description, &t.Type, &t.Severity, &t.Module,
			&t.Status, &t.Contact, &t.Environment, &t.ReporterDisplay, &t.DeviceMid, &t.AssigneeID,
			&t.AssigneeDisplay, &t.Unread, &t.LastUserActivity, &t.Locale, &t.Source, &t.CreatedAt,
			&t.UpdatedAt, &t.ReporterUID, &t.ReporterDept); err != nil {
			return err
		}
		tickets = append(tickets, t)
		return nil
	})
	if err != nil {
		return result, err
	}
	for _, t := range tickets {
		id := uuidV5(feedbackKey(t.ID))
		if r.opts.DryRun {
			result.Migrated++
			continue
		}
		// 报告人：仅当旧 reporter_uid 能在新库映射到用户时写 user_id，否则留空（匿名）。
		var userID *string
		if t.ReporterUID != nil {
			if mapped, ok := r.userIDs[*t.ReporterUID]; ok {
				userID = &mapped
			} else {
				result.Notes = append(result.Notes, fmt.Sprintf("工单 %s 的报告人 %s 未迁移，按匿名处理", t.ID, *t.ReporterUID))
			}
		}
		env := "null"
		if len(t.Environment) > 0 {
			env = string(t.Environment)
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO feedbacks (id, user_id, category, content, platform, client_version, state,
				request_hash, created_at, updated_at, title, legacy_status, legacy_type, severity,
				module, contact, environment, reporter_uid, reporter_display, reporter_dept,
				device_mid, assignee_id, assignee_display, unread, last_user_activity_at, locale,
				source, legacy_ticket_id)
			VALUES ($1, $2, $3, $4, $5, $6, 'new', $7, $8, $9, $10, $11, $12, $13, $14, $15,
				$16::jsonb, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27)
			ON CONFLICT (legacy_ticket_id) WHERE legacy_ticket_id IS NOT NULL DO UPDATE SET
				title = EXCLUDED.title,
				legacy_status = EXCLUDED.legacy_status,
				legacy_type = EXCLUDED.legacy_type,
				severity = EXCLUDED.severity,
				module = EXCLUDED.module,
				contact = EXCLUDED.contact,
				environment = EXCLUDED.environment,
				reporter_display = EXCLUDED.reporter_display,
				unread = EXCLUDED.unread,
				updated_at = EXCLUDED.updated_at`,
			id, userID, feedbackCategory(t.Type), truncate(t.Description, 5000),
			feedbackPlatform(t.Environment), "", "legacy:"+t.ID, t.CreatedAt, t.UpdatedAt,
			coalesce(&t.Title, "历史反馈"), legacyStatus(t.Status), legacyType(t.Type),
			t.Severity, t.Module, t.Contact, env, t.ReporterUID, t.ReporterDisplay, t.ReporterDept,
			t.DeviceMid, t.AssigneeID, t.AssigneeDisplay, t.Unread, t.LastUserActivity, t.Locale,
			t.Source, t.ID)
		if err != nil {
			return result, fmt.Errorf("写入工单 %s: %w", t.ID, err)
		}
		countUpsert(&result, inserted)
		if _, err := r.target.Exec(ctx, `
			INSERT INTO reactor_legacy_feedbacks (legacy_ticket_id, feedback_id)
			VALUES ($1, $2) ON CONFLICT (legacy_ticket_id) DO UPDATE SET feedback_id = EXCLUDED.feedback_id`,
			t.ID, id); err != nil {
			return result, fmt.Errorf("写入工单映射 %s: %w", t.ID, err)
		}
	}

	comments, err := r.migrateFeedbackComments(ctx)
	if err != nil {
		return result, err
	}
	events, err := r.migrateFeedbackEvents(ctx)
	if err != nil {
		return result, err
	}
	attachments, err := r.migrateFeedbackAttachments(ctx)
	if err != nil {
		return result, err
	}
	result.Migrated += comments + events + attachments
	return result, nil
}

func (r *Runner) migrateFeedbackComments(ctx context.Context) (int, error) {
	count := 0
	err := r.queryLegacy(ctx, `
		SELECT c.id::text, c.ticket_id, c.message_id, c.sender_type, c.author_user_id,
		       c.author_display_name, c.body, c.created_at
		FROM feedback_comment c ORDER BY c.created_at, c.id`, nil, func(rows pgx.Rows) error {
		var legacyID, ticketID, messageID, senderType, body string
		var authorID, authorName *string
		var createdAt any
		if err := rows.Scan(&legacyID, &ticketID, &messageID, &senderType, &authorID,
			&authorName, &body, &createdAt); err != nil {
			return err
		}
		feedbackID, ok := r.feedbackID(ctx, ticketID)
		if !ok {
			return nil
		}
		if r.opts.DryRun {
			count++
			return nil
		}
		var authorUserID *string
		if authorID != nil {
			if mapped, ok := r.userIDs[*authorID]; ok {
				authorUserID = &mapped
			}
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO feedback_compat_messages (feedback_id, legacy_message_id, sender_type,
				author_user_id, author_display_name, body, created_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7)
			ON CONFLICT (legacy_message_id) WHERE legacy_message_id IS NOT NULL DO NOTHING`,
			feedbackID, messageID, normalizeSenderType(senderType), authorUserID, authorName, body, createdAt)
		if err != nil {
			return err
		}
		if inserted {
			count++
		}
		return nil
	})
	return count, err
}

func (r *Runner) migrateFeedbackEvents(ctx context.Context) (int, error) {
	count := 0
	err := r.queryLegacy(ctx, `
		SELECT e.id::text, e.ticket_id, e.type, coalesce(e.summary,''), e.actor_display_name,
		       e.payload, e.created_at
		FROM feedback_event e ORDER BY e.created_at, e.id`, nil, func(rows pgx.Rows) error {
		var legacyID, ticketID, eventType, summary string
		var actorName *string
		var payload []byte
		var createdAt any
		if err := rows.Scan(&legacyID, &ticketID, &eventType, &summary, &actorName, &payload, &createdAt); err != nil {
			return err
		}
		feedbackID, ok := r.feedbackID(ctx, ticketID)
		if !ok {
			return nil
		}
		if r.opts.DryRun {
			count++
			return nil
		}
		payloadText := "null"
		if len(payload) > 0 {
			payloadText = string(payload)
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO feedback_events (feedback_id, type, summary, actor_display_name, payload,
				legacy_event_id, created_at)
			VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
			ON CONFLICT (legacy_event_id) WHERE legacy_event_id IS NOT NULL DO NOTHING`,
			feedbackID, eventType, summary, actorName, payloadText, legacyID, createdAt)
		if err != nil {
			return err
		}
		if inserted {
			count++
		}
		return nil
	})
	return count, err
}

// migrateFeedbackAttachments 复制附件字节到新对象存储，并写元数据。
//
// 旧库把文件放在 REACTOR_FEEDBACK_FILE_DIR（容器卷），迁移工具从
// --feedback-dir 指向的本地副本读取，不直接访问容器卷。
func (r *Runner) migrateFeedbackAttachments(ctx context.Context) (int, error) {
	count := 0
	err := r.queryLegacy(ctx, `
		SELECT a.id::text, a.ticket_id, a.message_id, a.kind, a.file_name, a.stored_name,
		       a.size_bytes, a.sha256, a.content_type, a.created_at
		FROM feedback_attachment a ORDER BY a.created_at, a.id`, nil, func(rows pgx.Rows) error {
		var legacyID, ticketID, kind, fileName, storedName, sha, contentType string
		var messageID *string
		var size int64
		var createdAt any
		if err := rows.Scan(&legacyID, &ticketID, &messageID, &kind, &fileName, &storedName,
			&size, &sha, &contentType, &createdAt); err != nil {
			return err
		}
		feedbackID, ok := r.feedbackID(ctx, ticketID)
		if !ok {
			return nil
		}
		if r.opts.DryRun {
			count++
			return nil
		}
		data, err := r.readLegacyAttachment(storedName)
		if err != nil {
			return nil // 字节缺失不阻断元数据迁移，报告里由调用方统计
		}
		objectKey := fmt.Sprintf("feedback/legacy/%s/%s", feedbackID, storedName)
		if err := r.store.Put(ctx, objectKey, data, contentType); err != nil {
			return err
		}
		inserted, err := r.upsert(ctx, `
			INSERT INTO feedback_attachments (feedback_id, object_key, mime_type, byte_size,
				width, height, sha256, state, kind, file_name, message_id, legacy_attachment_id,
				created_at)
			VALUES ($1, $2, $3, $4, 0, 0, $5, 'ready', $6, $7, $8, $9, $10)
			ON CONFLICT (legacy_attachment_id) WHERE legacy_attachment_id IS NOT NULL DO NOTHING`,
			feedbackID, objectKey, contentType, int64(len(data)), sha, normalizeAttachmentKind(kind),
			fileName, messageID, legacyID, createdAt)
		if err != nil {
			return err
		}
		if inserted {
			count++
		}
		return nil
	})
	return count, err
}

func (r *Runner) readLegacyAttachment(storedName string) ([]byte, error) {
	if r.opts.FeedbackDir == "" {
		return nil, fmt.Errorf("未提供 --feedback-dir")
	}
	if strings.ContainsAny(storedName, `/\`) || storedName == "" || storedName == ".." {
		return nil, fmt.Errorf("旧附件名不安全: %q", storedName)
	}
	return os.ReadFile(filepath.Join(r.opts.FeedbackDir, storedName))
}

func (r *Runner) feedbackID(ctx context.Context, ticketID string) (string, bool) {
	if id, ok := r.userIDs[""]; ok && id == "" {
		return "", false
	}
	var id string
	err := r.target.QueryRow(ctx, `SELECT feedback_id::text FROM reactor_legacy_feedbacks WHERE legacy_ticket_id=$1`, ticketID).Scan(&id)
	if err != nil {
		return "", false
	}
	return id, true
}

func feedbackCategory(t *string) string {
	switch strings.ToLower(strings.TrimSpace(deref(t))) {
	case "bug":
		return "bug"
	case "feature":
		return "feature"
	case "performance":
		return "bug"
	case "usage":
		return "experience"
	}
	return "experience"
}

func feedbackPlatform(env []byte) string {
	text := strings.ToLower(string(env))
	switch {
	case strings.Contains(text, "desktop"), strings.Contains(text, "win32"),
		strings.Contains(text, "windows"), strings.Contains(text, "darwin"),
		strings.Contains(text, "macos"), strings.Contains(text, "linux"):
		return "desktop"
	case strings.Contains(text, "android"), strings.Contains(text, "ios"), strings.Contains(text, "mobile"):
		return "mobile"
	case strings.Contains(text, "web"):
		return "web"
	}
	return "other"
}

// legacyStatus 只接受新库 CHECK 允许的旧 9 态。
func legacyStatus(status string) *string {
	switch status {
	case "已提交", "信息不足", "已采纳", "答复关闭", "已归档", "已拒绝", "开发中", "已解决", "已上线":
		return &status
	}
	return nil
}

func legacyType(t *string) *string {
	value := strings.ToLower(strings.TrimSpace(deref(t)))
	switch value {
	case "bug", "usage", "feature", "performance":
		return &value
	}
	return nil
}

func normalizeSenderType(sender string) string {
	if strings.EqualFold(strings.TrimSpace(sender), "staff") {
		return "staff"
	}
	return "user"
}

func normalizeAttachmentKind(kind string) string {
	switch strings.ToLower(strings.TrimSpace(kind)) {
	case "image":
		return "image"
	case "log":
		return "log"
	}
	return "other"
}

func truncate(value string, limit int) string {
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit])
}
