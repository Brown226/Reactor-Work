// Package reactordesktoppaudit 提供桌面端审计事件的批量写入与管理查询。
package reactordesktoppaudit

import (
	"context"
	"errors"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/memberscope"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Service 实现 extension.Module。
type Service struct {
	pool    *pgxpool.Pool
	credits extension.Credits
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	return &Service{}
}

// NewWithPool 供不经过 extension 装配的测试或脚本使用。
func NewWithPool(pool *pgxpool.Pool) *Service {
	return &Service{pool: pool}
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("桌面审计模块缺少数据库连接池")
	}
	s.pool = services.Pool
	s.credits = services.Credits
	return extension.Bindings{}, nil
}

func (s *Service) RegisterAdmin(router chi.Router) {
	s.registerAdmin(router)
}

// RegisterMemberReads 让分组负责人按成员范围读取桌面审计；管理员走 All()。
func (s *Service) RegisterMemberReads(get memberscope.Get) {
	get("/desktop-audit", func(w http.ResponseWriter, r *http.Request, scope memberscope.Scope) {
		s.adminListEventsForUsers(w, r, scope.IDs())
	})
}

func (s *Service) RegisterAgent(router chi.Router) {
	s.registerAgent(router)
}

func (s *Service) RegisterPublic(chi.Router) {}

func (s *Service) RegisterAuth(chi.Router) {}

func (s *Service) Run(context.Context) {}

func (s *Service) Close() error { return nil }

func (s *Service) requirePool(w http.ResponseWriter, r *http.Request) bool {
	if s.pool != nil {
		return true
	}
	resource.Fail(r.Context(), w, &resource.Error{
		Status:  http.StatusInternalServerError,
		Code:    "desktop_audit_unavailable",
		Message: "桌面审计服务暂不可用",
	})
	return false
}
