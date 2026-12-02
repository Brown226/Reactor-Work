// Package webcompat 为仍使用账号密码登录的 Reactor Web 提供受限兼容入口。
package webcompat

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/apikey"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Service struct {
	pool       *pgxpool.Pool
	identities *identity.Service
	keys       *apikey.Service
	enabled    bool
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	return &Service{enabled: strings.EqualFold(strings.TrimSpace(os.Getenv("REACTOR_WEB_COMPAT_ENABLED")), "true")}
}

func NewWithPool(pool *pgxpool.Pool, identities *identity.Service) *Service {
	return &Service{pool: pool, identities: identities, enabled: true}
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("Web 兼容模块缺少数据库连接池")
	}
	s.pool = services.Pool
	return extension.Bindings{}, nil
}

func (s *Service) WithIdentity(identities *identity.Service) *Service {
	s.identities = identities
	return s
}

func (s *Service) RegisterIdentity(identities *identity.Service) {
	s.identities = identities
}

func (s *Service) RegisterAdmin(chi.Router) {}
func (s *Service) RegisterAgent(chi.Router) {}
func (s *Service) Run(context.Context)      {}
func (s *Service) Close() error             { return nil }

func (s *Service) RegisterAuth(chi.Router) {}

func (s *Service) RegisterPublic(router chi.Router) {
	router.Post("/auth/login", s.enabledHandler(s.login))
	router.Post("/auth/refresh", s.enabledHandler(s.refresh))
	router.Post("/auth/logout", s.enabledHandler(s.logout))
	router.Post("/auth/gateway-token", s.enabledHandler(s.gatewayToken))
	router.Post("/auth/change-password", s.enabledHandler(s.changePassword))
	router.With(s.requireIdentity).Get("/me", s.me)
}

func (s *Service) enabledHandler(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s == nil || !s.enabled {
			resource.Fail(r.Context(), w, &resource.Error{Status: http.StatusNotFound, Code: "not_found", Message: "接口未启用"})
			return
		}
		if s.identities == nil {
			resource.Fail(r.Context(), w, &resource.Error{Status: http.StatusServiceUnavailable, Code: "not_ready", Message: "身份服务未就绪"})
			return
		}
		next(w, r)
	}
}

func (s *Service) requireIdentity(next http.Handler) http.Handler {
	return s.enabledHandler(func(w http.ResponseWriter, r *http.Request) {
		user, err := s.identity().AuthenticateLegacyWeb(r.Context(), bearer(r))
		if err != nil {
			writeLegacyError(w, r, err)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), legacyUserKey{}, user)))
	})
}

type legacyUserKey struct{}

func bearer(r *http.Request) string {
	value := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(value) < 8 || !strings.EqualFold(value[:7], "Bearer ") {
		return ""
	}
	return strings.TrimSpace(value[7:])
}

func (s *Service) identity() *identity.Service {
	return s.identities
}

func (s *Service) login(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	result, err := s.identity().LoginLegacyWeb(r.Context(), input.Username, input.Password)
	if err != nil {
		writeLegacyError(w, r, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, result)
}

func (s *Service) refresh(w http.ResponseWriter, r *http.Request) {
	var input struct {
		RefreshToken string `json:"refreshToken"`
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	result, err := s.identity().RefreshLegacyWeb(r.Context(), input.RefreshToken)
	if err != nil {
		writeLegacyError(w, r, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, result)
}

func (s *Service) logout(w http.ResponseWriter, r *http.Request) {
	if err := s.identity().LogoutLegacyWeb(r.Context(), bearer(r)); err != nil {
		writeLegacyError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) gatewayToken(w http.ResponseWriter, r *http.Request) {
	user, err := s.identity().AuthenticateLegacyWeb(r.Context(), bearer(r))
	if err != nil {
		writeLegacyError(w, r, err)
		return
	}
	var userID string
	if err := s.pool.QueryRow(r.Context(), `SELECT coalesce((SELECT user_id FROM reactor_legacy_users WHERE legacy_uid=$1),(SELECT id FROM users WHERE login_name=$1 OR lower(email)=lower($1)))`, user.ID).Scan(&userID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if s.keys == nil {
		s.keys = apikey.NewService(apikey.NewPostgres(s.pool))
	}
	created, err := s.keys.Create(r.Context(), userID, apikey.CreateInput{Name: "Reactor Web", Scopes: []string{apikey.ScopeModelInvoke}, ExpiresInDays: 1})
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"token": created.APIKey, "audience": "gateway", "expiresIn": 86400, "subject": map[string]any{"sub": user.ID, "name": user.Name, "role": user.Role}})
}

func (s *Service) changePassword(w http.ResponseWriter, r *http.Request) {
	var input struct {
		OldPassword string `json:"oldPassword"`
		NewPassword string `json:"newPassword"`
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	user, err := s.identity().ChangeLegacyWebPassword(r.Context(), bearer(r), input.OldPassword, input.NewPassword)
	if err != nil {
		writeLegacyError(w, r, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"user": user})
}

func (s *Service) me(w http.ResponseWriter, r *http.Request) {
	user := r.Context().Value(legacyUserKey{}).(identity.User)
	profile, err := s.identity().LegacyWebProfile(r.Context(), user)
	if err != nil {
		writeLegacyError(w, r, err)
		return
	}
	kind := "self"
	if profile.Role == "platform_admin" {
		kind = "all"
	} else if profile.Role == "dept_head" {
		kind = "department"
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"user": profile, "scope": map[string]any{"kind": kind}})
}

func writeLegacyError(w http.ResponseWriter, r *http.Request, err error) {
	var resourceError *resource.Error
	if errors.As(err, &resourceError) {
		resource.Fail(r.Context(), w, err)
		return
	}
	switch {
	case errors.Is(err, identity.ErrLegacyWebCredentials):
		resource.Fail(r.Context(), w, &resource.Error{Status: http.StatusUnauthorized, Code: "unauthorized", Message: "账号或密码错误"})
	case errors.Is(err, identity.ErrLegacyWebDisabled):
		resource.Fail(r.Context(), w, &resource.Error{Status: http.StatusForbidden, Code: "method_disabled", Message: "密码登录未启用"})
	default:
		resource.Fail(r.Context(), w, err)
	}
}
