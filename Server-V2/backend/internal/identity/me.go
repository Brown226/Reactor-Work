package identity

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/mail"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// updateSelf 允许登录用户修改自己的昵称与邮箱。
//
// 为什么不走浏览器 profile 接口：那条链要求浏览器会话 + CSRF，桌面端持 Bearer
// 令牌无法调用；这里只改 users.name / users.email，不触碰角色、状态、密码、
// 分组或令牌，身份（user id）不变，因此现有登录态继续有效。
//
// LDAP 账号同样允许修改：邮箱在本地库是登录凭据之一，下一次 LDAP 同步若回写
// 同名/同邮箱也不会破坏登录；不额外引入 auth_source 分支。
func (s *Service) updateSelf(w http.ResponseWriter, r *http.Request) {
	user, _ := UserFromContext(r.Context())
	var input struct {
		Name  *string `json:"name"`
		Email *string `json:"email"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || (input.Name == nil && input.Email == nil) {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "请提供要修改的昵称或邮箱")
		return
	}

	name, email := user.Name, user.Email
	if input.Name != nil {
		name = strings.TrimSpace(*input.Name)
		if name == "" || utf8.RuneCountInString(name) > 64 || containsControl(name) {
			writeError(r.Context(), w, http.StatusBadRequest, "invalid_name", "昵称需为 1–64 个字符，且不能包含控制字符")
			return
		}
	}
	if input.Email != nil {
		email = strings.ToLower(strings.TrimSpace(*input.Email))
		if !validSelfEmail(email) {
			writeError(r.Context(), w, http.StatusBadRequest, "invalid_email", "邮箱格式不正确")
			return
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	var updated User
	err := s.db.QueryRow(ctx, `
		UPDATE users
		SET name=$2, email=$3, updated_at=now()
		WHERE id=$1 AND deleted_at IS NULL
		RETURNING id, name, email, coalesce(avatar_url,''), role, status, joined_at, last_login_at`,
		user.ID, name, email,
	).Scan(
		&updated.ID, &updated.Name, &updated.Email, &updated.AvatarURL,
		&updated.Role, &updated.Status, &updated.JoinedAt, &updated.LastLoginAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(r.Context(), w, http.StatusUnauthorized, "unauthorized", "登录已失效，请重新登录")
		return
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		writeError(r.Context(), w, http.StatusConflict, "email_taken", "该邮箱已被其他账号使用")
		return
	}
	if err != nil {
		logging.Event(ctx, slog.Default(), slog.LevelError, "identity.request.failed", "更新个人资料失败", "module", "identity", "operation", "updateSelf", "user_id", user.ID, "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "保存失败，请重试")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(ctx, w, http.StatusOK, map[string]any{"user": updated})
}

func containsControl(value string) bool {
	for _, r := range value {
		if unicode.IsControl(r) {
			return true
		}
	}
	return false
}

func validSelfEmail(value string) bool {
	if value == "" || len(value) > 254 {
		return false
	}
	parsed, err := mail.ParseAddress(value)
	return err == nil && parsed.Address == value && strings.Contains(value, "@")
}
