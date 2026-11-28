// Package reactorskillmarket 提供 Reactor 技能/Agent 用户态、技能目录与技能套件。
//
// 状态所有权：
//   - skills / experts / resource_access_grants 由资源管理面维护，本模块只读；
//   - user_skill_state / user_expert_state 只由本模块的 Agent 写接口维护；
//   - skill_bundle / skill_bundle_item 只由本模块的管理面维护。
package reactorskillmarket

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Service struct {
	pool *pgxpool.Pool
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
		return extension.Bindings{}, errors.New("技能市场模块初始化失败：数据库连接为空")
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
		Code:    "skill_market_unavailable",
		Message: "技能市场服务暂不可用",
	})
	return false
}

func currentViewer(r *http.Request) (viewer, error) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok || strings.TrimSpace(user.ID) == "" {
		return viewer{}, &resource.Error{
			Status:  http.StatusUnauthorized,
			Code:    "unauthorized",
			Message: "请先登录",
		}
	}
	return viewer{UserID: strings.ToLower(strings.TrimSpace(user.ID)), Admin: user.Role == "admin"}, nil
}
