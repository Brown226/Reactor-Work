package reactorfeedbackthread

import (
	"context"
	"errors"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
)

type Message struct {
	ID           string    `json:"id"`
	FeedbackID   string    `json:"feedbackId"`
	AuthorUserID string    `json:"authorUserId"`
	AuthorRole   string    `json:"authorRole"`
	Body         string    `json:"body"`
	CreatedAt    time.Time `json:"createdAt"`
}

var (
	errFeedbackClosed  = &resource.Error{Status: 409, Code: "feedback_closed", Message: "反馈已关闭，不能继续回复"}
	errFeedbackIgnored = &resource.Error{Status: 409, Code: "feedback_ignored", Message: "已忽略的反馈不能回复"}
)

type rowScanner interface {
	Scan(...any) error
}

func scanMessage(row rowScanner) (Message, error) {
	var item Message
	err := row.Scan(
		&item.ID,
		&item.FeedbackID,
		&item.AuthorUserID,
		&item.AuthorRole,
		&item.Body,
		&item.CreatedAt,
	)
	return item, err
}

func (s *Service) userFeedbackState(ctx context.Context, feedbackID, userID string) (string, bool, error) {
	var state string
	err := s.pool.QueryRow(ctx,
		`SELECT state FROM feedbacks WHERE id = $1 AND user_id = $2`,
		feedbackID, userID,
	).Scan(&state)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	return state, err == nil, err
}

func (s *Service) adminFeedbackState(ctx context.Context, feedbackID string) (string, bool, error) {
	var state string
	err := s.pool.QueryRow(ctx,
		`SELECT state FROM feedbacks WHERE id = $1`,
		feedbackID,
	).Scan(&state)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	return state, err == nil, err
}

func (s *Service) listMessages(ctx context.Context, feedbackID string) ([]Message, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, feedback_id, author_user_id, author_role, body, created_at
		FROM feedback_messages
		WHERE feedback_id = $1
		ORDER BY created_at ASC, id ASC`, feedbackID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]Message, 0)
	for rows.Next() {
		item, scanErr := scanMessage(rows)
		if scanErr != nil {
			return nil, scanErr
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Service) listMessagesForUser(ctx context.Context, feedbackID, userID string) ([]Message, error) {
	state, found, err := s.userFeedbackState(ctx, feedbackID, userID)
	if err != nil {
		return nil, err
	}
	if !found || !userCanReadFeedback(state) {
		return nil, resource.NotFound
	}
	return s.listMessages(ctx, feedbackID)
}

func (s *Service) listMessagesForAdmin(ctx context.Context, feedbackID string) ([]Message, error) {
	_, found, err := s.adminFeedbackState(ctx, feedbackID)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, resource.NotFound
	}
	return s.listMessages(ctx, feedbackID)
}

func (s *Service) appendUserMessage(ctx context.Context, feedbackID, userID, rawBody string) (Message, error) {
	body, err := normalizeMessageBody(rawBody)
	if err != nil {
		return Message{}, err
	}
	item, err := scanMessage(s.pool.QueryRow(ctx, `
		INSERT INTO feedback_messages (feedback_id, author_user_id, author_role, body)
		SELECT f.id, $2, 'user', $3
		FROM feedbacks AS f
		WHERE f.id = $1
		  AND f.user_id = $2
		  AND f.state NOT IN ('ignored', 'resolved', 'failed')
		RETURNING id, feedback_id, author_user_id, author_role, body, created_at`,
		feedbackID, userID, body,
	))
	if err == nil {
		return item, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Message{}, err
	}

	state, found, stateErr := s.userFeedbackState(ctx, feedbackID, userID)
	if stateErr != nil {
		return Message{}, stateErr
	}
	if !found || state == "failed" {
		return Message{}, resource.NotFound
	}
	return Message{}, errFeedbackClosed
}

func (s *Service) appendAdminMessage(ctx context.Context, feedbackID, adminID, rawBody string) (Message, error) {
	body, err := normalizeMessageBody(rawBody)
	if err != nil {
		return Message{}, err
	}
	item, err := scanMessage(s.pool.QueryRow(ctx, `
		INSERT INTO feedback_messages (feedback_id, author_user_id, author_role, body)
		SELECT f.id, $2, 'admin', $3
		FROM feedbacks AS f
		WHERE f.id = $1 AND f.state <> 'ignored'
		RETURNING id, feedback_id, author_user_id, author_role, body, created_at`,
		feedbackID, adminID, body,
	))
	if err == nil {
		return item, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Message{}, err
	}

	state, found, stateErr := s.adminFeedbackState(ctx, feedbackID)
	if stateErr != nil {
		return Message{}, stateErr
	}
	if !found {
		return Message{}, resource.NotFound
	}
	if !adminCanAppendFeedback(state) {
		return Message{}, errFeedbackIgnored
	}
	return Message{}, errFeedbackClosed
}
