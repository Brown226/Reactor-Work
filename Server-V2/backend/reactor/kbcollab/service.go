// Package reactorkbcollab 提供 Reactor 知识库广场、发布审核、加入申请与成员协作能力。
//
// 状态所有权：
//   - knowledge_bases 由 internal/kb 维护；
//   - 访问授权只写 resource_access_grants；
//   - 广场审核状态与加入申请由本模块的专属表维护。
package reactorkbcollab

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Service struct {
	pool *pgxpool.Pool
	now  func() time.Time
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	return &Service{now: time.Now}
}

// NewWithPool 供不经过 extension 装配的测试或脚本使用。
func NewWithPool(pool *pgxpool.Pool) *Service {
	service := New()
	service.pool = pool
	return service
}

// WithNow 覆盖服务端时间，主要供确定性测试使用。
func (s *Service) WithNow(now func() time.Time) *Service {
	if now != nil {
		s.now = now
	}
	return s
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("知识库协作模块初始化失败：数据库连接为空")
	}
	s.pool = services.Pool
	return extension.Bindings{}, nil
}

func (s *Service) RegisterAdmin(router chi.Router) {
	s.registerAdmin(router)
}

func (s *Service) RegisterAgent(router chi.Router) {
	s.registerAgent(router)
}

func (s *Service) RegisterPublic(chi.Router) {}
func (s *Service) RegisterAuth(chi.Router)   {}
func (s *Service) Run(context.Context)       {}
func (s *Service) Close() error              { return nil }

func (s *Service) nowUTC() time.Time {
	if s.now == nil {
		return time.Now().UTC()
	}
	return s.now().UTC()
}

func (s *Service) requirePool(w http.ResponseWriter, r *http.Request) bool {
	if s.pool != nil {
		return true
	}
	resource.Fail(r.Context(), w, &resource.Error{
		Status:  http.StatusInternalServerError,
		Code:    "kb_collab_unavailable",
		Message: "知识库协作服务暂不可用",
	})
	return false
}

func actorFromRequest(r *http.Request) (Actor, error) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok || strings.TrimSpace(user.ID) == "" {
		return Actor{}, &resource.Error{
			Status:  http.StatusUnauthorized,
			Code:    "unauthorized",
			Message: "请先登录",
		}
	}
	return Actor{UserID: strings.ToLower(user.ID), Admin: user.Role == "admin"}, nil
}

func forbidden(message string) error {
	return &resource.Error{Status: http.StatusForbidden, Code: "forbidden", Message: message}
}

func conflict(code, message string) error {
	return &resource.Error{Status: http.StatusConflict, Code: code, Message: message}
}

func notFound() error {
	return &resource.Error{Status: http.StatusNotFound, Code: "not_found", Message: "知识库不存在或无权访问"}
}

func applicationNotFound() error {
	return &resource.Error{Status: http.StatusNotFound, Code: "application_not_found", Message: "申请不存在"}
}

func userNotFound() error {
	return &resource.Error{Status: http.StatusNotFound, Code: "user_not_found", Message: "用户不存在或已停用"}
}

func invalid(message string) error {
	return resource.Invalid(message)
}
