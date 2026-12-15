package reactoranalytics

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// sqlExecutor 让数据集与字段写入既能走连接池，也能在同一事务中提交。
type sqlExecutor interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

const datasetColumns = `id, data_source_id, schema_name, table_name, label, description,
	time_field, grain, status, created_at, updated_at`

func scanDataset(row pgx.Row) (*Dataset, error) {
	var ds Dataset
	err := row.Scan(&ds.ID, &ds.DataSourceID, &ds.Schema, &ds.Table, &ds.Label, &ds.Description,
		&ds.TimeField, &ds.Grain, &ds.Status, &ds.CreatedAt, &ds.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &ds, nil
}

func (s *Service) queryDatasets(ctx context.Context, dataSourceID string) ([]Dataset, error) {
	query := `SELECT ` + datasetColumns + ` FROM analytics_dataset ORDER BY created_at`
	args := []any{}
	if dataSourceID != "" {
		query = `SELECT ` + datasetColumns + ` FROM analytics_dataset WHERE data_source_id = $1 ORDER BY created_at`
		args = append(args, dataSourceID)
	}
	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := []Dataset{}
	for rows.Next() {
		ds, err := scanDataset(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, *ds)
	}
	return items, rows.Err()
}

func (s *Service) loadDataset(ctx context.Context, id string) (*Dataset, error) {
	return scanDataset(s.pool.QueryRow(ctx, `SELECT `+datasetColumns+` FROM analytics_dataset WHERE id = $1`, id))
}

func (s *Service) findDataset(ctx context.Context, dataSourceID, ref string) (*Dataset, error) {
	return scanDataset(s.pool.QueryRow(ctx, `SELECT `+datasetColumns+`
		FROM analytics_dataset
		WHERE data_source_id = $1
		  AND (table_name = $2 OR schema_name || '.' || table_name = $2)
		ORDER BY CASE WHEN schema_name = 'public' THEN 0 ELSE 1 END
		LIMIT 1`, dataSourceID, ref))
}

func (s *Service) insertDataset(ctx context.Context, ds *Dataset) error {
	return insertDatasetWith(ctx, s.pool, ds)
}

func insertDatasetWith(ctx context.Context, db sqlExecutor, ds *Dataset) error {
	return db.QueryRow(ctx, `INSERT INTO analytics_dataset
			(data_source_id, schema_name, table_name, label, description, time_field, grain, status)
		VALUES ($1, $2, $3, $4, $5, $6, $7, 'draft')
		RETURNING id, status, created_at, updated_at`,
		ds.DataSourceID, ds.Schema, ds.Table, ds.Label, ds.Description, ds.TimeField, ds.Grain,
	).Scan(&ds.ID, &ds.Status, &ds.CreatedAt, &ds.UpdatedAt)
}

func (s *Service) saveDataset(ctx context.Context, ds *Dataset) error {
	return s.pool.QueryRow(ctx, `UPDATE analytics_dataset
		SET label = $2, description = $3, time_field = $4, grain = $5, status = $6, updated_at = now()
		WHERE id = $1 RETURNING updated_at`,
		ds.ID, ds.Label, ds.Description, ds.TimeField, ds.Grain, ds.Status,
	).Scan(&ds.UpdatedAt)
}

func (s *Service) removeDataset(ctx context.Context, id string) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM analytics_dataset WHERE id = $1`, id)
	return err
}

const fieldColumns = `id, dataset_id, column_name, label, role, data_type, unit, description, ordinal`

func scanField(row pgx.Row) (*Field, error) {
	var f Field
	err := row.Scan(&f.ID, &f.DatasetID, &f.Column, &f.Label, &f.Role, &f.DataType,
		&f.Unit, &f.Description, &f.Ordinal)
	if err != nil {
		return nil, err
	}
	return &f, nil
}

func (s *Service) queryFields(ctx context.Context, datasetID string) ([]Field, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+fieldColumns+`
		FROM analytics_field WHERE dataset_id = $1 ORDER BY ordinal, column_name`, datasetID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := []Field{}
	for rows.Next() {
		f, err := scanField(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, *f)
	}
	return items, rows.Err()
}

func (s *Service) insertFields(ctx context.Context, fields []Field) error {
	return insertFieldsWith(ctx, s.pool, fields)
}

func insertFieldsWith(ctx context.Context, db sqlExecutor, fields []Field) error {
	for _, f := range fields {
		_, err := db.Exec(ctx, `INSERT INTO analytics_field
				(dataset_id, column_name, label, role, data_type, unit, description, ordinal)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
			ON CONFLICT (dataset_id, column_name) DO NOTHING`,
			f.DatasetID, f.Column, f.Label, f.Role, f.DataType, f.Unit, f.Description, f.Ordinal)
		if err != nil {
			return fmt.Errorf("保存字段 %s 失败：%w", f.Column, err)
		}
	}
	return nil
}

func (s *Service) loadField(ctx context.Context, id string) (*Field, error) {
	return scanField(s.pool.QueryRow(ctx, `SELECT `+fieldColumns+` FROM analytics_field WHERE id = $1`, id))
}

func (s *Service) saveField(ctx context.Context, f *Field) error {
	_, err := s.pool.Exec(ctx, `UPDATE analytics_field
		SET label = $2, role = $3, unit = $4, description = $5, updated_at = now()
		WHERE id = $1`, f.ID, f.Label, f.Role, f.Unit, f.Description)
	return err
}

const metricColumns = `id, dataset_id, name, label, expression, aggregation, unit, description, status, created_at, updated_at`

func scanMetric(row pgx.Row) (*Metric, error) {
	var m Metric
	err := row.Scan(&m.ID, &m.DatasetID, &m.Name, &m.Label, &m.Expression, &m.Aggregation,
		&m.Unit, &m.Description, &m.Status, &m.CreatedAt, &m.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &m, nil
}

func (s *Service) queryMetrics(ctx context.Context, datasetID string) ([]Metric, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+metricColumns+`
		FROM analytics_metric WHERE dataset_id = $1 ORDER BY created_at`, datasetID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := []Metric{}
	for rows.Next() {
		m, err := scanMetric(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, *m)
	}
	return items, rows.Err()
}

func (s *Service) insertMetric(ctx context.Context, m *Metric) error {
	return s.pool.QueryRow(ctx, `INSERT INTO analytics_metric
			(dataset_id, name, label, expression, aggregation, unit, description, status)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		RETURNING id, created_at, updated_at`,
		m.DatasetID, m.Name, m.Label, m.Expression, m.Aggregation, m.Unit, m.Description, m.Status,
	).Scan(&m.ID, &m.CreatedAt, &m.UpdatedAt)
}

func (s *Service) loadMetric(ctx context.Context, id string) (*Metric, error) {
	return scanMetric(s.pool.QueryRow(ctx, `SELECT `+metricColumns+` FROM analytics_metric WHERE id = $1`, id))
}

func (s *Service) saveMetric(ctx context.Context, m *Metric) error {
	return s.pool.QueryRow(ctx, `UPDATE analytics_metric
		SET name = $2, label = $3, expression = $4, aggregation = $5, unit = $6, description = $7,
		    status = $8, updated_at = now()
		WHERE id = $1 RETURNING updated_at`,
		m.ID, m.Name, m.Label, m.Expression, m.Aggregation, m.Unit, m.Description, m.Status,
	).Scan(&m.UpdatedAt)
}

func (s *Service) removeMetric(ctx context.Context, id string) error {
	_, err := s.pool.Exec(ctx, `DELETE FROM analytics_metric WHERE id = $1`, id)
	return err
}
