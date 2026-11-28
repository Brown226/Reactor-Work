package reactorrolepermissions

import (
	"net/http"
	"strings"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAdmin(router chi.Router) {
	router.Get("/role-permissions", s.adminGetRolePermissions)
	router.Put("/role-permissions/{role}", s.adminPutRolePermissions)
}

func (s *Service) adminGetRolePermissions(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	states, err := s.loadRoleStates(r.Context(), s.pool)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, catalogPayloadFor(states, roleCatalog, s.generatedAt()))
}

func (s *Service) adminPutRolePermissions(w http.ResponseWriter, r *http.Request) {
	role := strings.TrimSpace(chi.URLParam(r, "role"))
	if _, ok := roleByKey(role); !ok {
		resource.Fail(r.Context(), w, unknownRole(role))
		return
	}

	var input updateRoleInput
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if input.Permissions == nil {
		resource.Fail(r.Context(), w, resource.Invalid("permissions 不能为空；如需清空请传 []"))
		return
	}
	codes, err := normalizePermissionCodes(*input.Permissions)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	expected := int64(0)
	if input.ExpectedRevision != nil {
		if *input.ExpectedRevision < 1 {
			resource.Fail(r.Context(), w, resource.Invalid("expectedRevision 必须大于 0"))
			return
		}
		expected = *input.ExpectedRevision
	}
	if !s.requirePool(w, r) {
		return
	}

	actor := actorID(r)
	states, err := s.updateRolePermissions(r.Context(), role, codes, expected, actor)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, catalogPayloadFor(states, roleCatalog, s.generatedAt()))
}

func actorID(r *http.Request) *string {
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		return nil
	}
	value := strings.TrimSpace(user.ID)
	if value == "" {
		return nil
	}
	return &value
}
