package reactordesktoppolicy

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

type adminPolicyView struct {
	Policy
	UpdatedAt     *time.Time `json:"updatedAt,omitempty"`
	UpdatedBy     *string    `json:"updatedBy,omitempty"`
	PolicyVersion string     `json:"policyVersion"`
}

func newAdminPolicyView(record storedPolicy) adminPolicyView {
	return adminPolicyView{
		Policy:        record.Policy,
		UpdatedAt:     record.UpdatedAt,
		UpdatedBy:     record.UpdatedBy,
		PolicyVersion: derivePolicyVersion(record.UpdatedAt, record.Policy),
	}
}

func (s *Service) registerAdmin(router chi.Router) {
	router.Get("/desktop-policy", s.adminGetPolicy)
	router.Put("/desktop-policy", s.adminPutPolicy)
}

func (s *Service) adminGetPolicy(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	record, err := s.getPolicy(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"policy": newAdminPolicyView(record)})
}

func (s *Service) adminPutPolicy(w http.ResponseWriter, r *http.Request) {
	var input policyInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	policy, err := normalizePolicy(input)
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	if err := s.putPolicy(r.Context(), policy, policyActorID(r.Context())); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	record, err := s.getPolicy(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"policy": newAdminPolicyView(record)})
}

func policyActorID(ctx context.Context) *string {
	user, ok := identity.UserFromContext(ctx)
	if !ok {
		return nil
	}
	id := strings.TrimSpace(user.ID)
	if id == "" {
		return nil
	}
	return &id
}
