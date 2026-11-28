// Package reactorusagesummary 提供桌面端「本月用量」的服务端权威聚合，
// 对齐旧企业服务端 `/desktop/usage/summary` 契约（桌面端 V2 适配器消费）。
package reactorusagesummary

import (
	"context"
	"errors"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Service 实现 extension.Module。
type Service struct {
	pool *pgxpool.Pool
}

var _ extension.Module = (*Service)(nil)

func New() *Service { return &Service{} }

// NewWithPool 供不经过 extension 装配的测试使用。
func NewWithPool(pool *pgxpool.Pool) *Service { return &Service{pool: pool} }

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("桌面用量汇总模块初始化失败：数据库连接为空")
	}
	s.pool = services.Pool
	return extension.Bindings{}, nil
}

func (s *Service) RegisterAdmin(chi.Router) {}

func (s *Service) RegisterAgent(router chi.Router) {
	s.registerAgent(router)
}

func (s *Service) RegisterPublic(chi.Router) {}
func (s *Service) RegisterAuth(chi.Router)   {}
func (s *Service) Run(context.Context)       {}
func (s *Service) Close() error              { return nil }
