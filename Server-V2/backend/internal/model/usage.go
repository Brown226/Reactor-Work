package model

import (
	"context"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/model/sqlc"
)

type Call struct {
	ModelID, UserID, SessionID, RequestID, Status, ErrorCode string
	InputTokens, CachedInputTokens, OutputTokens             int64
	FirstTokenDurationMs                                     *int32
	StartedAt, CompletedAt                                   time.Time
	// ClientType 记录调用来源（desktop/web/...）；空串表示未采集。
	ClientType string
}

func (p *Postgres) RecordCall(ctx context.Context, call Call) error {
	result, err := sqlc.New(p.pool).RecordModelCall(ctx, sqlc.RecordModelCallParams{
		ModelID: call.ModelID, UserID: call.UserID, SessionID: call.SessionID, RequestID: call.RequestID,
		Status: call.Status, ErrorCode: call.ErrorCode,
		InputTokens: call.InputTokens, CachedInputTokens: call.CachedInputTokens,
		OutputTokens: call.OutputTokens, FirstTokenDurationMs: call.FirstTokenDurationMs,
		StartedAt: call.StartedAt, CompletedAt: call.CompletedAt,
		ClientType: call.ClientType,
	})
	if err != nil {
		return err
	}
	if result.RowsAffected() != 1 {
		return ErrNotFound
	}
	return nil
}
