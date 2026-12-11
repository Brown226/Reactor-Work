package identity

import (
	"context"
	"errors"
	"net/http"
	"strings"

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
		// 桌面端改密走 Bearer 的 /api/v1/me/password；漏了它，强制改密弹窗自己会被拦。
		"/api/v1/me",
		"/api/v1/me/password":
		return true
	default:
		// 登录/授权链路必须放行：否则默认密码账号连 OAuth 授权页都进不去，
		// 表现为「授权请求访问失败」，用户根本无法完成登录后再被要求改密。
		// client-requests 是客户端登录确认页实际调用的接口（GET 详情 + POST complete），
		// 少了它，桌面端仍会卡在「确认授权」这一步。
		return strings.HasPrefix(path, "/oauth/") ||
			strings.HasPrefix(path, "/api/auth/v1/oauth/") ||
			strings.HasPrefix(path, "/api/auth/v1/client-requests/") ||
			path == "/api/auth/v1/device/decision"
	}
}

func rejectPasswordChangeRequired(w http.ResponseWriter, r *http.Request) {
	writeError(r.Context(), w, http.StatusForbidden, passwordChangeRequiredCode, "首次登录或密码被重置后需要先修改密码")
}
