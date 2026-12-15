package reactoranalytics

import (
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

// RegisterAgent 暴露桌面端/对话运行时使用的只读语义模型与问数入口。
func (s *Service) registerAgent(router chi.Router) {
	router.Get("/analytics/model", s.agentModel)
	router.Post("/analytics/query", s.agentPlanQuery)
	router.Post("/analytics/ask", s.askQuery)
	router.Get("/analytics/queries/{id}", s.getQuery)
}

type datasetModel struct {
	Dataset *Dataset `json:"dataset"`
	Fields  []Field  `json:"fields"`
	Metrics []Metric `json:"metrics"`
}

// agentModel 给对话侧一次性返回可选的语义模型，避免逐表试探。
func (s *Service) agentModel(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	dataSourceID := strings.TrimSpace(r.URL.Query().Get("dataSourceId"))
	datasets, err := s.queryDatasets(r.Context(), dataSourceID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	user, _ := identity.UserFromContext(r.Context())
	items := make([]datasetModel, 0, len(datasets))
	for i := range datasets {
		ds := datasets[i]
		// 对话运行时只应看到已发布数据集，与 Agent /query /ask 的草稿拦截保持一致。
		if ds.Status != "published" {
			continue
		}
		fields, err := s.queryFields(r.Context(), ds.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		metrics, err := s.queryMetrics(r.Context(), ds.ID)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		policy, err := s.loadPlanPolicy(r.Context(), ds.ID, user.ID, user.Role)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		fields, metrics = visibleModel(fields, metrics, policy)
		items = append(items, datasetModel{Dataset: &ds, Fields: fields, Metrics: metrics})
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"datasets": items})
}
