package reactorrolepermissions

import (
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAgent(router chi.Router) {
	router.Get("/me/permissions", s.agentGetPermissions)
}

func (s *Service) agentGetPermissions(w http.ResponseWriter, r *http.Request) {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusForbidden, Code: "forbidden", Message: "缺少当前用户身份",
		})
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	roleKey, source, groups, permissions, err := s.effectivePermissions(r.Context(), user)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	role, ok := roleByKey(roleKey)
	if !ok {
		resource.Fail(r.Context(), w, errPolicyMissing)
		return
	}
	if permissions == nil {
		permissions = []string{}
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, effectivePayload{
		GeneratedAt:    s.generatedAt(),
		CatalogVersion: CatalogVersion,
		User: effectiveUserView{
			ID:                   user.ID,
			Role:                 role.Key,
			LegacyRole:           role.LegacyKey,
			Scope:                role.Scope,
			RoleSource:           source,
			SupervisedGroupCount: groups,
		},
		Permissions: permissions,
	})
}
