package reactoranalytics

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

type askInput struct {
	Question     string `json:"question"`
	DataSourceID string `json:"dataSourceId"`
	DatasetID    string `json:"datasetId"`
	ModelID      string `json:"modelId"`
	// SessionID 只由 Agent 工具从会话上下文注入；有绑定时追问沿用该数据源。
	SessionID string `json:"sessionId"`
}

// askQuery 是自然语言问数入口：问题 → 模型规划 → 受控编译执行（失败自动修正一次）。
func (s *Service) askQuery(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	var input askInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	input.Question = strings.TrimSpace(input.Question)
	input.DataSourceID = strings.TrimSpace(input.DataSourceID)
	input.DatasetID = strings.TrimSpace(input.DatasetID)
	input.ModelID = strings.TrimSpace(input.ModelID)
	input.SessionID = strings.TrimSpace(input.SessionID)
	if input.Question == "" {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_question", "请输入要问的问题"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()
	user, _ := identity.UserFromContext(r.Context())
	effectiveDataSourceID := input.DataSourceID
	if input.SessionID != "" && user.ID != "" && effectiveDataSourceID == "" && input.DatasetID == "" {
		bound, err := s.loadSessionDataSource(ctx, user.ID, input.SessionID)
		if err != nil {
			resource.Fail(ctx, w, err)
			return
		}
		effectiveDataSourceID = bound
	}
	scope, err := s.plannerScope(ctx, user, effectiveDataSourceID, input.DatasetID)
	if err != nil {
		resource.Fail(ctx, w, err)
		return
	}
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		var prior error
		if attempt > 0 && lastErr != nil {
			prior = lastErr
		}
		plan, err := generatePlan(ctx, s.chat, user.ID, input.ModelID, input.Question, scope, prior)
		if err != nil {
			lastErr = err
			continue
		}
		dataset, err := resolvePlannerDataset(scope, plan.Dataset, input.DatasetID)
		if err != nil {
			lastErr = err
			continue
		}
		plan.Dataset = dataset.Label
		outcome, err := s.runSemanticPlan(ctx, user, dataset.ID, effectiveDataSourceID, input.Question, plan)
		if err != nil {
			lastErr = err
			if retryablePlanError(err) {
				continue
			}
			resource.Fail(ctx, w, err)
			return
		}
		if input.SessionID != "" && user.ID != "" {
			if err := s.saveSessionDataSource(ctx, user.ID, input.SessionID, dataset.DataSourceID); err != nil {
				resource.Fail(ctx, w, err)
				return
			}
		}
		payload := outcome.payload()
		payload["question"] = outcome.Question
		payload["dataset"] = map[string]any{"id": dataset.ID, "label": dataset.Label, "table": dataset.Table}
		resource.JSON(ctx, w, http.StatusOK, payload)
		return
	}
	resource.Fail(ctx, w, lastErr)
}
