package reactoranalytics

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

// loadSessionDataSource 返回当前用户在该会话绑定的数据源；未绑定返回空串。
func (s *Service) loadSessionDataSource(ctx context.Context, userID, sessionID string) (string, error) {
	var dataSourceID string
	err := s.pool.QueryRow(ctx, `SELECT data_source_id::text
		FROM analytics_session_binding
		WHERE user_id = $1::uuid AND session_id = $2`, userID, sessionID).Scan(&dataSourceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return dataSourceID, err
}

// saveSessionDataSource 在成功问数后写入/切换会话绑定的数据源。
func (s *Service) saveSessionDataSource(ctx context.Context, userID, sessionID, dataSourceID string) error {
	_, err := s.pool.Exec(ctx, `INSERT INTO analytics_session_binding (user_id, session_id, data_source_id)
		VALUES ($1::uuid, $2, $3::uuid)
		ON CONFLICT (user_id, session_id) DO UPDATE
		SET data_source_id = EXCLUDED.data_source_id, updated_at = now()`, userID, sessionID, dataSourceID)
	return err
}
