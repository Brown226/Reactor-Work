// Package reactorrolepermissions 提供固定角色的权限矩阵与 Agent 有效权限读取。
package reactorrolepermissions

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Service 实现 extension.Module。用户身份与分组主管关系仍由宿主模块拥有，
// 本服务只读写角色权限策略。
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
		return extension.Bindings{}, errors.New("角色权限模块缺少数据库连接池")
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

func (s *Service) requirePool(w http.ResponseWriter, r *http.Request) bool {
	if s.pool != nil {
		return true
	}
	resource.Fail(r.Context(), w, &resource.Error{
		Status:  http.StatusInternalServerError,
		Code:    "role_permissions_unavailable",
		Message: "角色权限服务暂不可用",
	})
	return false
}

func (s *Service) generatedAt() time.Time {
	if s.now == nil {
		return time.Now().UTC()
	}
	return s.now().UTC()
}
