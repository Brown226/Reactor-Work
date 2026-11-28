package reactorfeedbackthread

import (
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAgent(router chi.Router) {
	router.Get("/feedback/{id}/messages", s.agentList)
	router.Post("/feedback/{id}/messages", s.agentAppend)
}

func (s *Service) agentList(w http.ResponseWriter, r *http.Request) {
	feedbackID, err := feedbackIDFromPath(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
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
	items, err := s.listMessagesForUser(r.Context(), feedbackID, user.ID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items})
}

func (s *Service) agentAppend(w http.ResponseWriter, r *http.Request) {
	feedbackID, err := feedbackIDFromPath(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusUnauthorized, Code: "unauthorized", Message: "缺少当前用户身份",
		})
		return
	}
	var input messageInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	item, err := s.appendUserMessage(r.Context(), feedbackID, user.ID, input.Body)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, item)
}
