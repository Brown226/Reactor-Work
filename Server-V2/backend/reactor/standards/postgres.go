package reactorstandards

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

type Standard struct {
	ID            int64     `json:"id"`
	StandardNo    string    `json:"standardNo"`
	StandardName  string    `json:"standardName"`
	Status        string    `json:"status"`
	Category      *string   `json:"category"`
	PublishDate   *string   `json:"publishDate"`
	ImplementDate *string   `json:"implementDate"`
	AbolishDate   *string   `json:"abolishDate"`
	ReplaceInfo   *string   `json:"replaceInfo"`
	Ident         *string   `json:"ident"`
	UpdatedAt     time.Time `json:"updatedAt"`
}

type AgentStandard struct {
	ID            int64   `json:"id"`
	StandardNo    string  `json:"standardNo"`
	StandardName  string  `json:"standardName"`
	Status        string  `json:"status"`
	Category      *string `json:"category"`
	PublishDate   *string `json:"publishDate"`
	ImplementDate *string `json:"implementDate"`
	AbolishDate   *string `json:"abolishDate"`
	ReplaceInfo   *string `json:"replaceInfo"`
	Ident         *string `json:"ident"`
}

type CategoryCount struct {
	Value string `json:"value"`
	Count int64  `json:"count"`
}

type listParams struct {
	Page      int
	PageSize  int
	Search    string
	Status    string
	Category  string
	SortField string
	SortOrder string
}

const standardColumns = `id, standard_no, standard_name, status, category,
	to_char(publish_date, 'YYYY-MM-DD'),
	to_char(implement_date, 'YYYY-MM-DD'),
	to_char(abolish_date, 'YYYY-MM-DD'),
	replace_info, ident, updated_at`

type rowScanner interface {
	Scan(...any) error
}

func scanStandard(row rowScanner) (Standard, error) {
	var item Standard
	err := row.Scan(
		&item.ID, &item.StandardNo, &item.StandardName, &item.Status, &item.Category,
		&item.PublishDate, &item.ImplementDate, &item.AbolishDate,
		&item.ReplaceInfo, &item.Ident, &item.UpdatedAt,
	)
	return item, err
}

func standardWhere(search, status, category string) (string, []any) {
	var clauses []string
	var args []any
	if search = strings.TrimSpace(search); search != "" {
		args = append(args, "%"+search+"%")
		clauses = append(clauses, fmt.Sprintf("(standard_no ILIKE $%d OR standard_name ILIKE $%d)", len(args), len(args)))
	}
	if status = strings.TrimSpace(status); status != "" {
		args = append(args, status)
		clauses = append(clauses, fmt.Sprintf("status = $%d", len(args)))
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

func standardOrder(field, direction string) string {
	column := "standard_no"
	nullsLast := ""
	switch field {
	case "standardName":
		column = "standard_name"
	case "status":
		column = "status"
	case "publishDate":
		column, nullsLast = "publish_date", " NULLS LAST"
	case "createdAt":
		column, nullsLast = "created_at", " NULLS LAST"
	}
	if direction != "desc" {
		direction = "asc"
	}
	return fmt.Sprintf(" ORDER BY %s %s%s, id ASC", column, strings.ToUpper(direction), nullsLast)
}

func (s *Service) listStandards(ctx context.Context, params listParams) ([]Standard, int64, error) {
	where, args := standardWhere(params.Search, params.Status, params.Category)
	var total int64
	if err := s.pool.QueryRow(ctx, "SELECT count(*)::bigint FROM standard"+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	queryArgs := append(append([]any{}, args...), params.PageSize, (params.Page-1)*params.PageSize)
	rows, err := s.pool.Query(ctx, "SELECT "+standardColumns+" FROM standard"+where+
		standardOrder(params.SortField, params.SortOrder)+
		fmt.Sprintf(" LIMIT $%d OFFSET $%d", len(args)+1, len(args)+2), queryArgs...)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]Standard, 0, params.PageSize)
	for rows.Next() {
		item, err := scanStandard(rows)
		if err != nil {
			return nil, 0, err
		}
		items = append(items, item)
	}
	return items, total, rows.Err()
}

func (s *Service) getStandard(ctx context.Context, id int64) (*Standard, error) {
	item, err := scanStandard(s.pool.QueryRow(ctx, "SELECT "+standardColumns+" FROM standard WHERE id = $1", id))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &item, nil
}

func (s *Service) createStandard(ctx context.Context, fields standardFields) (*Standard, error) {
	item, err := scanStandard(s.pool.QueryRow(ctx, `
		INSERT INTO standard
			(standard_no, standard_name, status, category, publish_date,
			 implement_date, abolish_date, replace_info, ident)
		VALUES ($1, $2, $3, $4, $5::date, $6::date, $7::date, $8, $9)
		RETURNING `+standardColumns,
		fields.StandardNo, fields.StandardName, fields.Status, nullableString(fields.Category),
		nullableString(fields.PublishDate), nullableString(fields.ImplementDate),
		nullableString(fields.AbolishDate), nullableString(fields.ReplaceInfo),
		nullableString(resolveIdent(fields.StandardNo)),
	))
	if err != nil {
		return nil, mapConflict(err, "标准编号与名称已存在")
	}
	return &item, nil
}

func (s *Service) updateStandard(ctx context.Context, id int64, patch standardPatch) (*Standard, error) {
	var sets []string
	var args []any
	add := func(expression string, value any) {
		args = append(args, value)
		sets = append(sets, fmt.Sprintf(expression, len(args)))
	}
	if patch.SetStandardNo {
		add("standard_no = $%d", patch.StandardNo)
		add("ident = $%d", nullableString(resolveIdent(patch.StandardNo)))
	}
	if patch.SetStandardName {
		add("standard_name = $%d", patch.StandardName)
	}
	if patch.SetStatus {
		add("status = $%d", patch.Status)
	}
	if patch.SetCategory {
		add("category = $%d", nullableString(patch.Category))
	}
	if patch.SetPublishDate {
		add("publish_date = $%d::date", nullableString(patch.PublishDate))
	}
	if patch.SetImplementDate {
		add("implement_date = $%d::date", nullableString(patch.ImplementDate))
	}
	if patch.SetAbolishDate {
		add("abolish_date = $%d::date", nullableString(patch.AbolishDate))
	}
	if patch.SetReplaceInfo {
		add("replace_info = $%d", nullableString(patch.ReplaceInfo))
	}
	if len(sets) == 0 {
		return s.getStandard(ctx, id)
	}
	args = append(args, id)
	query := "UPDATE standard SET " + strings.Join(sets, ", ") +
		fmt.Sprintf(", updated_at = now() WHERE id = $%d RETURNING ", len(args)) + standardColumns
	item, err := scanStandard(s.pool.QueryRow(ctx, query, args...))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, mapConflict(err, "标准编号与名称已存在")
	}
	return &item, nil
}

func (s *Service) deleteStandard(ctx context.Context, id int64) (bool, error) {
	tag, err := s.pool.Exec(ctx, "DELETE FROM standard WHERE id = $1", id)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (s *Service) deleteStandards(ctx context.Context, ids []int64) (int64, error) {
	if len(ids) == 0 {
		return 0, nil
	}
	tag, err := s.pool.Exec(ctx, "DELETE FROM standard WHERE id = ANY($1::bigint[])", ids)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (s *Service) clearStandards(ctx context.Context) (int64, error) {
	tag, err := s.pool.Exec(ctx, "DELETE FROM standard")
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

func (s *Service) listCategories(ctx context.Context) ([]CategoryCount, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT category, count(*)::bigint
		FROM standard
		WHERE category IS NOT NULL AND btrim(category) <> ''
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

func (s *Service) importStandards(ctx context.Context, items []standardFields) (int64, error) {
	const batchSize = 500
	var inserted int64
	for start := 0; start < len(items); start += batchSize {
		end := min(start+batchSize, len(items))
		var args []any
		var tuples []string
		for _, item := range items[start:end] {
			base := len(args)
			args = append(args,
				item.StandardNo, item.StandardName, item.Status,
				nullableString(item.Category), nullableString(item.PublishDate),
				nullableString(item.ImplementDate), nullableString(item.AbolishDate),
				nullableString(item.ReplaceInfo), nullableString(resolveIdent(item.StandardNo)),
			)
			tuples = append(tuples, fmt.Sprintf(
				"($%d, $%d, $%d, $%d, $%d::date, $%d::date, $%d::date, $%d, $%d)",
				base+1, base+2, base+3, base+4, base+5, base+6, base+7, base+8, base+9,
			))
		}
		tag, err := s.pool.Exec(ctx, `
			INSERT INTO standard
				(standard_no, standard_name, status, category, publish_date,
				 implement_date, abolish_date, replace_info, ident)
			VALUES `+strings.Join(tuples, ", ")+`
			ON CONFLICT (standard_no, standard_name) DO NOTHING`, args...)
		if err != nil {
			return inserted, err
		}
		inserted += tag.RowsAffected()
	}
	return inserted, nil
}

func (s *Service) listForExport(ctx context.Context, params listParams, limit int) ([]Standard, bool, error) {
	where, args := standardWhere(params.Search, params.Status, params.Category)
	limit++
	args = append(args, limit)
	rows, err := s.pool.Query(ctx, "SELECT "+standardColumns+" FROM standard"+where+
		standardOrder(params.SortField, params.SortOrder)+
		fmt.Sprintf(" LIMIT $%d", len(args)), args...)
	if err != nil {
		return nil, false, err
	}
	defer rows.Close()
	items := make([]Standard, 0, limit)
	for rows.Next() {
		item, err := scanStandard(rows)
		if err != nil {
			return nil, false, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	truncated := len(items) > limit-1
	if truncated {
		items = items[:limit-1]
	}
	return items, truncated, nil
}

func (s *Service) listAgentIndex(ctx context.Context) ([]AgentStandard, *time.Time, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, standard_no, standard_name, status, category,
		       to_char(publish_date, 'YYYY-MM-DD'),
		       to_char(implement_date, 'YYYY-MM-DD'),
		       to_char(abolish_date, 'YYYY-MM-DD'),
		       replace_info, ident, updated_at
		FROM standard
		ORDER BY standard_no ASC, id ASC`)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	items := make([]AgentStandard, 0)
	var maxUpdatedAt *time.Time
	for rows.Next() {
		var item AgentStandard
		var updatedAt time.Time
		if err := rows.Scan(
			&item.ID, &item.StandardNo, &item.StandardName, &item.Status, &item.Category,
			&item.PublishDate, &item.ImplementDate, &item.AbolishDate,
			&item.ReplaceInfo, &item.Ident, &updatedAt,
		); err != nil {
			return nil, nil, err
		}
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

func mapConflict(err error, message string) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return &resource.Error{Status: 409, Code: "standard_conflict", Message: message}
	}
	return err
}
