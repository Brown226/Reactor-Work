package migrations

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func TestFeedbackCompatMigrationMapsLegacyDataIdempotently(t *testing.T) {
	dsn := os.Getenv("MONKEYAI_TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("设置 MONKEYAI_TEST_DATABASE_URL 运行反馈兼容迁移测试")
	}
	ctx := t.Context()
	root, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_feedback_migration_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	quoted := pgx.Identifier{schema}.Sanitize()
	if _, err := root.Exec(ctx, "CREATE SCHEMA "+quoted); err != nil {
		_ = root.Close(ctx)
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := root.Exec(context.Background(), "DROP SCHEMA "+quoted+" CASCADE"); err != nil {
			t.Errorf("清理测试 schema: %v", err)
		}
		_ = root.Close(context.Background())
	})
	config, err := pgx.ParseConfig(dsn)
	if err != nil {
		t.Fatal(err)
	}
	config.RuntimeParams["search_path"] = schema
	conn, err := pgx.ConnectConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)

	apply := func(sql string, args ...any) {
		t.Helper()
		if _, err := conn.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("执行 SQL 失败: %v\n%s", err, sql)
		}
	}
	applyFile := func(name string) {
		t.Helper()
		data, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		apply(string(data))
	}

	userID := uuid.NewString()
	apply(`
		CREATE TABLE users (
			id uuid PRIMARY KEY,
			name text NOT NULL DEFAULT '',
			email text NOT NULL DEFAULT ''
		);
		CREATE TABLE feedback_ticket (
			id text PRIMARY KEY,
			title text NOT NULL,
			description text NOT NULL,
			type text NOT NULL,
			severity text,
			module text,
			status text NOT NULL DEFAULT '已提交',
			contact text,
			reporter_uid text,
			reporter_dept text,
			environment jsonb,
			reporter_display text,
			device_mid text,
			assignee_id text,
			assignee_display text,
			unread boolean NOT NULL DEFAULT false,
			last_user_activity_at timestamptz,
			locale text,
			source text,
			created_at timestamptz NOT NULL DEFAULT now(),
			updated_at timestamptz NOT NULL DEFAULT now()
		);
		CREATE TABLE feedback_comment (
			id bigserial PRIMARY KEY,
			ticket_id text NOT NULL,
			message_id text NOT NULL,
			sender_type text NOT NULL DEFAULT 'user',
			author_user_id text,
			author_display_name text,
			body text NOT NULL,
			created_at timestamptz NOT NULL DEFAULT now()
		);
		CREATE TABLE feedback_event (
			id bigserial PRIMARY KEY,
			ticket_id text NOT NULL,
			type text NOT NULL,
			summary text NOT NULL,
			actor_display_name text,
			payload jsonb,
			created_at timestamptz NOT NULL DEFAULT now()
		);
		CREATE TABLE feedback_attachment (
			id bigserial PRIMARY KEY,
			ticket_id text NOT NULL,
			message_id text,
			kind text NOT NULL,
			file_name text NOT NULL,
			stored_name text NOT NULL,
			size_bytes bigint NOT NULL,
			sha256 text NOT NULL,
			content_type text,
			created_at timestamptz NOT NULL DEFAULT now()
		);
	`)
	apply(`INSERT INTO users (id, name, email) VALUES ($1, '历史用户', 'legacy@example.test')`, userID)
	ticketOne := uuid.NewString()
	ticketTwo := uuid.NewString()
	apply(`INSERT INTO feedback_ticket (
		id, title, description, type, severity, module, status, contact, reporter_uid,
		reporter_dept, environment, reporter_display, device_mid, assignee_id,
		assignee_display, unread, last_user_activity_at, locale, source, created_at, updated_at)
		VALUES ($1, '已归档性能问题', '播放卡顿', 'performance', 'P1', '模型调用报错', '已归档',
			'user@example.test', $2, '总部/产品部', '{"osPlatform":"darwin","appVersion":"9.9.9","source":"desktop"}',
			'历史用户', 'device-legacy-1', 'admin-1', '管理员', true, now() - interval '1 hour',
			'zh-CN', 'desktop', now() - interval '2 days', now() - interval '1 day')`,
		ticketOne, userID)
	apply(`INSERT INTO feedback_ticket (
		id, title, description, type, severity, module, status, reporter_uid, environment,
		created_at, updated_at)
		VALUES ($1, '未知状态工单', '旧状态无法识别', 'usage', NULL, NULL, '待确认', 'legacy-user-2',
			'{"osPlatform":"windows","source":"cli"}', now() - interval '3 days', now() - interval '2 days')`,
		ticketTwo)
	apply(`INSERT INTO feedback_comment (ticket_id, message_id, sender_type, author_user_id,
		author_display_name, body, created_at)
		VALUES ($1, 'message-legacy-1', 'staff', $2, '客服甲', '已经收到', now() - interval '1 day')`,
		ticketOne, userID)
	apply(`INSERT INTO feedback_event (ticket_id, type, summary, actor_display_name, payload,
		created_at) VALUES ($1, 'status_changed', '状态：已提交 → 已归档', '管理员',
		'{"from":"已提交","to":"已归档"}', now() - interval '1 day')`, ticketOne)
	apply(`INSERT INTO feedback_attachment (ticket_id, message_id, kind, file_name, stored_name,
		size_bytes, sha256, content_type, created_at)
		VALUES ($1, NULL, 'log', 'diagnostic.log', 'legacy-file.log', 1024, $2, 'text/plain',
		now() - interval '1 day')`, ticketOne, strings.Repeat("a", 64))

	applyFile("000009_feedbacks.up.sql")
	applyFile("000072_reactor_feedback_messages.up.sql")
	applyFile("000079_reactor_feedback_compat_schema.up.sql")
	applyFile("000080_reactor_feedback_compat_backfill.up.sql")
	applyFile("000080_reactor_feedback_compat_backfill.up.sql")

	var feedbackCount, messageCount, eventCount, attachmentCount int
	apply(`SELECT 1`)
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM feedbacks").Scan(&feedbackCount); err != nil {
		t.Fatal(err)
	}
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM feedback_compat_messages").Scan(&messageCount); err != nil {
		t.Fatal(err)
	}
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM feedback_events").Scan(&eventCount); err != nil {
		t.Fatal(err)
	}
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM feedback_attachments").Scan(&attachmentCount); err != nil {
		t.Fatal(err)
	}
	if feedbackCount != 2 || messageCount != 1 || eventCount != 1 || attachmentCount != 1 {
		t.Fatalf("重复迁移计数错误: feedbacks=%d messages=%d events=%d attachments=%d",
			feedbackCount, messageCount, eventCount, attachmentCount)
	}

	var category, state, legacyType, legacyStatus, severity, platform, clientVersion, source string
	var storedUserID *string
	var unread bool
	var rawStatus string
	if err := conn.QueryRow(ctx, `SELECT category, state, legacy_type, legacy_status, severity,
		platform, client_version, coalesce(source, ''), user_id::text, unread,
		legacy_payload ->> 'status'
		FROM feedbacks WHERE legacy_ticket_id = $1`, ticketOne,
	).Scan(&category, &state, &legacyType, &legacyStatus, &severity, &platform,
		&clientVersion, &source, &storedUserID, &unread, &rawStatus); err != nil {
		t.Fatal(err)
	}
	if category != "bug" || state != "ignored" || legacyType != "performance" ||
		legacyStatus != "已归档" || severity != "P1-高" || platform != "desktop" ||
		clientVersion != "9.9.9" || source != "desktop" || storedUserID == nil ||
		*storedUserID != userID || !unread || rawStatus != "已归档" {
		t.Fatalf("旧工单映射错误: category=%s state=%s type=%s status=%s severity=%s platform=%s version=%s source=%s user=%v unread=%v raw=%s",
			category, state, legacyType, legacyStatus, severity, platform, clientVersion, source,
			storedUserID, unread, rawStatus)
	}
	var unknownState string
	var unknownLegacyStatus *string
	var unknownUser *string
	var unknownRawStatus string
	if err := conn.QueryRow(ctx, `SELECT state, legacy_status, user_id::text, legacy_payload ->> 'status'
		FROM feedbacks WHERE legacy_ticket_id = $1`, ticketTwo,
	).Scan(&unknownState, &unknownLegacyStatus, &unknownUser, &unknownRawStatus); err != nil {
		t.Fatal(err)
	}
	if unknownState != "new" || unknownLegacyStatus != nil || unknownUser != nil || unknownRawStatus != "待确认" {
		t.Fatalf("未知旧状态未原样保留: state=%s status=%v user=%v raw=%s",
			unknownState, unknownLegacyStatus, unknownUser, unknownRawStatus)
	}
	var messageID, senderType, body string
	if err := conn.QueryRow(ctx, `SELECT legacy_message_id, sender_type, body
		FROM feedback_compat_messages`).Scan(&messageID, &senderType, &body); err != nil {
		t.Fatal(err)
	}
	if messageID != "message-legacy-1" || senderType != "staff" || body != "已经收到" {
		t.Fatalf("旧评论映射错误: %s/%s/%s", messageID, senderType, body)
	}
	var attachmentKind, objectKey, attachmentState, legacyAttachmentID string
	var width, height int
	if err := conn.QueryRow(ctx, `SELECT kind, object_key, state, legacy_attachment_id, width, height
		FROM feedback_attachments`).Scan(&attachmentKind, &objectKey, &attachmentState,
		&legacyAttachmentID, &width, &height); err != nil {
		t.Fatal(err)
	}
	if attachmentKind != "log" || objectKey != "legacy-file:legacy-file.log" ||
		attachmentState != "failed" || legacyAttachmentID != "1" || width != 0 || height != 0 {
		t.Fatalf("旧附件映射错误: %s/%s/%s/%s/%d/%d", attachmentKind, objectKey,
			attachmentState, legacyAttachmentID, width, height)
	}
}
