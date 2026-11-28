package reactorterminology

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type Terminology struct {
	ID        int64     `json:"id"`
	Term      string    `json:"term"`
	Category  string    `json:"category"`
	Aliases   *string   `json:"aliases"`
	IsBuiltin bool      `json:"isBuiltin"`
	CreatedBy *string   `json:"createdBy"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type AgentTerm struct {
	Term      string   `json:"term"`
	Category  string   `json:"category"`
	Aliases   []string `json:"aliases"`
	IsBuiltin bool     `json:"isBuiltin"`
}

type CategoryCount struct {
	Value string `json:"value"`
	Count int64  `json:"count"`
}

type listParams struct {
	Page      int
	PageSize  int
	Search    string
	Category  string
	SortField string
	SortOrder string
}

const terminologyColumns = `id, term, category, aliases, is_builtin, created_by, created_at, updated_at`

type rowScanner interface {
	Scan(...any) error
}

func scanTerminology(row rowScanner) (Terminology, error) {
	var item Terminology
	err := row.Scan(
		&item.ID, &item.Term, &item.Category, &item.Aliases, &item.IsBuiltin,
		&item.CreatedBy, &item.CreatedAt, &item.UpdatedAt,
	)
	return item, err
}

func terminologyWhere(search, category string) (string, []any) {
	var clauses []string
	var args []any
	if search = strings.TrimSpace(search); search != "" {
		args = append(args, "%"+search+"%")
		clauses = append(clauses, fmt.Sprintf("(term ILIKE $%d OR aliases ILIKE $%d)", len(args), len(args)))
	}
	if category = strings.TrimSpace(category); category != "" {
		args = append(args, category)
		clauses = append(clauses, fmt.Sprintf("category = $%d", len(args)))
	}
	if len(clauses) == 0 {
		return "", args
	}
	return " WHERE " + strings.Join(clauses, " AND "), args
}

func terminologyOrder(field, direction string) string {
	column := "term"
	nullsLast := ""
	switch field {
	case "category":
		column = "category"
	case "createdAt":
		column, nullsLast = "created_at", " NULLS LAST"
	}
	if direction != "desc" {
		direction = "asc"
	}
	return fmt.Sprintf(" ORDER BY %s %s%s, id ASC", column, strings.ToUpper(direction), nullsLast)
}

func (s *Service) listTerminology(ctx context.Context, params listParams) ([]Terminology, int64, error) {
	where, args := terminologyWhere(params.Search, params.Category)
	var total int64
	if err := s.pool.QueryRow(ctx, "SELECT count(*)::bigint FROM terminology"+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	queryArgs := append(append([]any{}, args...), params.PageSize, (params.Page-1)*params.PageSize)
	rows, err := s.pool.Query(ctx, "SELECT "+terminologyColumns+" FROM terminology"+where+
		terminologyOrder(params.SortField, params.SortOrder)+
		fmt.Sprintf(" LIMIT $%d OFFSET $%d", len(args)+1, len(args)+2), queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]Terminology, 0, params.PageSize)
	for rows.Next() {
		item, err := scanTerminology(rows)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, item)
	}
	return items, total, rows.Err()
}

func (s *Service) getTerminology(ctx context.Context, id int64) (*Terminology, error) {
	item, err := scanTerminology(s.pool.QueryRow(ctx, "SELECT "+terminologyColumns+" FROM terminology WHERE id = $1", id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

func (s *Service) createTerminology(ctx context.Context, fields termFields, createdBy *string) (*Terminology, error) {
	item, err := scanTerminology(s.pool.QueryRow(ctx, `
		INSERT INTO terminology (term, category, aliases, is_builtin, created_by)
		VALUES ($1, $2, $3, false, $4)
		ON CONFLICT (term, category) DO NOTHING
		RETURNING `+terminologyColumns,
		fields.Term, fields.Category, nullableString(fields.Aliases), nullableString(createdBy),
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, termConflict()
	}
	if err != nil {
		return nil, mapTermConflict(err)
	}
	return &item, nil
}

func (s *Service) updateTerminology(ctx context.Context, id int64, patch termPatch) (*Terminology, error) {
	var sets []string
	var args []any
	add := func(expression string, value any) {
		args = append(args, value)
		sets = append(sets, fmt.Sprintf(expression, len(args)))
	}
	if patch.SetTerm {
		add("term = $%d", patch.Term)
	}
	if patch.SetCategory {
		add("category = $%d", patch.Category)
	}
	if patch.SetAliases {
		add("aliases = $%d", nullableString(patch.Aliases))
	}
	if len(sets) == 0 {
		return s.getTerminology(ctx, id)
	}
	args = append(args, id)
	query := "UPDATE terminology SET " + strings.Join(sets, ", ") +
		fmt.Sprintf(", updated_at = now() WHERE id = $%d RETURNING ", len(args)) + terminologyColumns
	item, err := scanTerminology(s.pool.QueryRow(ctx, query, args...))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, mapTermConflict(err)
	}
	return &item, nil
}

// deleteTerminology 返回 found/deleted/builtin 三个状态，让 handler 区分 404 与 403。
func (s *Service) deleteTerminology(ctx context.Context, id int64) (deleted, builtin bool, err error) {
	var isBuiltin bool
	err = s.pool.QueryRow(ctx, "SELECT is_builtin FROM terminology WHERE id = $1", id).Scan(&isBuiltin)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, err
	}
	if isBuiltin {
		return false, true, nil
	}
	tag, err := s.pool.Exec(ctx, "DELETE FROM terminology WHERE id = $1 AND is_builtin = false", id)
	if err != nil {
		return false, false, err
	}
	return tag.RowsAffected() > 0, false, nil
}

func (s *Service) bulkDeleteTerminology(ctx context.Context, ids []int64) (deleted, skippedBuiltin int64, err error) {
	if len(ids) == 0 {
		return 0, 0, nil
	}
	if err := s.pool.QueryRow(ctx, `
		SELECT count(*)::bigint FROM terminology
		WHERE id = ANY($1::bigint[]) AND is_builtin`, ids).Scan(&skippedBuiltin); err != nil {
		return 0, 0, err
	}
	tag, err := s.pool.Exec(ctx, "DELETE FROM terminology WHERE id = ANY($1::bigint[]) AND is_builtin = false", ids)
	if err != nil {
		return 0, 0, err
	}
	return tag.RowsAffected(), skippedBuiltin, nil
}

func (s *Service) listCategories(ctx context.Context) ([]CategoryCount, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT category, count(*)::bigint
		FROM terminology
		GROUP BY category
		ORDER BY count(*) DESC, category ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]CategoryCount, 0)
	for rows.Next() {
		var item CategoryCount
		if err := rows.Scan(&item.Value, &item.Count); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Service) importTerminology(ctx context.Context, items []termFields) (int64, error) {
	const batchSize = 500
	var inserted int64
	for start := 0; start < len(items); start += batchSize {
		end := min(start+batchSize, len(items))
		var args []any
		var tuples []string
		for _, item := range items[start:end] {
			base := len(args)
			args = append(args, item.Term, item.Category, nullableString(item.Aliases))
			tuples = append(tuples, fmt.Sprintf("($%d, $%d, $%d, false)", base+1, base+2, base+3))
		}
		tag, err := s.pool.Exec(ctx, `
			INSERT INTO terminology (term, category, aliases, is_builtin)
			VALUES `+strings.Join(tuples, ", ")+`
			ON CONFLICT (term, category) DO NOTHING`, args...)
		if err != nil {
			return inserted, err
		}
		inserted += tag.RowsAffected()
	}
	return inserted, nil
}

func (s *Service) listAgentIndex(ctx context.Context) ([]AgentTerm, *time.Time, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT term, category, aliases, is_builtin, updated_at
		FROM terminology
		ORDER BY category ASC, term ASC`)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	items := make([]AgentTerm, 0)
	var maxUpdatedAt *time.Time
	for rows.Next() {
		var item AgentTerm
		var aliases *string
		var updatedAt time.Time
		if err := rows.Scan(&item.Term, &item.Category, &aliases, &item.IsBuiltin, &updatedAt); err != nil {
			return nil, nil, err
		}
		item.Aliases = parseAliases(aliases)
		if maxUpdatedAt == nil || updatedAt.After(*maxUpdatedAt) {
			value := updatedAt
			maxUpdatedAt = &value
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, nil, err
	}
	return items, maxUpdatedAt, nil
}

func nullableString(value *string) any {
	if value == nil {
		return nil
	}
	return *value
}

func termConflict() error {
	return &resource.Error{Status: 409, Code: "terminology_conflict", Message: "该分类下已存在同名术语"}
}

func mapTermConflict(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return termConflict()
	}
	return err
}
