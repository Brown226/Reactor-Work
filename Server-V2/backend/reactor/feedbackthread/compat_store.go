package reactorfeedbackthread

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
)

const compatTicketColumns = `f.id::text, f.user_id::text, f.title, f.content,
	f.category, f.legacy_type, f.legacy_status, f.severity, f.module, f.contact,
	coalesce(f.environment::text, ''), f.reporter_uid, f.reporter_display,
	f.reporter_dept, f.device_mid, f.assignee_id, f.assignee_display, f.unread,
	f.last_user_activity_at, f.locale, f.source, f.rating, f.platform,
	f.client_version, f.state, f.created_at, f.updated_at`

func scanCompatTicket(row rowScanner) (compatTicket, error) {
	var item compatTicket
	err := row.Scan(
		&item.ID,
		&item.UserID,
		&item.Title,
		&item.Content,
		&item.Category,
		&item.LegacyType,
		&item.LegacyStatus,
		&item.Severity,
		&item.Module,
		&item.Contact,
		&item.EnvironmentJSON,
		&item.ReporterUID,
		&item.ReporterDisplay,
		&item.ReporterDept,
		&item.DeviceMID,
		&item.AssigneeID,
		&item.AssigneeDisplay,
		&item.Unread,
		&item.LastUserActivityAt,
		&item.Locale,
		&item.Source,
		&item.Rating,
		&item.Platform,
		&item.ClientVersion,
		&item.State,
		&item.CreatedAt,
		&item.UpdatedAt,
	)
	return item, err
}

func (s *Service) compatFindTicket(ctx context.Context, id string) (compatTicket, bool, error) {
	row, err := scanCompatTicket(s.pool.QueryRow(ctx,
		"SELECT "+compatTicketColumns+" FROM feedbacks f WHERE f.id::text = $1", id))
	if err == pgx.ErrNoRows {
		return compatTicket{}, false, nil
	}
	return row, err == nil, err
}

func (s *Service) compatListMine(ctx context.Context, user *compatUser, deviceMID string, limit, offset int32) ([]compatTicket, int64, error) {
	conditions := make([]string, 0, 3)
	args := make([]any, 0, 3)
	add := func(condition string, value any) {
		args = append(args, value)
		conditions = append(conditions, fmt.Sprintf(condition, len(args)))
	}
	if user != nil && user.ID != "" {
		add("(f.user_id = $%[1]d::uuid OR (f.reporter_uid <> '' AND f.reporter_uid = $%[1]d::text))", user.ID)
	}
	if deviceMID != "" {
		add("(f.device_mid <> '' AND f.device_mid = $%d)", deviceMID)
	}
	if len(conditions) == 0 {
		return []compatTicket{}, 0, nil
	}
	where := " WHERE " + strings.Join(conditions, " OR ")
	var total int64
	countQuery := "SELECT count(*) FROM feedbacks f" + where
	if err := s.pool.QueryRow(ctx, countQuery, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	queryArgs := append(append([]any{}, args...), limit, offset)
	query := fmt.Sprintf(
		"SELECT %s FROM feedbacks f%s ORDER BY f.last_user_activity_at DESC NULLS LAST, f.created_at DESC, f.id DESC LIMIT $%d OFFSET $%d",
		compatTicketColumns, where, len(args)+1, len(args)+2,
	)
	rows, err := s.pool.Query(ctx, query, queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]compatTicket, 0, limit)
	for rows.Next() {
		item, scanErr := scanCompatTicket(rows)
		if scanErr != nil {
			return nil, 0, scanErr
		}
		items = append(items, item)
	}
	return items, total, rows.Err()
}

type compatAdminFilter struct {
	Status   string
	Type     string
	Severity string
	Query    string
	Unread   bool
	Limit    int32
	Offset   int32
}

const legacyStatusExpr = `COALESCE(f.legacy_status, CASE f.state
	WHEN 'resolved' THEN '已解决'
	WHEN 'ignored' THEN '已拒绝'
	ELSE '已提交' END)`

const legacyTypeExpr = `COALESCE(f.legacy_type, CASE f.category
	WHEN 'experience' THEN 'usage'
	WHEN 'other' THEN 'usage'
	ELSE f.category END)`

func (s *Service) compatAdminList(ctx context.Context, filter compatAdminFilter) ([]compatTicket, int64, error) {
	conditions := make([]string, 0, 5)
	args := make([]any, 0, 6)
	add := func(condition string, value any) {
		args = append(args, value)
		conditions = append(conditions, fmt.Sprintf(condition, len(args)))
	}
	if filter.Status != "" {
		add(legacyStatusExpr+" = $%d", filter.Status)
	}
	if filter.Type != "" {
		add(legacyTypeExpr+" = $%d", filter.Type)
	}
	if filter.Severity != "" {
		add("f.severity = $%d", filter.Severity)
	}
	if filter.Query != "" {
		args = append(args, "%"+filter.Query+"%")
		index := len(args)
		conditions = append(conditions, fmt.Sprintf("(f.title ILIKE $%d OR f.content ILIKE $%d)", index, index))
	}
	if filter.Unread {
		conditions = append(conditions, "f.unread = true")
	}
	where := ""
	if len(conditions) > 0 {
		where = " WHERE " + strings.Join(conditions, " AND ")
	}
	var total int64
	if err := s.pool.QueryRow(ctx, "SELECT count(*) FROM feedbacks f"+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	queryArgs := append(append([]any{}, args...), filter.Limit, filter.Offset)
	rows, err := s.pool.Query(ctx, fmt.Sprintf(
		"SELECT %s FROM feedbacks f%s ORDER BY f.last_user_activity_at DESC NULLS LAST, f.created_at DESC, f.id DESC LIMIT $%d OFFSET $%d",
		compatTicketColumns, where, len(args)+1, len(args)+2,
	), queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]compatTicket, 0, filter.Limit)
	for rows.Next() {
		item, scanErr := scanCompatTicket(rows)
		if scanErr != nil {
			return nil, 0, scanErr
		}
		items = append(items, item)
	}
	return items, total, rows.Err()
}

func (s *Service) compatMessages(ctx context.Context, feedbackID string) ([]compatMessage, error) {
	items := make([]compatMessage, 0)
	rows, err := s.pool.Query(ctx, `
		SELECT m.id::text, m.feedback_id::text, m.author_user_id::text,
		       m.author_role, m.body, m.created_at, coalesce(u.name, '')
		FROM feedback_messages m
		LEFT JOIN users u ON u.id = m.author_user_id
		WHERE m.feedback_id::text = $1
		ORDER BY m.created_at ASC, m.id ASC`, feedbackID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var id, feedbackIDValue, authorRole, body, authorName string
		var authorUserID *string
		var createdAt time.Time
		if err := rows.Scan(&id, &feedbackIDValue, &authorUserID, &authorRole, &body, &createdAt, &authorName); err != nil {
			rows.Close()
			return nil, err
		}
		sender := "user"
		if authorRole == "admin" {
			sender = "staff"
		}
		display := authorName
		if display == "" {
			display = deref(authorUserID)
		}
		items = append(items, compatMessage{
			MessageID: id, FeedbackID: feedbackIDValue, SenderType: sender,
			AuthorUserID: authorUserID, AuthorDisplayName: stringPointer(display),
			Body: body, CreatedAt: createdAt,
		})
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	compatRows, err := s.pool.Query(ctx, `
		SELECT id, feedback_id::text, legacy_message_id, sender_type,
		       author_user_id::text, author_display_name, body, created_at
		FROM feedback_compat_messages
		WHERE feedback_id::text = $1
		ORDER BY created_at ASC, id ASC`, feedbackID)
	if err != nil {
		return nil, err
	}
	defer compatRows.Close()
	for compatRows.Next() {
		var id int64
		var feedbackIDValue, senderType, body string
		var legacyMessageID, authorUserID, authorDisplay *string
		var createdAt time.Time
		if err := compatRows.Scan(&id, &feedbackIDValue, &legacyMessageID, &senderType, &authorUserID, &authorDisplay, &body, &createdAt); err != nil {
			return nil, err
		}
		messageID := deref(legacyMessageID)
		if messageID == "" {
			messageID = strconv.FormatInt(id, 10)
		}
		items = append(items, compatMessage{
			ID: id, MessageID: messageID, FeedbackID: feedbackIDValue, SenderType: senderType,
			AuthorUserID: authorUserID, AuthorDisplayName: authorDisplay, Body: body, CreatedAt: createdAt,
		})
	}
	if err := compatRows.Err(); err != nil {
		return nil, err
	}
	sortCompatMessages(items)
	return items, nil
}

func sortCompatMessages(items []compatMessage) {
	for i := 1; i < len(items); i++ {
		for j := i; j > 0; j-- {
			left, right := items[j-1], items[j]
			if left.CreatedAt.Before(right.CreatedAt) ||
				(left.CreatedAt.Equal(right.CreatedAt) && left.MessageID <= right.MessageID) {
				break
			}
			items[j-1], items[j] = items[j], items[j-1]
		}
	}
}

func (s *Service) compatEvents(ctx context.Context, feedbackID string) ([]compatEvent, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, type, summary, actor_display_name,
		       coalesce(payload::text, ''), created_at
		FROM feedback_events
		WHERE feedback_id::text = $1
		ORDER BY created_at ASC, id ASC`, feedbackID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]compatEvent, 0)
	for rows.Next() {
		var item compatEvent
		var payload string
		if err := rows.Scan(&item.ID, &item.Type, &item.Summary, &item.ActorDisplayName, &payload, &item.CreatedAt); err != nil {
			return nil, err
		}
		if payload != "" {
			item.Payload = json.RawMessage(payload)
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Service) compatAttachments(ctx context.Context, feedbackID string) ([]compatAttachment, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id::text, feedback_id::text, object_key, mime_type, byte_size,
		       width, height, sha256, state, coalesce(kind, 'image'),
		       coalesce(nullif(file_name, ''), legacy_payload ->> 'file_name', ''),
		       message_id, legacy_attachment_id, coalesce(legacy_payload::text, ''),
		       created_at
		FROM feedback_attachments
		WHERE feedback_id::text = $1
		ORDER BY created_at ASC, id ASC`, feedbackID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]compatAttachment, 0)
	for rows.Next() {
		var item compatAttachment
		var payload string
		if err := rows.Scan(
			&item.ID, &item.FeedbackID, &item.ObjectKey, &item.MIMEType, &item.ByteSize,
			&item.Width, &item.Height, &item.SHA256, &item.State, &item.Kind,
			&item.FileName, &item.MessageID, &item.LegacyAttachmentID, &payload, &item.CreatedAt,
		); err != nil {
			return nil, err
		}
		if payload != "" {
			item.LegacyPayload = json.RawMessage(payload)
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Service) compatFindAttachment(ctx context.Context, feedbackID, attachmentID string) (compatAttachment, bool, error) {
	var item compatAttachment
	var payload string
	err := s.pool.QueryRow(ctx, `
		SELECT id::text, feedback_id::text, object_key, mime_type, byte_size,
		       width, height, sha256, state, coalesce(kind, 'image'),
		       coalesce(nullif(file_name, ''), legacy_payload ->> 'file_name', ''),
		       message_id, legacy_attachment_id, coalesce(legacy_payload::text, ''),
		       created_at
		FROM feedback_attachments
		WHERE feedback_id::text = $1 AND id::text = $2`, feedbackID, attachmentID,
	).Scan(
		&item.ID, &item.FeedbackID, &item.ObjectKey, &item.MIMEType, &item.ByteSize,
		&item.Width, &item.Height, &item.SHA256, &item.State, &item.Kind,
		&item.FileName, &item.MessageID, &item.LegacyAttachmentID, &payload, &item.CreatedAt,
	)
	if err == pgx.ErrNoRows {
		return compatAttachment{}, false, nil
	}
	if payload != "" {
		item.LegacyPayload = json.RawMessage(payload)
	}
	return item, err == nil, err
}

type compatSubmitInput struct {
	Title          string
	Category       string
	Content        string
	LegacyType     *string
	Severity       *string
	Module         *string
	Contact        *string
	Environment    *string
	Rating         *int32
	Platform       string
	ClientVersion  string
	DeviceMID      *string
	Locale         *string
	Source         *string
	IdempotencyKey string
	User           *compatUser
}

func (s *Service) compatCreateTicket(ctx context.Context, in compatSubmitInput) (compatTicket, error) {
	id := resource.ID()
	var userID *string
	var reporterUID, reporterDisplay *string
	if in.User != nil {
		userID = stringPointer(in.User.ID)
		reporterUID = stringPointer(in.User.ID)
		name := strings.TrimSpace(in.User.Name)
		if name == "" {
			name = in.User.Email
		}
		if name != "" {
			reporterDisplay = stringPointer(name)
		}
	}
	hash := compatRequestHash(in)
	_, err := s.pool.Exec(ctx, `
		INSERT INTO feedbacks (
			id, user_id, category, content, rating, platform, client_version,
			state, request_id, idempotency_key, request_hash, title, legacy_status,
			legacy_type, severity, module, contact, environment, reporter_uid,
			reporter_display, reporter_dept, device_mid, unread,
			last_user_activity_at, locale, source
		) VALUES (
			$1, $2::uuid, $3, $4, $5, $6, $7,
			'new', '', $8, $9, $10, '已提交',
			$11, $12, $13, $14, NULLIF($15, '')::jsonb, $16,
			$17, NULL, $18, false,
			now(), $19, $20
		)`,
		id, userID, in.Category, in.Content, in.Rating, in.Platform, in.ClientVersion,
		in.IdempotencyKey, hash, in.Title,
		in.LegacyType, in.Severity, in.Module, in.Contact, stringOrEmpty(in.Environment),
		reporterUID, reporterDisplay, in.DeviceMID, in.Locale, in.Source,
	)
	if err != nil {
		return compatTicket{}, err
	}
	actor := in.User
	if actor != nil {
		if err := s.insertEvent(ctx, id, "created", "工单已提交", actor, map[string]any{
			"device_mid": deref(in.DeviceMID),
			"anonymous":  userID == nil,
		}); err != nil {
			return compatTicket{}, err
		}
	} else if err := s.insertEvent(ctx, id, "created", "工单已提交", nil, map[string]any{
		"device_mid": deref(in.DeviceMID),
		"anonymous":  true,
	}); err != nil {
		return compatTicket{}, err
	}
	ticket, found, err := s.compatFindTicket(ctx, id)
	if err != nil {
		return compatTicket{}, err
	}
	if !found {
		return compatTicket{}, resource.NotFound
	}
	return ticket, nil
}

func compatRequestHash(in compatSubmitInput) string {
	data, _ := json.Marshal(struct {
		Title       string  `json:"title"`
		Category    string  `json:"category"`
		Content     string  `json:"content"`
		Severity    *string `json:"severity"`
		Module      *string `json:"module"`
		Contact     *string `json:"contact"`
		Environment string  `json:"environment"`
		Rating      *int32  `json:"rating"`
		Platform    string  `json:"platform"`
		Version     string  `json:"client_version"`
		UserID      string  `json:"user_id"`
	}{in.Title, in.Category, in.Content, in.Severity, in.Module, in.Contact,
		stringOrEmpty(in.Environment), in.Rating, in.Platform, in.ClientVersion,
		func() string {
			if in.User == nil {
				return ""
			}
			return in.User.ID
		}()})
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

func (s *Service) insertEvent(ctx context.Context, feedbackID, eventType, summary string, actor *compatUser, payload any) error {
	var actorID *string
	var actorName *string
	if actor != nil {
		actorID = stringPointer(actor.ID)
		if strings.TrimSpace(actor.Name) != "" {
			actorName = stringPointer(actor.Name)
		}
	}
	var payloadValue any
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		payloadValue = string(data)
	}
	_, err := s.pool.Exec(ctx, `
		INSERT INTO feedback_events (
			feedback_id, type, summary, actor_user_id, actor_display_name, payload
		) VALUES ($1::uuid, $2, $3, $4::uuid, $5, NULLIF($6, '')::jsonb)`,
		feedbackID, eventType, summary, actorID, actorName, payloadValue,
	)
	return err
}

type compatTicketPatch struct {
	Status             *string
	Severity           *string
	SeveritySet        bool
	AssigneeID         *string
	AssigneeSet        bool
	AssigneeDisplay    *string
	AssigneeDisplaySet bool
	Actor              *compatUser
}

func (s *Service) compatPatchTicket(ctx context.Context, id string, patch compatTicketPatch) (compatTicket, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return compatTicket{}, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	before, err := scanCompatTicket(tx.QueryRow(ctx,
		"SELECT "+compatTicketColumns+" FROM feedbacks f WHERE f.id::text = $1 FOR UPDATE", id))
	if err == pgx.ErrNoRows {
		return compatTicket{}, resource.NotFound
	}
	if err != nil {
		return compatTicket{}, err
	}

	sets := make([]string, 0, 5)
	args := make([]any, 0, 7)
	add := func(expression string, value any) {
		args = append(args, value)
		sets = append(sets, fmt.Sprintf(expression, len(args)))
	}
	if patch.Status != nil {
		state, ok := legacyStatusToInternal(*patch.Status)
		if !ok {
			return compatTicket{}, resource.Invalid("反馈状态无效")
		}
		add("state = $%d", state)
		add("legacy_status = $%d", *patch.Status)
	}
	if patch.SeveritySet {
		add("severity = $%d", patch.Severity)
	}
	if patch.AssigneeSet {
		add("assignee_id = $%d", patch.AssigneeID)
	}
	if patch.AssigneeDisplaySet {
		add("assignee_display = $%d", patch.AssigneeDisplay)
	}
	if len(sets) == 0 {
		return compatTicket{}, resource.Invalid("没有需要更新的字段")
	}
	args = append(args, id)
	if _, err := tx.Exec(ctx, fmt.Sprintf(
		"UPDATE feedbacks SET %s, updated_at = now() WHERE id::text = $%d",
		strings.Join(sets, ", "), len(args),
	), args...); err != nil {
		return compatTicket{}, err
	}

	after, err := scanCompatTicket(tx.QueryRow(ctx,
		"SELECT "+compatTicketColumns+" FROM feedbacks f WHERE f.id::text = $1", id))
	if err != nil {
		return compatTicket{}, err
	}
	if patch.Status != nil && before.displayStatus() != after.displayStatus() {
		if err := s.insertEventTx(ctx, tx, id, "status_changed",
			fmt.Sprintf("状态：%s → %s", before.displayStatus(), after.displayStatus()), patch.Actor,
			map[string]any{"from": before.displayStatus(), "to": after.displayStatus(), "state": after.State}); err != nil {
			return compatTicket{}, err
		}
	}
	if patch.SeveritySet && deref(before.Severity) != deref(after.Severity) {
		if err := s.insertEventTx(ctx, tx, id, "status_changed",
			fmt.Sprintf("严重度：%s → %s", displayOr(before.Severity, "未定"), displayOr(after.Severity, "未定")), patch.Actor,
			map[string]any{"field": "severity", "from": before.Severity, "to": after.Severity}); err != nil {
			return compatTicket{}, err
		}
	}
	if (patch.AssigneeSet || patch.AssigneeDisplaySet) &&
		(deref(before.AssigneeID) != deref(after.AssigneeID) ||
			deref(before.AssigneeDisplay) != deref(after.AssigneeDisplay)) {
		if err := s.insertEventTx(ctx, tx, id, "assignee_changed",
			fmt.Sprintf("负责人：%s → %s", displayOr(before.AssigneeDisplay, "未指派"), displayOr(after.AssigneeDisplay, "未指派")), patch.Actor,
			map[string]any{"from": before.AssigneeDisplay, "to": after.AssigneeDisplay}); err != nil {
			return compatTicket{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return compatTicket{}, err
	}
	return after, nil
}

func (s *Service) insertEventTx(ctx context.Context, tx pgx.Tx, feedbackID, eventType, summary string, actor *compatUser, payload any) error {
	var actorID *string
	var actorName *string
	if actor != nil {
		actorID = stringPointer(actor.ID)
		if strings.TrimSpace(actor.Name) != "" {
			actorName = stringPointer(actor.Name)
		}
	}
	var payloadValue any
	if payload != nil {
		data, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		payloadValue = string(data)
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO feedback_events (
			feedback_id, type, summary, actor_user_id, actor_display_name, payload
		) VALUES ($1::uuid, $2, $3, $4::uuid, $5, NULLIF($6, '')::jsonb)`,
		feedbackID, eventType, summary, actorID, actorName, payloadValue,
	)
	return err
}

func displayOr(value *string, fallback string) string {
	if value == nil || strings.TrimSpace(*value) == "" {
		return fallback
	}
	return *value
}

func (s *Service) compatMarkRead(ctx context.Context, id string) error {
	_, err := s.pool.Exec(ctx, `UPDATE feedbacks SET unread = false WHERE id::text = $1`, id)
	return err
}

func (s *Service) compatAppendUserMessage(ctx context.Context, feedbackID string, user *compatUser, rawBody string) (compatMessage, error) {
	body, err := normalizeMessageBody(rawBody)
	if err != nil {
		return compatMessage{}, err
	}
	if user != nil {
		var message compatMessage
		var authorName string
		err := s.pool.QueryRow(ctx, `
			INSERT INTO feedback_messages (feedback_id, author_user_id, author_role, body)
			VALUES ($1::uuid, $2::uuid, 'user', $3)
			RETURNING id::text, feedback_id::text, author_user_id::text, body, created_at`,
			feedbackID, user.ID, body,
		).Scan(&message.MessageID, &message.FeedbackID, &message.AuthorUserID, &message.Body, &message.CreatedAt)
		if err != nil {
			return compatMessage{}, err
		}
		authorName = user.Name
		if authorName == "" {
			authorName = user.Email
		}
		message.SenderType = "user"
		message.AuthorDisplayName = stringPointer(authorName)
		if err := s.afterUserActivity(ctx, feedbackID, user, "用户补充了反馈", map[string]any{"message_id": message.MessageID}); err != nil {
			return compatMessage{}, err
		}
		return message, nil
	}
	var message compatMessage
	err = s.pool.QueryRow(ctx, `
		INSERT INTO feedback_compat_messages (feedback_id, sender_type, body)
		VALUES ($1::uuid, 'user', $2)
		RETURNING id, feedback_id::text, body, created_at`,
		feedbackID, body,
	).Scan(&message.ID, &message.FeedbackID, &message.Body, &message.CreatedAt)
	if err != nil {
		return compatMessage{}, err
	}
	message.MessageID = strconv.FormatInt(message.ID, 10)
	message.SenderType = "user"
	if err := s.afterUserActivity(ctx, feedbackID, nil, "用户补充了反馈", map[string]any{"message_id": message.MessageID}); err != nil {
		return compatMessage{}, err
	}
	return message, nil
}

func (s *Service) afterUserActivity(ctx context.Context, feedbackID string, actor *compatUser, summary string, payload map[string]any) error {
	if _, err := s.pool.Exec(ctx, `
		UPDATE feedbacks
		SET unread = true, last_user_activity_at = now(), updated_at = now()
		WHERE id::text = $1`, feedbackID); err != nil {
		return err
	}
	return s.insertEvent(ctx, feedbackID, "user_replied", summary, actor, payload)
}

func (s *Service) compatAppendAdminMessage(ctx context.Context, feedbackID string, admin *compatUser, rawBody string) (compatMessage, error) {
	body, err := normalizeMessageBody(rawBody)
	if err != nil {
		return compatMessage{}, err
	}
	var message compatMessage
	err = s.pool.QueryRow(ctx, `
		INSERT INTO feedback_messages (feedback_id, author_user_id, author_role, body)
		VALUES ($1::uuid, $2::uuid, 'admin', $3)
		RETURNING id::text, feedback_id::text, author_user_id::text, body, created_at`,
		feedbackID, admin.ID, body,
	).Scan(&message.MessageID, &message.FeedbackID, &message.AuthorUserID, &message.Body, &message.CreatedAt)
	if err != nil {
		return compatMessage{}, err
	}
	message.SenderType = "staff"
	name := admin.Name
	if name == "" {
		name = admin.Email
	}
	message.AuthorDisplayName = stringPointer(name)
	if _, err := s.pool.Exec(ctx, `
		UPDATE feedbacks SET unread = false, updated_at = now() WHERE id::text = $1`, feedbackID); err != nil {
		return compatMessage{}, err
	}
	if err := s.insertEvent(ctx, feedbackID, "staff_replied", "客服已回复", admin,
		map[string]any{"message_id": message.MessageID}); err != nil {
		return compatMessage{}, err
	}
	return message, nil
}

func (s *Service) resolveOptionalUser(ctx context.Context, r *http.Request) *compatUser {
	header := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(header) < 8 || !strings.EqualFold(header[:7], "Bearer ") {
		return nil
	}
	token := strings.TrimSpace(header[7:])
	if token == "" {
		return nil
	}
	digest := sha256.Sum256([]byte(token))
	hash := hex.EncodeToString(digest[:])
	var user compatUser
	err := s.pool.QueryRow(ctx, `
		SELECT u.id::text, u.name, u.email, u.role
		FROM oauth_tokens t
		JOIN oauth_grants g ON g.id = t.grant_id
		JOIN users u ON u.id = t.user_id
		WHERE t.access_token_hash = $1
		  AND t.revoked_at IS NULL
		  AND t.access_expires_at > now()
		  AND g.revoked_at IS NULL
		  AND g.expires_at > now()
		  AND u.status = 'active'
		  AND u.deleted_at IS NULL
		LIMIT 1`, hash,
	).Scan(&user.ID, &user.Name, &user.Email, &user.Role)
	if err != nil {
		return nil
	}
	return &user
}

func stringPointer(value string) *string {
	return &value
}
