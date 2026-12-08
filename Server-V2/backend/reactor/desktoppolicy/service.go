// Package reactordesktoppolicy 提供组织级桌面策略的管理面与 Agent 只读下发。
package reactordesktoppolicy

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"sync"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// InterfaceModeResolver 由界面模式模块实现。接口定义在使用方，避免策略模块解释受众规则。
type InterfaceModeResolver interface {
	AllowedModesFor(context.Context, identity.User) ([]string, bool, error)
	ComputerUseAllowedFor(context.Context, identity.User) (bool, error)
}

// Service 实现 extension.Module。
type Service struct {
	pool          *pgxpool.Pool
	interfaceMode InterfaceModeResolver
	warnFallback  sync.Once
}

var _ extension.Module = (*Service)(nil)

func New() *Service {
	return &Service{}
}

// NewWithPool 供不经过 extension 装配的测试或脚本使用。
func NewWithPool(pool *pgxpool.Pool) *Service {
	return &Service{pool: pool}
}

// WithInterfaceMode 注入按用户计算 allowedInterfaceModes 的解析器。
func (s *Service) WithInterfaceMode(resolver InterfaceModeResolver) *Service {
	s.interfaceMode = resolver
	return s
}

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("桌面策略模块缺少数据库连接池")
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

func (s *Service) RegisterAuth(chi.Router) {}

func (s *Service) Run(context.Context) {}

func (s *Service) Close() error { return nil }

func (s *Service) requirePool(w http.ResponseWriter, r *http.Request) bool {
	if s.pool != nil {
		return true
	}
	resource.Fail(r.Context(), w, &resource.Error{
		Status:  http.StatusInternalServerError,
		Code:    "desktop_policy_unavailable",
		Message: "桌面策略服务暂不可用",
	})
	return false
}

func (s *Service) allowedModesFor(ctx context.Context, user identity.User) ([]string, error) {
	if s.interfaceMode == nil {
		s.warnFallback.Do(func() {
			slog.WarnContext(ctx, "桌面策略未注入界面模式解析器，使用默认可用模式",
				"module", "reactor.desktoppolicy", "operation", "AllowedModesFor")
		})
		return []string{"office", "review"}, nil
	}
	modes, _, err := s.interfaceMode.AllowedModesFor(ctx, user)
	if err != nil {
		return nil, err
	}
	if modes == nil {
		return []string{}, nil
	}
	return append([]string(nil), modes...), nil
}

// computerUseAllowedFor 读取电脑控制受众。缺解析器时 fail-closed（默认禁止），
// 与「未配置 = 禁止」的产品口径一致，不能因为装配缺失把能力放大。
func (s *Service) computerUseAllowedFor(ctx context.Context, user identity.User) (bool, error) {
	if s.interfaceMode == nil {
		s.warnFallback.Do(func() {
			slog.WarnContext(ctx, "桌面策略未注入界面模式解析器，电脑控制按默认禁止处理",
				"module", "reactor.desktoppolicy", "operation", "ComputerUseAllowedFor")
		})
		return false, nil
	}
	return s.interfaceMode.ComputerUseAllowedFor(ctx, user)
}
