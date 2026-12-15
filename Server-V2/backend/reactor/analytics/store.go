package reactoranalytics

import (
	"context"
	"encoding/json"
)

const dataSourceSelect = `SELECT id::text, name, kind, host, port, database_name, username, ssl_mode, status,
	password_secret <> '', last_checked_at, last_error, created_at, updated_at
	FROM analytics_data_source`

type rowScanner interface {
	Scan(dest ...any) error
}

func scanDataSource(row rowScanner) (DataSource, error) {
	var ds DataSource
	err := row.Scan(&ds.ID, &ds.Name, &ds.Kind, &ds.Host, &ds.Port, &ds.Database, &ds.Username,
		&ds.SSLMode, &ds.Status, &ds.PasswordSet, &ds.LastCheckedAt, &ds.LastError, &ds.CreatedAt, &ds.UpdatedAt)
	return ds, err
}

func (s *Service) queryDataSources(ctx context.Context) ([]DataSource, error) {
	rows, err := s.pool.Query(ctx, dataSourceSelect+` ORDER BY created_at DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]DataSource, 0)
	for rows.Next() {
		ds, err := scanDataSource(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, ds)
	}
	return items, rows.Err()
}

func (s *Service) loadDataSource(ctx context.Context, id string) (DataSource, error) {
	return scanDataSource(s.pool.QueryRow(ctx, dataSourceSelect+` WHERE id = $1::uuid`, id))
}

func (s *Service) getDataSourceSecret(ctx context.Context, id string) (string, error) {
	var value string
	err := s.pool.QueryRow(ctx, `SELECT password_secret FROM analytics_data_source WHERE id = $1::uuid`, id).Scan(&value)
	return value, err
}

func (s *Service) insertDataSource(ctx context.Context, in dataSourceInput, passwordSecret, createdBy string) (DataSource, error) {
	kind, err := normalizeDataSourceKind(in.Kind)
	if err != nil {
		return DataSource{}, err
	}
	in.Kind = kind
	return scanDataSource(s.pool.QueryRow(ctx, `INSERT INTO analytics_data_source
		(name, kind, host, port, database_name, username, password_secret, ssl_mode, status, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, nullif($10, '')::uuid)
		RETURNING id::text, name, kind, host, port, database_name, username, ssl_mode, status,
			password_secret <> '', last_checked_at, last_error, created_at, updated_at`,
		in.Name, in.Kind, in.Host, in.Port, in.Database, in.Username, passwordSecret, in.SSLMode, in.Status, createdBy))
}

func (s *Service) saveDataSource(ctx context.Context, id string, in dataSourceInput, passwordSecret string) (DataSource, error) {
	kind, err := normalizeDataSourceKind(in.Kind)
	if err != nil {
		return DataSource{}, err
	}
	in.Kind = kind
	return scanDataSource(s.pool.QueryRow(ctx, `UPDATE analytics_data_source SET
		name = $2, kind = $3, host = $4, port = $5, database_name = $6, username = $7,
		password_secret = $8, ssl_mode = $9, status = $10, updated_at = now()
		WHERE id = $1::uuid
		RETURNING id::text, name, kind, host, port, database_name, username, ssl_mode, status,
			password_secret <> '', last_checked_at, last_error, created_at, updated_at`,
		id, in.Name, in.Kind, in.Host, in.Port, in.Database, in.Username, passwordSecret, in.SSLMode, in.Status))
}

func (s *Service) removeDataSource(ctx context.Context, id string) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM analytics_data_source WHERE id = $1::uuid`, id)
	return err
}

func (s *Service) markDataSourceChecked(ctx context.Context, id, lastError string) error {
	_, err := s.pool.Exec(ctx, `UPDATE analytics_data_source
		SET last_checked_at = now(), last_error = $2, updated_at = now() WHERE id = $1::uuid`, id, lastError)
	return err
}

func (s *Service) insertQuery(ctx context.Context, dataSourceID, datasetID, userID, question string, plan []byte,
	sql, status, errText string, rowCount, elapsedMS int) (string, error) {
	var id string
	var planArg any
	if len(plan) > 0 {
		planArg = string(plan)
	}
	err := s.pool.QueryRow(ctx, `INSERT INTO analytics_query
		(data_source_id, dataset_id, user_id, question, plan, sql, status, error, row_count, elapsed_ms)
		VALUES ($1::uuid, nullif($2, '')::uuid, nullif($3, '')::uuid, $4, $5::jsonb, $6, $7, $8, $9, $10)
		RETURNING id::text`,
		dataSourceID, datasetID, userID, question, planArg, sql, status, errText, rowCount, elapsedMS).Scan(&id)
	return id, err
}

func (s *Service) insertQueryResult(ctx context.Context, queryID string, result QueryResult) error {
	columns, err := json.Marshal(result.Columns)
	if err != nil {
		return err
	}
	rows, err := json.Marshal(result.Rows)
	if err != nil {
		return err
	}
	_, err = s.pool.Exec(ctx, `INSERT INTO analytics_query_result (query_id, columns, rows, truncated)
		VALUES ($1::uuid, $2::jsonb, $3::jsonb, $4)`, queryID, string(columns), string(rows), result.Truncated)
	return err
}

func (s *Service) loadQuery(ctx context.Context, id string) (QueryRecord, error) {
	var record QueryRecord
	var columns, rows, plan []byte
	var truncated bool
	err := s.pool.QueryRow(ctx, `SELECT q.id::text, q.data_source_id::text, COALESCE(q.dataset_id::text, ''),
			COALESCE(q.user_id::text, ''), q.question, COALESCE(q.plan::text, ''), q.sql, q.status, q.error,
			q.row_count, q.elapsed_ms, q.created_at, r.columns, r.rows, r.truncated
		FROM analytics_query q LEFT JOIN analytics_query_result r ON r.query_id = q.id
		WHERE q.id = $1::uuid`, id).Scan(&record.ID, &record.DataSourceID, &record.DatasetID, &record.UserID,
		&record.Question, &plan, &record.SQL,
		&record.Status, &record.Error, &record.RowCount, &record.ElapsedMS, &record.CreatedAt,
		&columns, &rows, &truncated)
	if err != nil {
		return record, err
	}
	if len(plan) > 0 {
		record.Plan = json.RawMessage(plan)
	}
	if len(columns) > 0 {
		result := QueryResult{Truncated: truncated}
		if err := json.Unmarshal(columns, &result.Columns); err != nil {
			return record, err
		}
		if err := json.Unmarshal(rows, &result.Rows); err != nil {
			return record, err
		}
		record.Result = &result
	}
	return record, nil
}
