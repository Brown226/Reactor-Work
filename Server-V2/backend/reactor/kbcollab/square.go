package reactorkbcollab

import (
	"context"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func (s *Service) ListSquare(ctx context.Context, actor Actor, keyword string, page, pageSize int) ([]SquareItem, int, error) {
	if err := requireActiveActor(ctx, s.pool, actor); err != nil {
		return nil, 0, err
	}
	search, err := parseSearch(keyword)
	if err != nil {
		return nil, 0, err
	}
	page, pageSize = normalizePage(page, pageSize)
	const base = `
		FROM knowledge_bases k
		JOIN reactor_kb_publications p ON p.kb_id = k.id AND p.is_public
		LEFT JOIN users u ON u.id = k.owner_user_id
		WHERE k.enabled
		  AND (
		      $1 = ''
		      OR strpos(lower(k.name), lower($1)) > 0
		      OR strpos(lower(k.description), lower($1)) > 0
		  )`
	var total int
	if err = s.pool.QueryRow(ctx, `SELECT count(*) `+base, search).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.pool.Query(ctx, `
		SELECT k.id::text, k.name, k.description, k.ownership_type, k.owner_user_id::text,
		       u.name, u.email, p.published_at
		`+base+`
		ORDER BY p.published_at DESC NULLS LAST, k.id
		LIMIT $2 OFFSET $3`, search, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	type squareRow struct {
		id          string
		name        string
		description string
		ownership   string
		ownerID     string
		ownerName   *string
		ownerEmail  *string
		publishedAt *time.Time
	}
	rawItems := make([]squareRow, 0, pageSize)
	for rows.Next() {
		var row squareRow
		if err = rows.Scan(
			&row.id, &row.name, &row.description, &row.ownership, &row.ownerID,
			&row.ownerName, &row.ownerEmail, &row.publishedAt,
		); err != nil {
			return nil, 0, err
		}
		rawItems = append(rawItems, row)
	}
	if err = rows.Err(); err != nil {
		return nil, 0, err
	}
	rows.Close()
	items := make([]SquareItem, 0, len(rawItems))
	for _, row := range rawItems {
		kb := kbRecord{
			ID: row.id, Name: row.name, Description: row.description,
			OwnershipType: row.ownership, OwnerUserID: row.ownerID,
		}
		owner := &User{ID: row.ownerID}
		if row.ownerName != nil {
			owner.Name = *row.ownerName
		}
		if row.ownerEmail != nil {
			owner.Email = *row.ownerEmail
		}
		canRead, readErr := s.canRead(ctx, actor, kb)
		if readErr != nil {
			return nil, 0, readErr
		}
		myStatus, statusErr := latestApplicationStatus(ctx, s.pool, row.id, actor.UserID)
		if statusErr != nil {
			return nil, 0, statusErr
		}
		tags, tagErr := resource.Tags(ctx, s.pool, "kb", row.id)
		if tagErr != nil {
			return nil, 0, tagErr
		}
		if tags == nil {
			tags = []resource.Object{}
		}
		items = append(items, SquareItem{
			ID:                  row.id,
			Name:                row.name,
			Description:         row.description,
			Owner:               owner,
			Tags:                tags,
			IsPublic:            true,
			PublishedAt:         row.publishedAt,
			CanRead:             canRead,
			CanApply:            !canRead && !actor.Admin && !strings.EqualFold(row.ownerID, actor.UserID) && myStatus != "pending",
			MyApplicationStatus: myStatus,
		})
	}
	return items, total, nil
}

func (s *Service) canRead(ctx context.Context, actor Actor, kb kbRecord) (bool, error) {
	return canReadKnowledgeBase(ctx, s.pool, kb, actor.UserID)
}
