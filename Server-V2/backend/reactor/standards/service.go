// Package reactorstandards 提供 Reactor 标准规范清单的管理面与 Agent 只读索引。
package reactorstandards

import (
	"context"
	"errors"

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

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("标准清单模块初始化失败：数据库连接为空")
	}
	s.pool = services.Pool
	return extension.Bindings{}, nil
}

// RegisterAdmin 注册管理面路由；传入的 router 已挂载在 /api/admin/v1。
func (s *Service) RegisterAdmin(router chi.Router) {
	router.Get("/standards", s.list)
	router.Post("/standards", s.create)
	router.Delete("/standards", s.clear)
	router.Get("/standards/categories", s.categories)
	router.Get("/standards/export", s.exportCSV)
	router.Get("/standards/export-xlsx", s.exportXLSX)
	router.Get("/standards/template", s.template)
	router.Post("/standards/bulk-delete", s.bulkDelete)
	router.Post("/standards/import", s.importJSON)
	router.Post("/standards/import-excel", s.importExcel)
	router.Get("/standards/{id}", s.get)
	router.Patch("/standards/{id}", s.update)
	router.Delete("/standards/{id}", s.delete)
}

// RegisterAgent 注册 Agent 只读路由；传入的 router 已挂载在 /api/v1。
func (s *Service) RegisterAgent(router chi.Router) {
	router.Get("/standards/index", s.agentIndex)
}

func (s *Service) RegisterPublic(chi.Router) {}
func (s *Service) RegisterAuth(chi.Router)   {}
func (s *Service) Run(context.Context)       {}
func (s *Service) Close() error              { return nil }
