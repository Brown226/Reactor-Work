package reactorkbcollab

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

func (s *Service) RequestPublication(ctx context.Context, actor Actor, kbID string, publish bool) (Publication, error) {
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return Publication{}, err
	}
	id, err := normalizeID(kbID)
	if err != nil {
		return Publication{}, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Publication{}, err
	}
	defer tx.Rollback(ctx)

	kb, err := lockKB(ctx, tx, id)
	if err != nil {
		return Publication{}, err
	}
	if !kb.canManage(actor) {
		return Publication{}, forbidden("仅知识库所有者或管理员可发布或下架")
	}
	if !kb.Enabled {
		return Publication{}, conflict("kb_disabled", "知识库已停用，不能发布")
	}

	if actor.Admin {
		publishAsAdmin := func() error {
			if publish {
				if kb.Public && kb.PendingAction == "" {
					return nil
				}
				kb.Public = true
				kb.PublishedAt = timePtr(s.nowUTC())
			} else {
				if !kb.Public && kb.PendingAction == "" {
					return nil
				}
				kb.Public = false
				kb.PublishedAt = nil
			}
			kb.ReviewStatus = "approved"
			kb.PendingAction = ""
			kb.SubmittedAt = nil
			kb.ReviewComment = ""
			kb.ReviewedByID = &actor.UserID
			kb.ReviewedAt = timePtr(s.nowUTC())
			return s.savePublication(ctx, tx, kb)
		}
		if err = publishAsAdmin(); err != nil {
			return Publication{}, err
		}
	} else if publish {
		switch {
		case kb.Public && kb.PendingAction == "unpublish":
			kb.ReviewStatus = "none"
			kb.PendingAction = ""
			kb.SubmittedAt = nil
			kb.ReviewedByID = nil
			kb.ReviewedAt = nil
			kb.ReviewComment = ""
			if err = s.savePublication(ctx, tx, kb); err != nil {
				return Publication{}, err
			}
		case kb.Public:
			return Publication{}, conflict("already_public", "知识库已经公开")
		case kb.PendingAction != "":
			return Publication{}, conflict("publication_pending", "已有待审核的发布状态变更")
		default:
			kb.ReviewStatus = "pending"
			kb.PendingAction = "publish"
			kb.SubmittedAt = timePtr(s.nowUTC())
			kb.ReviewedByID = nil
			kb.ReviewedAt = nil
			kb.ReviewComment = ""
			if err = s.savePublication(ctx, tx, kb); err != nil {
				return Publication{}, err
			}
		}
	} else {
		switch {
		case !kb.Public && kb.PendingAction == "publish":
			kb.ReviewStatus = "none"
			kb.PendingAction = ""
			kb.SubmittedAt = nil
			kb.ReviewedByID = nil
			kb.ReviewedAt = nil
			kb.ReviewComment = ""
			if err = s.savePublication(ctx, tx, kb); err != nil {
				return Publication{}, err
			}
		case !kb.Public:
			return Publication{}, conflict("not_public", "知识库尚未公开")
		case kb.PendingAction != "":
			return Publication{}, conflict("publication_pending", "已有待审核的发布状态变更")
		default:
			kb.ReviewStatus = "pending"
			kb.PendingAction = "unpublish"
			kb.SubmittedAt = timePtr(s.nowUTC())
			kb.ReviewedByID = nil
			kb.ReviewedAt = nil
			kb.ReviewComment = ""
			if err = s.savePublication(ctx, tx, kb); err != nil {
				return Publication{}, err
			}
		}
	}

	if err = tx.Commit(ctx); err != nil {
		return Publication{}, err
	}
	return s.enrichPublication(ctx, kb.publication()), nil
}

func (s *Service) ReviewPublication(ctx context.Context, actor Actor, kbID string, approve bool, reason string) (Publication, error) {
	if !actor.Admin {
		return Publication{}, forbidden("仅平台管理员可审核知识库发布状态")
	}
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return Publication{}, err
	}
	id, err := normalizeID(kbID)
	if err != nil {
		return Publication{}, err
	}
	comment, err := normalizeReason(reason, !approve)
	if err != nil {
		return Publication{}, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Publication{}, err
	}
	defer tx.Rollback(ctx)

	kb, err := lockKB(ctx, tx, id)
	if err != nil {
		return Publication{}, err
	}
	if kb.ReviewStatus != "pending" || kb.PendingAction == "" {
		return Publication{}, conflict("publication_not_pending", "没有待审核的发布状态变更")
	}
	action := kb.PendingAction
	kb.PendingAction = ""
	kb.SubmittedAt = nil
	kb.ReviewedByID = &actor.UserID
	kb.ReviewedAt = timePtr(s.nowUTC())
	kb.ReviewComment = comment
	if approve {
		kb.ReviewStatus = "approved"
		switch action {
		case "publish":
			kb.Public = true
			kb.PublishedAt = timePtr(s.nowUTC())
		case "unpublish":
			kb.Public = false
			kb.PublishedAt = nil
		default:
			return Publication{}, conflict("publication_invalid_action", "待审核动作无效")
		}
	} else {
		kb.ReviewStatus = "rejected"
	}
	if err = s.savePublication(ctx, tx, kb); err != nil {
		return Publication{}, err
	}
	if err = tx.Commit(ctx); err != nil {
		return Publication{}, err
	}
	return s.enrichPublication(ctx, kb.publication()), nil
}

func (s *Service) ListPublicationReviews(ctx context.Context, actor Actor) ([]Publication, error) {
	if !actor.Admin {
		return nil, forbidden("仅平台管理员可查看发布审核列表")
	}
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx, kbSelect+`
		WHERE p.review_status = 'pending'
		ORDER BY p.submitted_at ASC, k.id
		LIMIT 200`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	records := make([]kbRecord, 0)
	for rows.Next() {
		kb, err := scanKB(rows)
		if err != nil {
			return nil, err
		}
		records = append(records, kb)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	items := make([]Publication, 0, len(records))
	for _, kb := range records {
		items = append(items, s.enrichPublication(ctx, kb.publication()))
	}
	return items, nil
}

func (s *Service) GetPublication(ctx context.Context, actor Actor, kbID string) (Publication, error) {
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return Publication{}, err
	}
	id, err := normalizeID(kbID)
	if err != nil {
		return Publication{}, err
	}
	kb, err := loadKB(ctx, s.pool, id)
	if err != nil {
		return Publication{}, err
	}
	if !kb.canManage(actor) {
		canRead, readErr := canReadKnowledgeBase(ctx, s.pool, kb, actor.UserID)
		if readErr != nil {
			return Publication{}, readErr
		}
		if !canRead {
			return Publication{}, notFound()
		}
	}
	return s.enrichPublication(ctx, kb.publication()), nil
}

func (s *Service) enrichPublication(ctx context.Context, item Publication) Publication {
	if item.Owner != nil {
		if owner, err := loadUser(ctx, s.pool, item.Owner.ID); err == nil {
			item.Owner = owner
		}
	}
	if item.ReviewedByUserID != "" {
		if reviewer, err := loadUser(ctx, s.pool, item.ReviewedByUserID); err == nil {
			item.ReviewedBy = reviewer
		}
	}
	return item
}

func (s *Service) savePublication(ctx context.Context, tx pgx.Tx, kb kbRecord) error {
	var reviewedBy any
	if kb.ReviewedByID != nil {
		reviewedBy = *kb.ReviewedByID
	}
	var pendingAction any
	if kb.PendingAction != "" {
		pendingAction = kb.PendingAction
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO reactor_kb_publications (
			kb_id, is_public, review_status, pending_action, submitted_at,
			reviewed_by_user_id, reviewed_at, review_comment, published_at, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
		ON CONFLICT (kb_id) DO UPDATE SET
			is_public = EXCLUDED.is_public,
			review_status = EXCLUDED.review_status,
			pending_action = EXCLUDED.pending_action,
			submitted_at = EXCLUDED.submitted_at,
			reviewed_by_user_id = EXCLUDED.reviewed_by_user_id,
			reviewed_at = EXCLUDED.reviewed_at,
			review_comment = EXCLUDED.review_comment,
			published_at = EXCLUDED.published_at,
			updated_at = EXCLUDED.updated_at`,
		kb.ID, kb.Public, kb.ReviewStatus, pendingAction, kb.SubmittedAt,
		reviewedBy, kb.ReviewedAt, kb.ReviewComment, kb.PublishedAt, s.nowUTC(),
	)
	return err
}

func timePtr(value time.Time) *time.Time {
	t := value
	return &t
}
