// Package reactorfeedbackthread 提供反馈工单的用户与管理员消息线程。
package reactorfeedbackthread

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

// Service 实现 extension.Module。
type Service struct {
	pool    *pgxpool.Pool
	storage resource.Storage
	now     func() time.Time
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	return &Service{now: time.Now}
}

// NewWithPool 供不经过 extension 装配的测试或脚本使用。
func NewWithPool(pool *pgxpool.Pool) *Service {
	return &Service{pool: pool, now: time.Now}
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("反馈消息线程模块初始化失败：数据库连接为空")
	}
	s.pool = services.Pool
	s.storage = services.Storage
	return extension.Bindings{}, nil
}

func (s *Service) RegisterAdmin(router chi.Router) {
	s.registerAdmin(router)
}

func (s *Service) RegisterAgent(router chi.Router) {
	s.registerAgent(router)
}

func (s *Service) RegisterPublic(router chi.Router) {
	s.registerLegacyPublic(router)
}
func (s *Service) RegisterAuth(chi.Router) {}
func (s *Service) Run(context.Context)     {}
func (s *Service) Close() error            { return nil }

func (s *Service) requirePool(w http.ResponseWriter, r *http.Request) bool {
	if s.pool != nil {
		return true
	}
	resource.Fail(r.Context(), w, &resource.Error{
		Status:  http.StatusInternalServerError,
		Code:    "feedback_thread_unavailable",
		Message: "反馈消息服务暂不可用",
	})
	return false
}
