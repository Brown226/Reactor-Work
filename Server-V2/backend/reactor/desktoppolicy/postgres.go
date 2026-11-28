package reactordesktoppolicy

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func (s *Service) getPolicy(ctx context.Context) (storedPolicy, error) {
	var (
		raw       []byte
		updatedAt time.Time
		updatedBy *string
	)
	err := s.pool.QueryRow(ctx,
		`SELECT policy, updated_at, updated_by FROM desktop_policy WHERE id = 1`,
	).Scan(&raw, &updatedAt, &updatedBy)
	if errors.Is(err, pgx.ErrNoRows) {
		return storedPolicy{Policy: defaultPolicy()}, nil
	}
	if err != nil {
		return storedPolicy{}, err
	}
	updatedAt = updatedAt.UTC()
	policy, err := normalizeStoredPolicy(raw)
	if err != nil {
		return storedPolicy{}, err
	}
	return storedPolicy{Policy: policy, UpdatedAt: &updatedAt, UpdatedBy: updatedBy}, nil
}

func (s *Service) putPolicy(ctx context.Context, policy Policy, actor *string) error {
	content, err := json.Marshal(policy)
	if err != nil {
		return err
	}
	var updatedBy *string
	if actor != nil {
		if value := strings.TrimSpace(*actor); value != "" {
			updatedBy = &value
		}
	}
	_, err = s.pool.Exec(ctx, `
		INSERT INTO desktop_policy (id, policy, updated_at, updated_by)
		VALUES (1, $1, clock_timestamp(), $2)
		ON CONFLICT (id) DO UPDATE SET
			policy = EXCLUDED.policy,
			updated_at = clock_timestamp(),
			updated_by = EXCLUDED.updated_by`,
		content, updatedBy)
	return err
}
