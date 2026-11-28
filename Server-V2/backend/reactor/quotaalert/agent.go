package reactorquotaalert

import (
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAgent(router chi.Router) {
	router.Get("/billing/alerts", s.agentListAlerts)
}

func (s *Service) agentListAlerts(w http.ResponseWriter, r *http.Request) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusUnauthorized, Code: "unauthorized", Message: "缺少当前用户身份",
		})
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	items, err := s.listUserAlerts(r.Context(), user.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}
