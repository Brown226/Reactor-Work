package reactorkbcollab

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type applicationFilter struct {
	UserID    string
	KBID      string
	Status    string
	ManagedBy string
}

func (s *Service) Apply(ctx context.Context, actor Actor, kbID, reason string) (Application, error) {
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return Application{}, err
	}
	id, err := normalizeID(kbID)
	if err != nil {
		return Application{}, err
	}
	reason, err = normalizeReason(reason, false)
	if err != nil {
		return Application{}, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Application{}, err
	}
	defer tx.Rollback(ctx)

	kb, err := lockKB(ctx, tx, id)
	if err != nil {
		return Application{}, err
	}
	if !kb.Enabled {
		return Application{}, notFound()
	}
	if kb.canManage(actor) {
		return Application{}, conflict("already_has_access", "你已拥有该知识库的管理权限")
	}
	if !kb.Public {
		return Application{}, notFound()
	}
	canRead, err := canReadKnowledgeBase(ctx, tx, kb, actor.UserID)
	if err != nil {
		return Application{}, err
	}
	if canRead {
		return Application{}, conflict("already_member", "你已经是该知识库成员")
	}
	var pending string
	err = tx.QueryRow(ctx, `
		SELECT id::text
		FROM reactor_kb_join_applications
		WHERE kb_id = $1 AND user_id = $2 AND status = 'pending'`, id, actor.UserID).Scan(&pending)
	if err == nil {
		return Application{}, conflict("application_pending", "已有待审核的加入申请")
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Application{}, err
	}
	var applicationID string
	err = tx.QueryRow(ctx, `
		INSERT INTO reactor_kb_join_applications (kb_id, user_id, reason)
		VALUES ($1, $2, $3)
		RETURNING id::text`, id, actor.UserID, reason).Scan(&applicationID)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return Application{}, conflict("application_pending", "已有待审核的加入申请")
		}
		return Application{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Application{}, err
	}
	return loadApplication(ctx, s.pool, applicationID)
}

func (s *Service) ReviewApplication(ctx context.Context, actor Actor, applicationID string, approve bool, reason string) (Application, error) {
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return Application{}, err
	}
	id, err := normalizeID(applicationID)
	if err != nil {
		return Application{}, err
	}
	comment, err := normalizeReason(reason, !approve)
	if err != nil {
		return Application{}, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Application{}, err
	}
	defer tx.Rollback(ctx)

	var kbID string
	err = tx.QueryRow(ctx, `
		SELECT kb_id::text
		FROM reactor_kb_join_applications
		WHERE id = $1`, id).Scan(&kbID)
	if errors.Is(err, pgx.ErrNoRows) {
		return Application{}, applicationNotFound()
	}
	if err != nil {
		return Application{}, err
	}
	kb, err := lockKB(ctx, tx, kbID)
	if err != nil {
		return Application{}, err
	}
	if !kb.canManage(actor) {
		return Application{}, forbidden("仅知识库所有者或管理员可审核加入申请")
	}

	var lockedKB, status string
	err = tx.QueryRow(ctx, `
		SELECT kb_id::text, status
		FROM reactor_kb_join_applications
		WHERE id = $1
		FOR UPDATE`, id).Scan(&lockedKB, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return Application{}, applicationNotFound()
	}
	if err != nil {
		return Application{}, err
	}
	if lockedKB != kb.ID {
		return Application{}, conflict("application_kb_changed", "申请关联的知识库已变化")
	}
	if status != "pending" {
		return Application{}, conflict("application_not_pending", "申请已审核，不能重复操作")
	}
	if approve {
		var applicant string
		if err = tx.QueryRow(ctx, `SELECT user_id::text FROM reactor_kb_join_applications WHERE id = $1`, id).Scan(&applicant); err != nil {
			return Application{}, err
		}
		if err = ensureReadGrant(ctx, tx, kb.ID, applicant, actor.UserID); err != nil {
			return Application{}, err
		}
	}
	nextStatus := "rejected"
	if approve {
		nextStatus = "approved"
	}
	if _, err = tx.Exec(ctx, `
		UPDATE reactor_kb_join_applications
		SET status = $2, reviewed_by_user_id = $3, reviewed_at = now(),
		    review_comment = $4, updated_at = now()
		WHERE id = $1`, id, nextStatus, actor.UserID, comment); err != nil {
		return Application{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Application{}, err
	}
	return loadApplication(ctx, s.pool, id)
}

func (s *Service) ListMyApplications(ctx context.Context, actor Actor, status, kbID string, page, pageSize int) ([]Application, int, error) {
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return nil, 0, err
	}
	status, err := parseStatus(status)
	if err != nil {
		return nil, 0, err
	}
	filter := applicationFilter{UserID: actor.UserID, Status: status}
	if strings.TrimSpace(kbID) != "" {
		if filter.KBID, err = normalizeID(kbID); err != nil {
			return nil, 0, err
		}
	}
	return s.queryApplications(ctx, filter, page, pageSize)
}

func (s *Service) ListReceivedApplications(ctx context.Context, actor Actor, status, kbID string, page, pageSize int) ([]Application, int, error) {
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return nil, 0, err
	}
	if actor.Admin {
		return s.ListApplications(ctx, actor, status, kbID, "", page, pageSize)
	}
	var err error
	status, err = parseStatus(status)
	if err != nil {
		return nil, 0, err
	}
	filter := applicationFilter{Status: status, ManagedBy: actor.UserID}
	if strings.TrimSpace(kbID) != "" {
		id, normalizeErr := normalizeID(kbID)
		if normalizeErr != nil {
			return nil, 0, normalizeErr
		}
		kb, loadErr := loadKB(ctx, s.pool, id)
		if loadErr != nil {
			return nil, 0, loadErr
		}
		if kb.OwnershipType != "user" || kb.OwnerUserID != actor.UserID {
			return nil, 0, forbidden("只能查看自己知识库的申请")
		}
		filter.KBID = id
	} else {
		var manages bool
		if err = s.pool.QueryRow(ctx, `
			SELECT EXISTS(
				SELECT 1 FROM knowledge_bases
				WHERE ownership_type = 'user' AND owner_user_id = $1
			)`, actor.UserID).Scan(&manages); err != nil {
			return nil, 0, err
		}
		if !manages {
			return nil, 0, forbidden("没有可管理的知识库")
		}
	}
	return s.queryApplications(ctx, filter, page, pageSize)
}

func (s *Service) ListApplications(ctx context.Context, actor Actor, status, kbID, userID string, page, pageSize int) ([]Application, int, error) {
	if !actor.Admin {
		return nil, 0, forbidden("仅平台管理员可查看全部申请")
	}
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return nil, 0, err
	}
	var err error
	status, err = parseStatus(status)
	if err != nil {
		return nil, 0, err
	}
	filter := applicationFilter{Status: status}
	if strings.TrimSpace(kbID) != "" {
		if filter.KBID, err = normalizeID(kbID); err != nil {
			return nil, 0, err
		}
	}
	if strings.TrimSpace(userID) != "" {
		if filter.UserID, err = normalizeUserID(userID); err != nil {
			return nil, 0, err
		}
	}
	return s.queryApplications(ctx, filter, page, pageSize)
}

func (s *Service) queryApplications(ctx context.Context, filter applicationFilter, page, pageSize int) ([]Application, int, error) {
	page, pageSize = normalizePage(page, pageSize)
	conditions := make([]string, 0, 4)
	args := make([]any, 0, 6)
	add := func(condition string, value any) {
		args = append(args, value)
		conditions = append(conditions, fmt.Sprintf(condition, len(args)))
	}
	if filter.UserID != "" {
		add("a.user_id = $%d", filter.UserID)
	}
	if filter.KBID != "" {
		add("a.kb_id = $%d", filter.KBID)
	}
	if filter.Status != "" {
		add("a.status = $%d", filter.Status)
	}
	if filter.ManagedBy != "" {
		add("k.owner_user_id = $%d", filter.ManagedBy)
		conditions = append(conditions, "k.ownership_type = 'user'")
	}
	where := ""
	if len(conditions) > 0 {
		where = " WHERE " + strings.Join(conditions, " AND ")
	}
	var total int
	if err := s.pool.QueryRow(ctx, `
		SELECT count(*)
		FROM reactor_kb_join_applications a
		JOIN knowledge_bases k ON k.id = a.kb_id`+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	args = append(args, pageSize, (page-1)*pageSize)
	rows, err := s.pool.Query(ctx, applicationSelect+where+fmt.Sprintf(`
		ORDER BY a.created_at DESC, a.id DESC
		LIMIT $%d OFFSET $%d`, len(args)-1, len(args)), args...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]Application, 0, pageSize)
	for rows.Next() {
		item, scanErr := scanApplication(rows)
		if scanErr != nil {
			return nil, 0, scanErr
		}
		items = append(items, item)
	}
	return items, total, rows.Err()
}

func normalizePage(page, pageSize int) (int, int) {
	if page < 1 {
		page = defaultPage
	}
	if pageSize < 1 {
		pageSize = defaultPerPage
	}
	if pageSize > maxPerPage {
		pageSize = maxPerPage
	}
	return page, pageSize
}
