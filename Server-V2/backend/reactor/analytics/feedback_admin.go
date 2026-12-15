package reactoranalytics

import (
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

var feedbackStatuses = map[string]bool{"open": true, "fixed": true, "dismissed": true}

func (s *Service) createFeedback(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	query, err := s.loadQuery(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if query.DatasetID == "" {
		resource.Fail(r.Context(), w, resource.InvalidCode("not_semantic_query", "只有按语义模型执行的查询才能反馈"))
		return
	}
	var input feedbackInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	item := Feedback{
		DatasetID: query.DatasetID,
		QueryID:   query.ID,
		Question:  query.Question,
		Expected:  strings.TrimSpace(input.Expected),
		Note:      strings.TrimSpace(input.Note),
		Status:    "open",
		CreatedBy: currentUserID(r),
	}
	if item.Expected == "" && item.Note == "" {
		resource.Fail(r.Context(), w, resource.InvalidCode("empty_feedback", "请至少填写期望结果或备注"))
		return
	}
	if err := s.insertFeedback(r.Context(), &item); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	created, err := s.loadFeedback(r.Context(), item.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, created)
}

func (s *Service) listFeedback(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	status := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("status")))
	if status != "" && !feedbackStatuses[status] {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_status", "状态只能是 open、fixed 或 dismissed"))
		return
	}
	items, err := s.queryFeedback(r.Context(), chi.URLParam(r, "id"), status)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items})
}

func (s *Service) updateFeedback(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	item, err := s.loadFeedback(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input struct {
		Status string `json:"status"`
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	status := strings.ToLower(strings.TrimSpace(input.Status))
	if !feedbackStatuses[status] {
		resource.Fail(r.Context(), w, resource.InvalidCode("invalid_status", "状态只能是 open、fixed 或 dismissed"))
		return
	}
	if err := s.setFeedbackStatus(r.Context(), item.ID, status); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	updated, err := s.loadFeedback(r.Context(), item.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, updated)
}

func (s *Service) diagnoseQuery(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	query, err := s.loadQuery(r.Context(), chi.URLParam(r, "id"))
	if err == nil {
		err = queryAccessError(r, query)
	}
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var dataset *Dataset
	label := ""
	if query.DatasetID != "" {
		item, err := s.loadDataset(r.Context(), query.DatasetID)
		if err == nil {
			dataset = item
			label = item.Label
			if label == "" {
				label = item.Table
			}
		}
	}
	resource.JSON(r.Context(), w, http.StatusOK, Diagnosis{
		Query:        query,
		DatasetLabel: label,
		Hints:        diagnose(query, dataset),
	})
}

func (s *Service) diffQueries(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	against := strings.TrimSpace(r.URL.Query().Get("against"))
	if against == "" {
		resource.Fail(r.Context(), w, resource.InvalidCode("missing_against", "请提供对比的查询 ID"))
		return
	}
	base, err := s.loadQuery(r.Context(), chi.URLParam(r, "id"))
	if err == nil {
		err = queryAccessError(r, base)
	}
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	target, err := s.loadQuery(r.Context(), against)
	if err == nil {
		err = queryAccessError(r, target)
	}
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if base.Result == nil || target.Result == nil {
		resource.Fail(r.Context(), w, resource.InvalidCode("no_result", "两次查询都要有结果快照才能对比"))
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, diffQueryResults(base, target))
}
