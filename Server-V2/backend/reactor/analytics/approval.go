package reactoranalytics

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

// DatasetReview 是数据集的审批状态与最近一次审核信息。
type DatasetReview struct {
	DatasetID   string     `json:"datasetId"`
	Status      string     `json:"status"`
	SubmittedAt *time.Time `json:"submittedAt,omitempty"`
	SubmittedBy string     `json:"submittedBy,omitempty"`
	PublishedAt *time.Time `json:"publishedAt,omitempty"`
	PublishedBy string     `json:"publishedBy,omitempty"`
	ReviewNote  string     `json:"reviewNote,omitempty"`
}

// datasetSnapshot 是发布时固化的语义模型，用于回溯“当时到底改了什么”。
type datasetSnapshot struct {
	Dataset Dataset  `json:"dataset"`
	Fields  []Field  `json:"fields"`
	Metrics []Metric `json:"metrics"`
}

type DatasetVersion struct {
	ID          string          `json:"id"`
	DatasetID   string          `json:"datasetId"`
	Version     int             `json:"version"`
	Snapshot    datasetSnapshot `json:"snapshot"`
	PublishedBy string          `json:"publishedBy,omitempty"`
	PublishedAt time.Time       `json:"publishedAt"`
}

type DriftColumn struct {
	Column       string `json:"column"`
	Label        string `json:"label,omitempty"`
	ModelType    string `json:"modelType,omitempty"`
	DatabaseType string `json:"databaseType,omitempty"`
}

type DriftReport struct {
	DatasetID         string         `json:"datasetId"`
	Table             string         `json:"table"`
	TableExists       bool           `json:"tableExists"`
	MissingInDatabase []DriftColumn  `json:"missingInDatabase"`
	MissingInModel    []SchemaColumn `json:"missingInModel"`
	TypeMismatch      []DriftColumn  `json:"typeMismatch"`
	CheckedAt         time.Time      `json:"checkedAt"`
}

func (s *Service) loadDatasetReview(ctx context.Context, id string) (*DatasetReview, error) {
	var review DatasetReview
	var submittedAt, publishedAt sql.NullTime
	err := s.pool.QueryRow(ctx, `SELECT id, status, submitted_at, COALESCE(submitted_by::text, ''),
			published_at, COALESCE(published_by::text, ''), review_note
		FROM analytics_dataset WHERE id = $1`, id).Scan(
		&review.DatasetID, &review.Status, &submittedAt, &review.SubmittedBy,
		&publishedAt, &review.PublishedBy, &review.ReviewNote,
	)
	if err != nil {
		return nil, err
	}
	if submittedAt.Valid {
		value := submittedAt.Time
		review.SubmittedAt = &value
	}
	if publishedAt.Valid {
		value := publishedAt.Time
		review.PublishedAt = &value
	}
	return &review, nil
}

// submitDatasetForReview 把草稿提交给审核；已提交或已发布的数据集不允许重复提交。
func (s *Service) submitDatasetForReview(ctx context.Context, id, userID string) error {
	tag, err := s.pool.Exec(ctx, `UPDATE analytics_dataset
		SET status = 'pending', submitted_at = now(), submitted_by = NULLIF($2, '')::uuid,
			review_note = '', updated_at = now()
		WHERE id = $1 AND status = 'draft'`, id, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return resource.InvalidCode("invalid_status", "只有草稿数据集可以提交审核")
	}
	return nil
}

// publishDataset 在事务里锁定数据集、校验 pending、写入版本快照并切换为 published。
func (s *Service) publishDataset(ctx context.Context, dataset *Dataset, fields []Field, metrics []Metric, userID, note string) (*DatasetVersion, error) {
	dataset.Status = "published"
	snapshot, err := json.Marshal(datasetSnapshot{Dataset: *dataset, Fields: fields, Metrics: metrics})
	if err != nil {
		return nil, err
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var status string
	if err := tx.QueryRow(ctx, `SELECT status FROM analytics_dataset WHERE id = $1 FOR UPDATE`, dataset.ID).Scan(&status); err != nil {
		return nil, err
	}
	if status != "pending" {
		return nil, resource.InvalidCode("invalid_status", "只有待审核的数据集可以发布")
	}
	var versionID string
	var version int
	var publishedAt time.Time
	err = tx.QueryRow(ctx, `INSERT INTO analytics_dataset_version (dataset_id, version, snapshot, published_by)
		SELECT $1, COALESCE(MAX(version), 0) + 1, $2::jsonb, NULLIF($3, '')::uuid
		FROM analytics_dataset_version WHERE dataset_id = $1
		RETURNING id, version, published_at`, dataset.ID, string(snapshot), userID).Scan(&versionID, &version, &publishedAt)
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE analytics_dataset
		SET status = 'published', published_at = now(), published_by = NULLIF($3, '')::uuid,
			review_note = $2, updated_at = now()
		WHERE id = $1`, dataset.ID, strings.TrimSpace(note), userID); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &DatasetVersion{
		ID: versionID, DatasetID: dataset.ID, Version: version,
		Snapshot:    datasetSnapshot{Dataset: *dataset, Fields: fields, Metrics: metrics},
		PublishedBy: userID, PublishedAt: publishedAt,
	}, nil
}

func (s *Service) rejectDatasetReview(ctx context.Context, id, note string) error {
	tag, err := s.pool.Exec(ctx, `UPDATE analytics_dataset
		SET status = 'draft', review_note = $2, submitted_at = NULL, submitted_by = NULL, updated_at = now()
		WHERE id = $1 AND status = 'pending'`, id, strings.TrimSpace(note))
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return resource.InvalidCode("invalid_status", "只有待审核的数据集可以驳回")
	}
	return nil
}

func (s *Service) unpublishDatasetReview(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `UPDATE analytics_dataset
		SET status = 'draft', published_at = NULL, published_by = NULL, updated_at = now()
		WHERE id = $1 AND status = 'published'`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return resource.InvalidCode("invalid_status", "只有已发布的数据集可以下线")
	}
	return nil
}

func (s *Service) queryDatasetVersions(ctx context.Context, datasetID string) ([]DatasetVersion, error) {
	rows, err := s.pool.Query(ctx, `SELECT id, dataset_id, version, snapshot,
			COALESCE(published_by::text, ''), published_at
		FROM analytics_dataset_version WHERE dataset_id = $1 ORDER BY version DESC`, datasetID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []DatasetVersion{}
	for rows.Next() {
		var item DatasetVersion
		var raw []byte
		if err := rows.Scan(&item.ID, &item.DatasetID, &item.Version, &raw, &item.PublishedBy, &item.PublishedAt); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(raw, &item.Snapshot); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
