// Package reactorterminology 提供 Reactor 术语白名单的管理面与 Agent 只读索引。
package reactorterminology

import (
	"context"
	"errors"
	"fmt"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Service 实现 extension.Module。数据库连接在 Initialize 阶段注入。
type Service struct {
	pool *pgxpool.Pool
}

var _ extension.Module = (*Service)(nil)

func New() *Service { return &Service{} }

func (s *Service) Initialize(ctx context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("术语白名单模块初始化失败：数据库连接为空")
	}
	s.pool = services.Pool
	if err := s.seedBuiltin(ctx); err != nil {
		return extension.Bindings{}, fmt.Errorf("seed 内置术语失败: %w", err)
	}
	return extension.Bindings{}, nil
}

// RegisterAdmin 注册管理面路由；传入的 router 已挂载在 /api/admin/v1。
func (s *Service) RegisterAdmin(router chi.Router) {
	router.Get("/terminology", s.list)
	router.Post("/terminology", s.create)
	router.Get("/terminology/categories", s.categories)
	router.Post("/terminology/bulk-delete", s.bulkDelete)
	router.Post("/terminology/import", s.importJSON)
	router.Get("/terminology/template", s.template)
	router.Post("/terminology/import-excel", s.importExcel)
	router.Get("/terminology/{id}", s.get)
	router.Patch("/terminology/{id}", s.update)
	router.Delete("/terminology/{id}", s.delete)
}

// RegisterAgent 注册 Agent 只读路由；传入的 router 已挂载在 /api/v1。
func (s *Service) RegisterAgent(router chi.Router) {
	router.Get("/terminology/index", s.agentIndex)
}

func (s *Service) RegisterPublic(chi.Router) {}
func (s *Service) RegisterAuth(chi.Router)   {}
func (s *Service) Run(context.Context)       {}
func (s *Service) Close() error              { return nil }
