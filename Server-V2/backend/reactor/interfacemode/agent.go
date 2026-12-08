package reactorinterfacemode

import (
	"context"
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/identity"
	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAgent(router chi.Router) {
	router.Get("/interface-mode", s.agentInterfaceMode)
}

func (s *Service) agentInterfaceMode(w http.ResponseWriter, r *http.Request) {
	if !s.requirePool(w, r) {
		return
	}
	user, ok := identity.UserFromContext(r.Context())
	if !ok {
		resource.Fail(r.Context(), w, &resource.Error{
			Status: http.StatusForbidden, Code: "forbidden", Message: "缺少当前用户身份",
		})
		return
	}
	modes, allowed, err := s.AllowedModesFor(r.Context(), user)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	computerUseAllowed, err := s.ComputerUseAllowedFor(r.Context(), user)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	browserUseAllowed, err := s.BrowserUseAllowedFor(r.Context(), user)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"allowed_modes":        modes,
		"coding_allowed":       allowed,
		"computer_use_allowed": computerUseAllowed,
		"browser_use_allowed":  browserUseAllowed,
	})
}

// AllowedModesFor 是界面模式对外的稳定读取入口，供桌面策略等模块复用，
// 避免第二个模块自行解释 scope_kind 而出现两套判定。
func (s *Service) AllowedModesFor(ctx context.Context, user identity.User) ([]string, bool, error) {
	policy, err := s.getPolicy(ctx)
	if err != nil {
		return nil, false, err
	}
	viewer, err := s.viewerFor(ctx, user)
	if err != nil {
		return nil, false, err
	}
	allowed := CodingAllowed(policy, viewer)
	return allowedModes(allowed), allowed, nil
}

// WebAccessAllowedFor 是 Web 端登录对外的稳定读取入口（与界面模式、电脑控制受众独立）。
func (s *Service) WebAccessAllowedFor(ctx context.Context, user identity.User) (bool, error) {
	policy, err := s.getPolicy(ctx)
	if err != nil {
		return false, err
	}
	viewer, err := s.viewerFor(ctx, user)
	if err != nil {
		return false, err
	}
	return WebAccessAllowed(policy, viewer), nil
}

// ComputerUseAllowedFor 是电脑控制对外的稳定读取入口（与界面模式受众独立）。
func (s *Service) ComputerUseAllowedFor(ctx context.Context, user identity.User) (bool, error) {
	policy, err := s.getPolicy(ctx)
	if err != nil {
		return false, err
	}
	viewer, err := s.viewerFor(ctx, user)
	if err != nil {
		return false, err
	}
	return ComputerUseAllowed(policy, viewer), nil
}

// BrowserUseAllowedFor 是浏览器控制对外的稳定读取入口（与界面模式、电脑控制受众独立）。
func (s *Service) BrowserUseAllowedFor(ctx context.Context, user identity.User) (bool, error) {
	policy, err := s.getPolicy(ctx)
	if err != nil {
		return false, err
	}
	viewer, err := s.viewerFor(ctx, user)
	if err != nil {
		return false, err
	}
	return BrowserUseAllowed(policy, viewer), nil
}
