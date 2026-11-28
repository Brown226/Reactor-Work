package reactorkbcollab

import (
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAdmin(router chi.Router) {
	router.Get("/kb/square/reviews", s.listPublicationReviews)
	router.Post("/kb/square/review", s.reviewPublication)
	router.Get("/kb/datasets/{id}/publication", s.getPublication)
	router.Post("/kb/datasets/{id}/publish", s.requestPublication(true))
	router.Post("/kb/datasets/{id}/unpublish", s.requestPublication(false))
	router.Get("/kb/applications", s.listAllApplications)
	router.Post("/kb/applications/{id}/approve", s.reviewApplication(true))
	router.Post("/kb/applications/{id}/reject", s.reviewApplication(false))
	router.Get("/kb/datasets/{id}/members", s.listMembers)
	router.Post("/kb/datasets/{id}/members", s.addMember)
	router.Delete("/kb/datasets/{id}/members/{userId}", s.removeMember)
}

func (s *Service) listPublicationReviews(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	actor, err := actorFromRequest(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	items, err := s.ListPublicationReviews(r.Context(), actor)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (s *Service) reviewPublication(w http.ResponseWriter, r *http.Request) {
	var input publicationReviewInput
	if err := decodeOptional(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	kbID := input.kbID()
	if _, err := normalizeID(kbID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	approve := true
	if input.Approve != nil {
		approve = *input.Approve
	}
	if !s.requirePool(w, r) {
		return
	}
	actor, err := actorFromRequest(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	publication, err := s.ReviewPublication(r.Context(), actor, kbID, approve, input.Reason)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"ok": true, "publication": publication, "status": publication.ReviewStatus,
	})
}

func (s *Service) listAllApplications(w http.ResponseWriter, r *http.Request) {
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
	userID := r.URL.Query().Get("user_id")
	if !s.requirePool(w, r) {
		return
	}
	actor, err := actorFromRequest(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	items, total, err := s.ListApplications(r.Context(), actor, status, kbID, userID, page, pageSize)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"items": items, "total": total, "page": page, "page_size": pageSize,
	})
}

func (s *Service) addMember(w http.ResponseWriter, r *http.Request) {
	kbID := chi.URLParam(r, "id")
	if _, err := normalizeID(kbID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var input memberInput
	if err := decodeOptional(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	level, err := normalizeMemberLevel(input.requestedLevel())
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
	if err = s.AddMember(r.Context(), actor, kbID, input.targetUserID(), level); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"ok": true, "access_level": level})
}

func (s *Service) removeMember(w http.ResponseWriter, r *http.Request) {
	kbID := chi.URLParam(r, "id")
	if _, err := normalizeID(kbID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	userID := chi.URLParam(r, "userId")
	if _, err := normalizeUserID(userID); err != nil {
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
	if err = s.RemoveMember(r.Context(), actor, kbID, userID); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"ok": true})
}
