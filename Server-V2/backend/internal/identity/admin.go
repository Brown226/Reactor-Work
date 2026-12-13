package identity

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"slices"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/jackc/pgx/v5/pgtype"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/logging"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity/sqlc"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/web"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/member"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

func (s *Service) RegisterSharedAdminReads(get func(string, http.HandlerFunc)) {
	get("/users", func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if query.Has("q") || query.Has("id") || query.Has("limit") || query.Has("include_deleted") || query.Has("scope") {
			s.userCandidates(w, r, query)
			return
		}
		users, err := s.listUsers(r.Context())
		if err != nil {
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "读取用户列表失败", "module", "identity", "operation", "listUsers", "error", err)
			writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "读取用户失败")
			return
		}
		writeJSON(r.Context(), w, http.StatusOK, map[string]any{"users": users})
	})
}

func (s *Service) RegisterAdmin(router chi.Router) {
	router.Get("/me", func(w http.ResponseWriter, r *http.Request) {
		user, _ := UserFromContext(r.Context())
		writeJSON(r.Context(), w, http.StatusOK, user)
	})
	router.Post("/users", s.createUser)
	// Reactor：成员 Excel 批量导入（模板下载 + 上传解析，逐行结果）。
	router.Get("/users/import/template", s.userImportTemplate)
	router.Post("/users/import", s.importUsers)
	router.Patch("/users/{userID}", s.patchUser)
	router.Delete("/users/{userID}", s.deleteUser)
	router.Post("/users/{userID}/reset-password", s.resetUserPassword)
}

func (s *Service) RegisterAgent(router chi.Router) {
	router.With(RequireInteractive).Get("/users", s.searchUsers)
	router.Get("/me", func(w http.ResponseWriter, r *http.Request) {
		user, _ := UserFromContext(r.Context())
		groups, err := s.profileGroups(r.Context(), user.ID)
		if err != nil {
			// 分组只用于客户端「部门」字段回填；读不到则保持 null，不阻断身份读取。
			groups = nil
		}
		// 内嵌 User 保持原有顶层字段不变，只增量补 groups/has_password/login_name，避免破坏既有客户端契约。
		// login_name 单独取：User 来自鉴权上下文，不含账号名，而强制改密弹窗要显示「账号 gaosj」而不是 users.id 的 UUID。
		writeJSON(r.Context(), w, http.StatusOK, struct {
			User
			Groups      []profileGroup `json:"groups,omitempty"`
			HasPassword bool           `json:"has_password"`
			LoginName   string         `json:"login_name,omitempty"`
		}{User: user, Groups: groups, HasPassword: s.hasLocalPassword(r.Context(), user.ID), LoginName: s.loginName(r.Context(), user.ID)})
	})
	// 桌面端自改昵称/邮箱：浏览器 profile 接口要求会话 + CSRF，Bearer 客户端走这里。
	router.Patch("/me", s.updateSelf)
	// 桌面端内联改密：Bearer 会话即可，不要求浏览器会话/CSRF。
	router.Post("/me/password", s.changeMyPassword)
}

// loginName 读取账号名（users.login_name），供客户端把「账号」展示成 gaosj 而不是 UUID。
// LDAP/SSO 账号可能没有本地账号名，读不到时返回空串，由客户端回落到姓名。
func (s *Service) loginName(ctx context.Context, userID string) string {
	var value *string
	if err := s.db.QueryRow(ctx, `SELECT login_name FROM users WHERE id = $1 AND deleted_at IS NULL`, userID).Scan(&value); err != nil || value == nil {
		return ""
	}
	return strings.TrimSpace(*value)
}

// hasLocalPassword 判断账号是否具备本地密码（LDAP/SSO 账号没有）。
// 读取失败按「没有」处理：UI 隐藏表单，不会把错误暴露成可修改状态。
func (s *Service) hasLocalPassword(ctx context.Context, userID string) bool {
	var ok bool
	if err := s.db.QueryRow(ctx, `
		SELECT coalesce(auth_source,'local') = 'local' AND password_hash IS NOT NULL
		FROM users WHERE id = $1 AND deleted_at IS NULL`, userID).Scan(&ok); err != nil {
		return false
	}
	return ok
}

func (s *Service) changeMyPassword(w http.ResponseWriter, r *http.Request) {
	user, ok := UserFromContext(r.Context())
	if !ok {
		writeError(r.Context(), w, http.StatusUnauthorized, "unauthorized", "登录已失效，请重新登录")
		return
	}
	var input struct {
		OldPassword string `json:"oldPassword"`
		NewPassword string `json:"newPassword"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil || input.OldPassword == "" || input.NewPassword == "" {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "请提供原密码和新密码")
		return
	}
	if message := ValidateStrongPassword(input.NewPassword); message != "" {
		writeError(r.Context(), w, http.StatusBadRequest, "weak_password", message)
		return
	}
	updated, err := s.ChangePasswordForAgent(r.Context(), user, input.OldPassword, input.NewPassword)
	if err != nil {
		var webErr *web.Error
		if errors.As(err, &webErr) {
			writeError(r.Context(), w, webErr.Status, webErr.Code, webErr.Message)
			return
		}
		if errors.Is(err, ErrLegacyWebCredentials) {
			writeError(r.Context(), w, http.StatusUnauthorized, "invalid_credentials", "原密码不正确")
			return
		}
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "桌面端修改密码失败", "module", "identity", "operation", "changeMyPassword", "user_id", user.ID, "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "修改密码失败")
		return
	}
	writeJSON(r.Context(), w, http.StatusOK, map[string]any{"user": updated})
}

func (s *Service) RegisterMemberReads(get memberscope.Get) { get("/users/{userID}", s.getUser) }

func (s *Service) getUser(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
	w.Header().Set("Cache-Control", "private, no-store")
	var id pgtype.UUID
	if err := id.Scan(chi.URLParam(r, "userID")); err != nil || !id.Valid {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "用户 ID 无效")
		return
	}
	userID := id.String()
	if ids := scope.IDs(); ids != nil && !slices.Contains(ids, userID) {
		writeError(r.Context(), w, 404, "user_not_found", "用户不存在")
		return
	}
	user, err := s.adminUserByID(r.Context(), userID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(r.Context(), w, http.StatusNotFound, "user_not_found", "用户不存在")
		return
	}
	if err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "读取用户失败", "module", "identity", "operation", "getUser", "user_id", userID, "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "读取用户失败")
		return
	}
	writeJSON(r.Context(), w, http.StatusOK, user)
}

func (s *Service) patchUser(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Name   string `json:"name"`
		Role   string `json:"role"`
		Status string `json:"status"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&input); err != nil {
		slog.WarnContext(r.Context(), "操作失败", "module", "identity", "operation", "patchUser", "error", err)
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "请求格式无效")
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || (input.Role != "admin" && input.Role != "user") || (input.Status != "active" && input.Status != "disabled") {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "name、role 或 status 无效")
		return
	}
	current, _ := UserFromContext(r.Context())
	if current.ID == chi.URLParam(r, "userID") && (input.Role != "admin" || input.Status != "active") {
		writeError(r.Context(), w, http.StatusConflict, "cannot_disable_self", "不能停用自己或移除自己的管理员角色")
		return
	}
	user, err := s.updateUser(r.Context(), chi.URLParam(r, "userID"), input.Name, input.Role, input.Status, "")
	if err != nil {
		switch {
		case errors.Is(err, ErrNotFound), errors.Is(err, pgx.ErrNoRows):
			writeError(r.Context(), w, http.StatusNotFound, "user_not_found", "用户不存在")
		case errors.Is(err, member.ErrSeatsExceeded):
			writeError(r.Context(), w, http.StatusConflict, "seats_exceeded", member.ErrSeatsExceeded.Error())
		case errors.Is(err, member.ErrSeatsUnavailable):
			writeError(r.Context(), w, http.StatusServiceUnavailable, "seats_unavailable", member.ErrSeatsUnavailable.Error())
		case errors.Is(err, member.ErrWriterUnavailable):
			writeError(r.Context(), w, http.StatusServiceUnavailable, "member_writer_unavailable", "成员写入能力不可用")
		default:
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "更新用户失败", "module", "identity", "operation", "patchUser", "user_id", chi.URLParam(r, "userID"), "error", err)
			writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "更新用户失败")
		}
		return
	}
	writeJSON(r.Context(), w, http.StatusOK, user)
}

func (s *Service) resetUserPassword(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	// 重置后的默认密码与账号绑定（账号@123），管理员可以直接口头交付；
	// 该口令不满足强密码规则，登录后仍由 must_change_password 强制改密。
	var loginName *string
	if err := s.db.QueryRow(r.Context(), `SELECT login_name FROM users WHERE id = $1 AND deleted_at IS NULL`, chi.URLParam(r, "userID")).Scan(&loginName); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "读取账号失败", "module", "identity", "operation", "resetUserPassword", "user_id", chi.URLParam(r, "userID"), "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "重置密码失败")
		return
	}
	var err error
	password := ""
	if loginName != nil {
		password = strings.TrimSpace(*loginName)
	}
	if password != "" {
		password += "@123"
	} else {
		password, err = generatePassword()
		if err != nil {
			logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "生成重置密码失败", "module", "identity", "operation", "resetUserPassword", "user_id", chi.URLParam(r, "userID"), "error", err)
			writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "生成密码失败")
			return
		}
	}
	hash, err := hashPassword(password)
	if err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "重置用户密码失败", "module", "identity", "operation", "resetUserPassword", "user_id", chi.URLParam(r, "userID"), "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "重置密码失败")
		return
	}
	ctx := r.Context()
	tx, err := s.db.Begin(ctx)
	if err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "重置用户密码失败", "module", "identity", "operation", "resetUserPassword", "user_id", chi.URLParam(r, "userID"), "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "重置密码失败")
		return
	}
	defer func() {
		if err := tx.Rollback(ctx); err != nil && !errors.Is(err, pgx.ErrTxClosed) && ctx.Err() == nil {
			logging.Event(ctx, slog.Default(), slog.LevelError, "identity.request.failed", "回滚重置用户密码事务失败", "module", "identity", "operation", "resetUserPassword", "user_id", chi.URLParam(r, "userID"), "error", err)
		}
	}()
	q := sqlc.New(tx)
	user, err := q.GetUser(ctx, chi.URLParam(r, "userID"))
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(r.Context(), w, http.StatusNotFound, "user_not_found", "用户不存在")
		return
	}
	if err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "重置用户密码失败", "module", "identity", "operation", "resetUserPassword", "user_id", chi.URLParam(r, "userID"), "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "重置密码失败")
		return
	}
	err = s.writer.ResetUserPassword(ctx, tx, user.ID, hash)
	if err != nil {
		if errors.Is(err, member.ErrWriterUnavailable) {
			writeError(r.Context(), w, http.StatusServiceUnavailable, "member_writer_unavailable", "成员写入能力不可用")
		} else {
			logging.Event(ctx, slog.Default(), slog.LevelError, "identity.request.failed", "更新用户密码失败", "module", "identity", "operation", "resetUserPassword", "user_id", user.ID, "error", err)
			writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "重置密码失败")
		}
		return
	}
	if err := revokePasswordAccess(ctx, q, user.ID, user.Email); err != nil {
		logging.Event(ctx, slog.Default(), slog.LevelError, "identity.request.failed", "撤销用户旧凭据失败", "module", "identity", "operation", "resetUserPassword", "user_id", user.ID, "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "重置密码失败")
		return
	}
	if err := s.markPasswordChangeRequiredTx(ctx, tx, user.ID); err != nil {
		logging.Event(ctx, slog.Default(), slog.LevelError, "identity.request.failed", "标记用户首次改密失败", "module", "identity", "operation", "resetUserPassword", "user_id", user.ID, "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "重置密码失败")
		return
	}
	if err := q.DeleteEmailCode(ctx, sqlc.DeleteEmailCodeParams{Email: user.Email, Purpose: "reset"}); err != nil {
		logging.Event(ctx, slog.Default(), slog.LevelError, "identity.request.failed", "删除用户重置验证码失败", "module", "identity", "operation", "resetUserPassword", "user_id", user.ID, "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "重置密码失败")
		return
	}
	if err := tx.Commit(ctx); err != nil {
		logging.Event(ctx, slog.Default(), slog.LevelError, "identity.request.failed", "提交用户密码重置失败", "module", "identity", "operation", "resetUserPassword", "user_id", user.ID, "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "重置密码失败")
		return
	}
	writeJSON(r.Context(), w, http.StatusOK, map[string]string{"password": password})
}

func (s *Service) createUser(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	var input struct {
		Name       string   `json:"name"`
		LoginName  string   `json:"login_name"`
		Email      string   `json:"email"`
		Role       string   `json:"role"`
		Supervisor bool     `json:"supervisor"`
		Password   string   `json:"password"`
		GroupIDs   []string `json:"group_ids"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&input); err != nil {
		slog.WarnContext(r.Context(), "操作失败", "module", "identity", "operation", "createUser", "error", err)
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "请求格式无效")
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	input.LoginName = strings.ToLower(strings.TrimSpace(input.LoginName))
	input.Email = strings.ToLower(strings.TrimSpace(input.Email))
	// 账号必填，邮箱可选（为空时只用于登录名登录，不发送通知）。
	if input.Name == "" || !validLoginName(input.LoginName) || (input.Email != "" && !validEmail(input.Email)) || (input.Role != "admin" && input.Role != "user") || (input.Supervisor && input.Role != "user") {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "姓名、账号、邮箱或角色无效")
		return
	}
	groupIDs, err := normalizeCreationGroups(input.GroupIDs)
	if err != nil {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	if input.Supervisor && len(groupIDs) == 0 {
		writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", "主管至少需要选择一个分组")
		return
	}
	password := strings.TrimSpace(input.Password)
	if password == "" {
		// 默认密码与账号绑定（账号@123），便于口头交付；它不满足强密码规则，
		// 首次登录后由 must_change_password 强制改密。
		password = input.LoginName + "@123"
	} else if message := ValidateStrongPassword(password); message != "" {
		writeError(r.Context(), w, http.StatusBadRequest, "weak_password", message)
		return
	}
	actor, _ := UserFromContext(r.Context())
	result, writeErr := s.writer.CreateUser(r.Context(), member.CreateUser{
		ActorID: actor.ID, Name: input.Name, LoginName: input.LoginName, Email: input.Email,
		Role: input.Role, Supervisor: input.Supervisor, Password: password, GroupIDs: groupIDs,
	})
	user, err := userFromMember(result), writeErr
	if err != nil {
		var dbError *pgconn.PgError
		switch {
		case errors.Is(err, member.ErrSeatsExceeded):
			writeError(r.Context(), w, http.StatusConflict, "seats_exceeded", member.ErrSeatsExceeded.Error())
		case errors.Is(err, member.ErrSeatsUnavailable):
			writeError(r.Context(), w, http.StatusServiceUnavailable, "seats_unavailable", member.ErrSeatsUnavailable.Error())
		case errors.Is(err, member.ErrWriterUnavailable):
			writeError(r.Context(), w, http.StatusServiceUnavailable, "member_writer_unavailable", "成员写入能力不可用")
		case errors.Is(err, errCreationGroupUnavailable), errors.Is(err, member.ErrGroupUnavailable):
			writeError(r.Context(), w, http.StatusBadRequest, "invalid_request", err.Error())
		case errors.As(err, &dbError) && dbError.Code == "23505" && dbError.ConstraintName == "users_email_active_key":
			writeError(r.Context(), w, http.StatusConflict, "user_exists", "该邮箱已存在")
		case errors.As(err, &dbError) && dbError.Code == "23505" && dbError.ConstraintName == "users_login_name_active_key":
			writeError(r.Context(), w, http.StatusConflict, "user_exists", "该账号已存在")
		default:
			writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "创建用户失败")
		}
		return
	}
	if err := s.markPasswordChangeRequired(r.Context(), user.ID); err != nil {
		logging.Event(r.Context(), slog.Default(), slog.LevelError, "identity.request.failed", "标记用户首次改密失败", "module", "identity", "operation", "createUser", "user_id", user.ID, "error", err)
		writeError(r.Context(), w, http.StatusInternalServerError, "server_error", "创建用户后初始化改密状态失败，请重置密码")
		return
	}
	user.MustChangePassword = true
	writeJSON(r.Context(), w, http.StatusCreated, struct {
		User
		InitialPassword string `json:"initial_password"`
	}{User: user, InitialPassword: password})
}
