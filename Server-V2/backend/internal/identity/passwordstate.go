package identity

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
)

const passwordChangeRequiredCode = "password_change_required"

func (s *Service) passwordChangeRequired(ctx context.Context, userID string) (bool, error) {
	if userID == "" {
		return false, nil
	}
	var required bool
	err := s.db.QueryRow(ctx, `
		SELECT must_change_password
		FROM user_password_change_state
		WHERE user_id = $1`, userID).Scan(&required)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return required, err
}

func (s *Service) markPasswordChangeRequired(ctx context.Context, userID string) error {
	_, err := s.db.Exec(ctx, `
		INSERT INTO user_password_change_state (user_id, must_change_password, updated_at)
		VALUES ($1, true, now())
		ON CONFLICT (user_id) DO UPDATE
		SET must_change_password = true, updated_at = now()`, userID)
	return err
}

func (s *Service) markPasswordChangeRequiredTx(ctx context.Context, tx pgx.Tx, userID string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO user_password_change_state (user_id, must_change_password, updated_at)
		VALUES ($1, true, now())
		ON CONFLICT (user_id) DO UPDATE
		SET must_change_password = true, updated_at = now()`, userID)
	return err
}

func (s *Service) clearPasswordChangeRequiredTx(ctx context.Context, tx pgx.Tx, userID string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO user_password_change_state (user_id, must_change_password, updated_at)
		VALUES ($1, false, now())
		ON CONFLICT (user_id) DO UPDATE
		SET must_change_password = false, updated_at = now()`, userID)
	return err
}

func passwordChangeAllowedPath(path string) bool {
	switch path {
	case "/api/auth/v1/session",
		"/api/auth/v1/profile",
		"/api/auth/v1/profile/password",
		"/api/auth/v1/logout",
		"/api/v1/me":
		return true
	default:
		return false
	}
}

func rejectPasswordChangeRequired(w http.ResponseWriter, r *http.Request) {
	writeError(r.Context(), w, http.StatusForbidden, passwordChangeRequiredCode, "首次登录或密码被重置后需要先修改密码")
}
