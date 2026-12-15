// Package reactoranalytics 提供智能问数的数据源接入、语义模型、受控只读查询与 GenUI 结果卡片。
//
// 业务规则与分期见 Server-V2/docs/specs/2026-12-14-analytics-data-query.md。
package reactoranalytics

import (
	"context"
	"errors"
	"sync"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/extension"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Service 实现 extension.Module，数据库连接在 Initialize 阶段注入。
type Service struct {
	pool *pgxpool.Pool
	chat extension.ChatFunc

	limiter     *queryLimiter
	limiterOnce sync.Once
}

var _ extension.Module = (*Service)(nil)

func New() *Service { return &Service{limiter: newDefaultQueryLimiter()} }

func (s *Service) Initialize(_ context.Context, services extension.Services) (extension.Bindings, error) {
	if services.Pool == nil {
		return extension.Bindings{}, errors.New("智能问数模块初始化失败：数据库连接为空")
	}
	s.pool = services.Pool
	s.chat = services.Chat
	if s.limiter == nil {
		s.limiter = newDefaultQueryLimiter()
	}
	return extension.Bindings{}, nil
}

// getLimiter 兼容测试里直接构造 Service 的情况；生产环境在 New/Initialize 已初始化。
func (s *Service) getLimiter() *queryLimiter {
	s.limiterOnce.Do(func() {
		if s.limiter == nil {
			s.limiter = newDefaultQueryLimiter()
		}
	})
	return s.limiter
}

// RegisterAdmin 注册管理面路由；传入的 router 已挂载在 /api/admin/v1。
func (s *Service) RegisterAdmin(router chi.Router) {
	router.Route("/analytics", func(r chi.Router) {
		r.Get("/data-sources", s.listDataSources)
		r.Post("/data-sources", s.createDataSource)
		r.Get("/data-sources/{id}", s.getDataSource)
		r.Patch("/data-sources/{id}", s.updateDataSource)
		r.Delete("/data-sources/{id}", s.deleteDataSource)
		r.Post("/data-sources/{id}/test", s.testDataSource)
		r.Get("/data-sources/{id}/schema", s.dataSourceSchema)
		r.Post("/query", s.runQuery)
		r.Get("/queries/{id}", s.getQuery)

		r.Get("/datasets", s.listDatasets)
		r.Post("/datasets", s.createDataset)
		r.Get("/datasets/{id}", s.getDataset)
		r.Patch("/datasets/{id}", s.updateDataset)
		r.Delete("/datasets/{id}", s.deleteDataset)
		r.Get("/datasets/{id}/fields", s.listFields)
		r.Patch("/fields/{id}", s.updateField)
		r.Get("/datasets/{id}/metrics", s.listMetrics)
		r.Post("/datasets/{id}/metrics", s.createMetric)
		r.Patch("/metrics/{id}", s.updateMetric)
		r.Delete("/metrics/{id}", s.deleteMetric)
		r.Post("/plan", s.planQuery)
		r.Post("/ask", s.askQuery)
		r.Post("/datasets/{id}/submit", s.submitDataset)
		r.Post("/datasets/{id}/approve", s.approveDataset)
		r.Post("/datasets/{id}/reject", s.rejectDataset)
		r.Post("/datasets/{id}/unpublish", s.unpublishDataset)
		r.Get("/datasets/{id}/review", s.getDatasetReview)
		r.Get("/datasets/{id}/versions", s.listDatasetVersions)
		r.Get("/datasets/{id}/drift", s.datasetDrift)

		r.Get("/datasets/{id}/row-rules", s.listRowRules)
		r.Post("/datasets/{id}/row-rules", s.createRowRule)
		r.Patch("/row-rules/{id}", s.updateRowRule)
		r.Delete("/row-rules/{id}", s.deleteRowRule)

		r.Get("/datasets/{id}/column-rules", s.listColumnRules)
		r.Post("/datasets/{id}/column-rules", s.createColumnRule)
		r.Patch("/column-rules/{id}", s.updateColumnRule)
		r.Delete("/column-rules/{id}", s.deleteColumnRule)

		r.Get("/datasets/{id}/trusted-queries", s.listTrustedQueries)
		r.Post("/datasets/{id}/trusted-queries", s.createTrustedQuery)
		r.Patch("/trusted-queries/{id}", s.updateTrustedQuery)
		r.Delete("/trusted-queries/{id}", s.deleteTrustedQuery)
		r.Post("/datasets/{id}/regression", s.runRegression)

		r.Get("/queries/{id}/export.csv", s.exportQueryCSV)
		r.Get("/queries/{id}/diagnosis", s.diagnoseQuery)
		r.Get("/queries/{id}/diff", s.diffQueries)
		r.Post("/queries/{id}/feedback", s.createFeedback)

		r.Get("/datasets/{id}/feedback", s.listFeedback)
		r.Patch("/feedback/{id}", s.updateFeedback)
	})
}

func (s *Service) RegisterAgent(router chi.Router) {
	s.registerAgent(router)
}
func (s *Service) RegisterPublic(chi.Router) {}
func (s *Service) RegisterAuth(chi.Router)   {}
func (s *Service) Run(context.Context)       {}
func (s *Service) Close() error              { return nil }
