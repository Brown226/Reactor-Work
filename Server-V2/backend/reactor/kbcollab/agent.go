package reactorkbcollab

import (
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAgent(router chi.Router) {
	router.Get("/kb/square", s.square)
	router.Get("/kb/datasets/{id}/publication", s.getPublication)
	router.Post("/kb/datasets/{id}/publish", s.requestPublication(true))
	router.Post("/kb/datasets/{id}/unpublish", s.requestPublication(false))
	router.Post("/kb/datasets/{id}/apply", s.apply)
	router.Get("/kb/applications", s.listApplications("mine"))
	router.Get("/kb/applications/received", s.listApplications("received"))
	router.Post("/kb/applications/{id}/approve", s.reviewApplication(true))
	router.Post("/kb/applications/{id}/reject", s.reviewApplication(false))
	router.Post("/kb/datasets/{id}/leave", s.leave)
	router.Get("/kb/datasets/{id}/members", s.listMembers)
	router.Post("/kb/datasets/{id}/members", s.addMember)
	router.Delete("/kb/datasets/{id}/members/{userId}", s.removeMember)
}

func (s *Service) getPublication(w http.ResponseWriter, r *http.Request) {
	kbID := chi.URLParam(r, "id")
	if _, err := normalizeID(kbID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	actor, err := actorFromRequest(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	publication, err := s.GetPublication(r.Context(), actor, kbID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, publication)
}

func (s *Service) square(w http.ResponseWriter, r *http.Request) {
	page, pageSize, err := parsePage(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	keyword, err := parseSearch(r.URL.Query().Get("q"))
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	actor, err := actorFromRequest(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	items, total, err := s.ListSquare(r.Context(), actor, keyword, page, pageSize)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"items": items, "total": total, "page": page, "page_size": pageSize,
	})
}

func (s *Service) requestPublication(publish bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		kbID := chi.URLParam(r, "id")
		if _, err := normalizeID(kbID); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if !s.requirePool(w, r) {
			return
		}
		actor, err := actorFromRequest(r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		publication, err := s.RequestPublication(r.Context(), actor, kbID, publish)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
			"ok": true, "publication": publication,
			"visibility": publication.Visibility, "review_status": publication.ReviewStatus,
		})
	}
}

func (s *Service) apply(w http.ResponseWriter, r *http.Request) {
	kbID := chi.URLParam(r, "id")
	if _, err := normalizeID(kbID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input applicationInput
	if err := decodeOptional(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	actor, err := actorFromRequest(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	application, err := s.Apply(r.Context(), actor, kbID, input.Reason)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusCreated, map[string]any{
		"ok": true, "application": application, "status": application.Status,
	})
}

func (s *Service) leave(w http.ResponseWriter, r *http.Request) {
	kbID := chi.URLParam(r, "id")
	if _, err := normalizeID(kbID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	actor, err := actorFromRequest(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if err = s.Leave(r.Context(), actor, kbID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Service) listMembers(w http.ResponseWriter, r *http.Request) {
	kbID := chi.URLParam(r, "id")
	if _, err := normalizeID(kbID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	actor, err := actorFromRequest(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	items, err := s.ListMembers(r.Context(), actor, kbID)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (s *Service) listApplications(scope string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		page, pageSize, err := parsePage(r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		status := r.URL.Query().Get("status")
		kbID := r.URL.Query().Get("kb_id")
		if kbID == "" {
			kbID = r.URL.Query().Get("datasetId")
		}
		if !s.requirePool(w, r) {
			return
		}
		actor, err := actorFromRequest(r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		var (
			items []Application
			total int
		)
		switch scope {
		case "received":
			items, total, err = s.ListReceivedApplications(r.Context(), actor, status, kbID, page, pageSize)
		default:
			items, total, err = s.ListMyApplications(r.Context(), actor, status, kbID, page, pageSize)
		}
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
			"items": items, "total": total, "page": page, "page_size": pageSize,
		})
	}
}

func (s *Service) reviewApplication(approve bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		applicationID := chi.URLParam(r, "id")
		if _, err := normalizeID(applicationID); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		var input applicationInput
		if err := decodeOptional(w, r, &input); err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if !s.requirePool(w, r) {
			return
		}
		actor, err := actorFromRequest(r)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		application, err := s.ReviewApplication(r.Context(), actor, applicationID, approve, input.Reason)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
			"ok": true, "application": application, "status": application.Status,
		})
	}
}
