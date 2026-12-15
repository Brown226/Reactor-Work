package reactoranalytics

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"
)

const rowRuleSelect = `SELECT r.id, r.dataset_id, r.field_id, f.column_name, r.subject_type, r.subject_id,
	r.operator, r.values, r.created_at, r.updated_at
	FROM analytics_row_rule r JOIN analytics_field f ON f.id = r.field_id`

func scanRowRule(row pgx.Row) (*RowRule, error) {
	var rule RowRule
	var raw []byte
	err := row.Scan(&rule.ID, &rule.DatasetID, &rule.FieldID, &rule.Column, &rule.SubjectType,
		&rule.SubjectID, &rule.Operator, &raw, &rule.CreatedAt, &rule.UpdatedAt)
	if err != nil {
		return nil, err
	}
	rule.Values = []string{}
	_ = json.Unmarshal(raw, &rule.Values)
	return &rule, nil
}

func (s *Service) queryRowRules(ctx context.Context, datasetID string) ([]RowRule, error) {
	rows, err := s.pool.Query(ctx, rowRuleSelect+` WHERE r.dataset_id = $1 ORDER BY r.created_at`, datasetID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := []RowRule{}
	for rows.Next() {
		rule, err := scanRowRule(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, *rule)
	}
	return items, rows.Err()
}

func (s *Service) loadRowRule(ctx context.Context, id string) (*RowRule, error) {
	return scanRowRule(s.pool.QueryRow(ctx, rowRuleSelect+` WHERE r.id = $1`, id))
}

func (s *Service) insertRowRule(ctx context.Context, rule *RowRule) error {
	values, err := json.Marshal(rule.Values)
	if err != nil {
		return err
	}
	return s.pool.QueryRow(ctx, `INSERT INTO analytics_row_rule
			(dataset_id, field_id, subject_type, subject_id, operator, values)
		VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::jsonb)
		RETURNING id, created_at, updated_at`,
		rule.DatasetID, rule.FieldID, rule.SubjectType, rule.SubjectID, rule.Operator, string(values),
	).Scan(&rule.ID, &rule.CreatedAt, &rule.UpdatedAt)
}

func (s *Service) saveRowRule(ctx context.Context, rule *RowRule) error {
	values, err := json.Marshal(rule.Values)
	if err != nil {
		return err
	}
	return s.pool.QueryRow(ctx, `UPDATE analytics_row_rule
		SET operator = $2, values = $3::jsonb, updated_at = now()
		WHERE id = $1 RETURNING updated_at`,
		rule.ID, rule.Operator, string(values),
	).Scan(&rule.UpdatedAt)
}

func (s *Service) removeRowRule(ctx context.Context, id string) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM analytics_row_rule WHERE id = $1`, id)
	return err
}

const columnRuleSelect = `SELECT r.id, f.dataset_id, r.field_id, f.column_name, f.label,
	r.subject_type, r.subject_id, r.mask, r.created_at, r.updated_at
	FROM analytics_column_rule r JOIN analytics_field f ON f.id = r.field_id`

func scanColumnRule(row pgx.Row) (*ColumnRule, error) {
	var rule ColumnRule
	err := row.Scan(&rule.ID, &rule.DatasetID, &rule.FieldID, &rule.Column, &rule.Label,
		&rule.SubjectType, &rule.SubjectID, &rule.Mask, &rule.CreatedAt, &rule.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &rule, nil
}

func (s *Service) queryColumnRules(ctx context.Context, datasetID string) ([]ColumnRule, error) {
	rows, err := s.pool.Query(ctx, columnRuleSelect+` WHERE f.dataset_id = $1 ORDER BY f.ordinal`, datasetID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := []ColumnRule{}
	for rows.Next() {
		rule, err := scanColumnRule(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, *rule)
	}
	return items, rows.Err()
}

func (s *Service) loadColumnRule(ctx context.Context, id string) (*ColumnRule, error) {
	return scanColumnRule(s.pool.QueryRow(ctx, columnRuleSelect+` WHERE r.id = $1`, id))
}

func (s *Service) insertColumnRule(ctx context.Context, rule *ColumnRule) error {
	return s.pool.QueryRow(ctx, `INSERT INTO analytics_column_rule
			(field_id, subject_type, subject_id, mask)
		VALUES ($1::uuid, $2, $3, $4)
		RETURNING id, created_at, updated_at`,
		rule.FieldID, rule.SubjectType, rule.SubjectID, rule.Mask,
	).Scan(&rule.ID, &rule.CreatedAt, &rule.UpdatedAt)
}

func (s *Service) saveColumnRule(ctx context.Context, rule *ColumnRule) error {
	return s.pool.QueryRow(ctx, `UPDATE analytics_column_rule
		SET mask = $2, updated_at = now() WHERE id = $1 RETURNING updated_at`,
		rule.ID, rule.Mask,
	).Scan(&rule.UpdatedAt)
}

func (s *Service) removeColumnRule(ctx context.Context, id string) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM analytics_column_rule WHERE id = $1`, id)
	return err
}

const trustedColumns = `id, dataset_id, question, plan, expected_columns, expected_rows, status, created_at, updated_at`

func scanTrustedQuery(row pgx.Row) (*TrustedQuery, error) {
	var item TrustedQuery
	var plan, columns, rows []byte
	err := row.Scan(&item.ID, &item.DatasetID, &item.Question, &plan, &columns, &rows,
		&item.Status, &item.CreatedAt, &item.UpdatedAt)
	if err != nil {
		return nil, err
	}
	item.Plan = append(json.RawMessage(nil), plan...)
	_ = json.Unmarshal(columns, &item.ExpectedColumns)
	_ = json.Unmarshal(rows, &item.ExpectedRows)
	if item.ExpectedColumns == nil {
		item.ExpectedColumns = []Column{}
	}
	if item.ExpectedRows == nil {
		item.ExpectedRows = [][]any{}
	}
	return &item, nil
}

func (s *Service) queryTrustedQueries(ctx context.Context, datasetID string) ([]TrustedQuery, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+trustedColumns+`
		FROM analytics_trusted_query WHERE dataset_id = $1 ORDER BY created_at`, datasetID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := []TrustedQuery{}
	for rows.Next() {
		item, err := scanTrustedQuery(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, *item)
	}
	return items, rows.Err()
}

func (s *Service) loadTrustedQuery(ctx context.Context, id string) (*TrustedQuery, error) {
	return scanTrustedQuery(s.pool.QueryRow(ctx, `SELECT `+trustedColumns+`
		FROM analytics_trusted_query WHERE id = $1`, id))
}

func (s *Service) insertTrustedQuery(ctx context.Context, item *TrustedQuery) error {
	columns, err := json.Marshal(item.ExpectedColumns)
	if err != nil {
		return err
	}
	rows, err := json.Marshal(item.ExpectedRows)
	if err != nil {
		return err
	}
	return s.pool.QueryRow(ctx, `INSERT INTO analytics_trusted_query
			(dataset_id, question, plan, expected_columns, expected_rows, status)
		VALUES ($1::uuid, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6)
		RETURNING id, created_at, updated_at`,
		item.DatasetID, item.Question, string(item.Plan), string(columns), string(rows), item.Status,
	).Scan(&item.ID, &item.CreatedAt, &item.UpdatedAt)
}

func (s *Service) setTrustedQueryStatus(ctx context.Context, id, status string) error {
	_, err := s.pool.Exec(ctx, `UPDATE analytics_trusted_query SET status = $2, updated_at = now() WHERE id = $1`, id, status)
	return err
}

func (s *Service) removeTrustedQuery(ctx context.Context, id string) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM analytics_trusted_query WHERE id = $1`, id)
	return err
}

func (s *Service) loadQueryPlan(ctx context.Context, id string) ([]byte, error) {
	var plan []byte
	err := s.pool.QueryRow(ctx, `SELECT plan FROM analytics_query WHERE id = $1::uuid`, id).Scan(&plan)
	return plan, err
}
