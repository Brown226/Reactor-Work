package reactorquotaalert

import (
	"context"
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAdmin(router chi.Router) {
	router.Get("/quota-alert-rules", s.adminListRules)
	router.Post("/quota-alert-rules", s.adminCreateRule)
	router.Patch("/quota-alert-rules/{id}", s.adminUpdateRule)
	router.Delete("/quota-alert-rules/{id}", s.adminDeleteRule)
	router.Get("/quota-alerts", s.adminListAlerts)
	router.Post("/quota-alerts/{id}/ack", s.adminAcknowledgeAlert)
}

func (s *Service) adminListRules(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	items, err := s.listRules(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (s *Service) adminCreateRule(w http.ResponseWriter, r *http.Request) {
	var input ruleInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	ruleScope, err := normalizeScope(input.ScopeType, input.ScopeID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if input.ThresholdPercent == nil {
		resource.Fail(r.Context(), w, resource.Invalid("thresholdPercent 不能为空"))
		return
	}
	if err := validateThreshold(*input.ThresholdPercent); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	enabled := true
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	if !s.requirePool(w, r) {
		return
	}
	if err := s.validateScopeTarget(r.Context(), ruleScope); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	item, err := s.createRule(r.Context(), ruleScope, *input.ThresholdPercent, enabled, actorID(r.Context()))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, item)
}

func (s *Service) adminUpdateRule(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "id")
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input rulePatchInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if input.empty() {
		resource.Fail(r.Context(), w, resource.Invalid("至少提供一个可更新字段"))
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	current, err := s.loadRule(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if current == nil {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}

	nextType := current.ScopeType
	if input.ScopeType != nil {
		nextType = strings.ToLower(strings.TrimSpace(*input.ScopeType))
		switch nextType {
		case "all", "group", "user":
		default:
			resource.Fail(r.Context(), w, resource.Invalid("scopeType 仅支持 all、group、user"))
			return
		}
	}
	nextScopeID := current.ScopeID
	if nextType == "all" {
		nextScopeID = nil
	}
	if input.ScopeID.set {
		nextScopeID = input.ScopeID.value
	}
	nextScope, err := normalizeScope(nextType, nextScopeID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}

	nextThreshold := current.ThresholdPercent
	if input.ThresholdPercent != nil {
		if err := validateThreshold(*input.ThresholdPercent); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		nextThreshold = *input.ThresholdPercent
	}
	nextEnabled := current.Enabled
	if input.Enabled != nil {
		nextEnabled = *input.Enabled
	}
	if input.ScopeType != nil || input.ScopeID.set {
		if err := s.validateScopeTarget(r.Context(), nextScope); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
	}
	item, err := s.updateRule(r.Context(), id, rulePatch{
		ScopeType:        nextScope.Type,
		ScopeID:          nextScope.ID,
		ThresholdPercent: nextThreshold,
		Enabled:          nextEnabled,
	})
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
}

func (s *Service) adminDeleteRule(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "id")
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	deleted, err := s.deleteRule(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !deleted {
		resource.Fail(r.Context(), w, resource.NotFound)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"deleted": 1})
}

func (s *Service) adminListAlerts(w http.ResponseWriter, r *http.Request) {
	filter, err := parseAlertFilter(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	items, total, err := s.listAlerts(r.Context(), filter)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"items": items, "total": total, "page": filter.Page, "pageSize": filter.PageSize,
	})
}

func (s *Service) adminAcknowledgeAlert(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "id")
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	item, err := s.acknowledgeAlert(r.Context(), id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, item)
}

func actorID(ctx context.Context) *string {
	user, ok := identity.UserFromContext(ctx)
	if !ok || strings.TrimSpace(user.ID) == "" {
		return nil
	}
	value := strings.TrimSpace(user.ID)
	return &value
}
