package reactorkbcollab

import (
	"context"
	"errors"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const kbSelect = `
SELECT k.id::text, k.name, k.description, k.ownership_type, k.owner_user_id::text,
       k.enabled, k.created_at,
       COALESCE(p.is_public, false), COALESCE(p.review_status, 'none'),
       COALESCE(p.pending_action, ''), p.submitted_at, p.reviewed_by_user_id::text,
       p.reviewed_at, COALESCE(p.review_comment, ''), p.published_at
FROM knowledge_bases k
LEFT JOIN reactor_kb_publications p ON p.kb_id = k.id`

const applicationSelect = `
SELECT a.id::text, a.kb_id::text, k.name, a.user_id::text,
       COALESCE(NULLIF(u.name, ''), ''), COALESCE(NULLIF(u.email, ''), ''),
       a.reason, a.status, a.review_comment,
       COALESCE(a.reviewed_by_user_id::text, ''), COALESCE(r.name, ''),
       a.reviewed_at, a.created_at
FROM reactor_kb_join_applications a
JOIN knowledge_bases k ON k.id = a.kb_id
LEFT JOIN users u ON u.id = a.user_id
LEFT JOIN users r ON r.id = a.reviewed_by_user_id`

func scanKB(row pgx.Row) (kbRecord, error) {
	var result kbRecord
	err := row.Scan(
		&result.ID, &result.Name, &result.Description, &result.OwnershipType, &result.OwnerUserID,
		&result.Enabled, &result.CreatedAt,
		&result.Public, &result.ReviewStatus, &result.PendingAction, &result.SubmittedAt,
		&result.ReviewedByID, &result.ReviewedAt, &result.ReviewComment, &result.PublishedAt,
	)
	return result, err
}

func loadKB(ctx context.Context, q resource.Queryer, id string) (kbRecord, error) {
	record, err := scanKB(q.QueryRow(ctx, kbSelect+` WHERE k.id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return kbRecord{}, notFound()
	}
	return record, err
}

func lockKB(ctx context.Context, tx pgx.Tx, id string) (kbRecord, error) {
	record, err := scanKB(tx.QueryRow(ctx, kbSelect+` WHERE k.id = $1 FOR UPDATE OF k`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return kbRecord{}, notFound()
	}
	return record, err
}

func loadUser(ctx context.Context, q resource.Queryer, id string) (*User, error) {
	var user User
	err := q.QueryRow(ctx, `
		SELECT id::text, name, email
		FROM users
		WHERE id = $1 AND status = 'active' AND deleted_at IS NULL`, id).
		Scan(&user.ID, &user.Name, &user.Email)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, userNotFound()
	}
	if err != nil {
		return nil, err
	}
	return &user, nil
}

func scanApplication(row pgx.Row) (Application, error) {
	var result Application
	err := row.Scan(
		&result.ID, &result.KBID, &result.KBName, &result.UserID,
		&result.UserName, &result.UserEmail, &result.Reason, &result.Status,
		&result.ReviewComment, &result.ReviewedByUserID, &result.ReviewedByName,
		&result.ReviewedAt, &result.CreatedAt,
	)
	return result, err
}

func loadApplication(ctx context.Context, q resource.Queryer, id string) (Application, error) {
	record, err := scanApplication(q.QueryRow(ctx, applicationSelect+` WHERE a.id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return Application{}, &resource.Error{Status: 404, Code: "application_not_found", Message: "申请不存在"}
	}
	return record, err
}

func latestApplicationStatus(ctx context.Context, q resource.Queryer, kbID, userID string) (string, error) {
	var status string
	err := q.QueryRow(ctx, `
		SELECT status
		FROM reactor_kb_join_applications
		WHERE kb_id = $1 AND user_id = $2
		ORDER BY created_at DESC, id DESC
		LIMIT 1`, kbID, userID).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return status, err
}

func normalizeID(raw string) (string, error) {
	id, err := uuid.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", invalid("ID 必须是 UUID")
	}
	return id.String(), nil
}

func normalizeUserID(raw string) (string, error) {
	id, err := uuid.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", invalid("user_id 必须是 UUID")
	}
	return id.String(), nil
}

func requireActiveActor(ctx context.Context, q resource.Queryer, actor Actor) error {
	id, err := normalizeUserID(actor.UserID)
	if err != nil {
		return err
	}
	var active bool
	if err = q.QueryRow(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM users
			WHERE id = $1 AND status = 'active' AND deleted_at IS NULL
		)`, id).Scan(&active); err != nil {
		return err
	}
	if !active {
		return &resource.Error{Status: 403, Code: "actor_inactive", Message: "当前账号不可用"}
	}
	return nil
}

func directUserGrant(grants []resource.Object, userID string) (resource.Object, bool) {
	for _, grant := range grants {
		if strings.EqualFold(grant.String("user_id"), userID) {
			return grant, true
		}
	}
	return nil, false
}
