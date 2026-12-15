package reactoranalytics

import (
	"context"
)

const feedbackSelect = `SELECT f.id::text, COALESCE(f.dataset_id::text, ''), f.query_id::text,
	f.question, f.expected, f.note, f.status, COALESCE(f.created_by::text, ''),
	f.created_at, f.updated_at
	FROM analytics_feedback f`

func scanFeedback(row interface{ Scan(...any) error }) (Feedback, error) {
	var item Feedback
	err := row.Scan(&item.ID, &item.DatasetID, &item.QueryID, &item.Question, &item.Expected,
		&item.Note, &item.Status, &item.CreatedBy, &item.CreatedAt, &item.UpdatedAt)
	return item, err
}

func (s *Service) insertFeedback(ctx context.Context, item *Feedback) error {
	return s.pool.QueryRow(ctx, `INSERT INTO analytics_feedback
		(query_id, dataset_id, question, expected, note, created_by)
		VALUES ($1::uuid, nullif($2, '')::uuid, $3, $4, $5, nullif($6, '')::uuid)
		RETURNING id::text`,
		item.QueryID, item.DatasetID, truncate(item.Question, 1000), truncate(item.Expected, 4000),
		truncate(item.Note, 2000), item.CreatedBy).Scan(&item.ID)
}

func (s *Service) queryFeedback(ctx context.Context, datasetID, status string) ([]Feedback, error) {
	rows, err := s.pool.Query(ctx, feedbackSelect+`
		WHERE ($1 = '' OR f.dataset_id = nullif($1, '')::uuid)
		  AND ($2 = '' OR f.status = $2)
		ORDER BY f.created_at DESC
		LIMIT 200`, datasetID, status)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]Feedback, 0)
	for rows.Next() {
		item, err := scanFeedback(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (s *Service) loadFeedback(ctx context.Context, id string) (Feedback, error) {
	return scanFeedback(s.pool.QueryRow(ctx, feedbackSelect+` WHERE f.id = $1::uuid`, id))
}

func (s *Service) setFeedbackStatus(ctx context.Context, id, status string) error {
	_, err := s.pool.Exec(ctx, `UPDATE analytics_feedback
		SET status = $2, updated_at = now() WHERE id = $1::uuid`, id, status)
	return err
}
