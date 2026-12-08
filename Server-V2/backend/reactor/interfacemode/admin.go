package reactorinterfacemode

import (
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAdmin(router chi.Router) {
	router.Get("/interface-mode-policy", s.adminGetPolicy)
	router.Put("/interface-mode-policy", s.adminPutPolicy)
	// 插件可用性策略：内置与市场插件共用同一份受众模型。
	s.registerPluginPolicy(router)
}

func (s *Service) adminGetPolicy(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	policy, err := s.getPolicy(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"policy": policy})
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
	if policy.Kind == scopeGroup {
		ok, err := s.groupsExist(r.Context(), policy.GroupIDs)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if !ok {
			resource.Fail(r.Context(), w, resource.Invalid("授权分组不存在"))
			return
		}
	}
	if policy.Kind == scopeUser {
		ok, err := s.usersExist(r.Context(), policy.UIDs)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if !ok {
			resource.Fail(r.Context(), w, resource.Invalid("授权用户不存在"))
			return
		}
	}
	// 浏览器控制受众同样校验存在性，避免填错 id 后静默无人可用。
	if policy.BrowserUse.Kind == scopeGroup {
		ok, err := s.groupsExist(r.Context(), policy.BrowserUse.GroupIDs)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if !ok {
			resource.Fail(r.Context(), w, resource.Invalid("浏览器控制授权分组不存在"))
			return
		}
	}
	if policy.BrowserUse.Kind == scopeUser {
		ok, err := s.usersExist(r.Context(), policy.BrowserUse.UIDs)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if !ok {
			resource.Fail(r.Context(), w, resource.Invalid("浏览器控制授权用户不存在"))
			return
		}
	}
	// Web 登录受众同样校验存在性，避免管理员填错 id 后静默无人能登录。
	if policy.WebAccess.Kind == scopeGroup {
		ok, err := s.groupsExist(r.Context(), policy.WebAccess.GroupIDs)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if !ok {
			resource.Fail(r.Context(), w, resource.Invalid("Web 授权分组不存在"))
			return
		}
	}
	if policy.WebAccess.Kind == scopeUser {
		ok, err := s.usersExist(r.Context(), policy.WebAccess.UIDs)
		if err != nil {
			resource.Fail(r.Context(), w, err)
			return
		}
		if !ok {
			resource.Fail(r.Context(), w, resource.Invalid("Web 授权用户不存在"))
			return
		}
	}
	actor := ""
	if user, ok := identity.UserFromContext(r.Context()); ok {
		actor = user.ID
	}
	if err := s.putPolicy(r.Context(), policy, actor); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	saved, err := s.getPolicy(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"policy": saved})
}
