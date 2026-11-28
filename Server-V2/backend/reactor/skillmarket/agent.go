package reactorskillmarket

import (
	"net/http"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAgent(router chi.Router) {
	router.Get("/skills/catalog", s.agentSkillCatalog)
	router.Get("/skills/state", s.agentSkillState)
	router.Get("/skills/installed", s.agentSkillInstalled)
	router.Get("/skills/featured", s.agentSkillFeatured)
	router.Post("/skills/{id}/install", s.agentSkillInstall)
	router.Delete("/skills/{id}/install", s.agentSkillUninstall)
	router.Put("/skills/{id}/favorite", s.agentSkillFavorite)
	router.Delete("/skills/{id}/favorite", s.agentSkillUnfavorite)
	router.Put("/skills/{id}/enabled", s.agentSkillEnable)
	router.Delete("/skills/{id}/enabled", s.agentSkillDisable)
	router.Post("/skills/{id}/use", s.agentSkillUse)

	router.Get("/experts/catalog", s.agentExpertCatalog)
	router.Get("/experts/installed", s.agentExpertInstalled)
	router.Get("/experts/featured", s.agentExpertFeatured)
	router.Post("/experts/{id}/install", s.agentExpertInstall)
	router.Delete("/experts/{id}/install", s.agentExpertUninstall)
	router.Put("/experts/{id}/enabled", s.agentExpertEnable)
	router.Delete("/experts/{id}/enabled", s.agentExpertDisable)
	router.Put("/experts/{id}/favorite", s.agentExpertFavorite)
	router.Delete("/experts/{id}/favorite", s.agentExpertUnfavorite)
	router.Post("/experts/{id}/use", s.agentExpertUse)

}

func (s *Service) agentViewer(w http.ResponseWriter, r *http.Request) (viewer, bool) {
	v, err := currentViewer(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return viewer{}, false
	}
	if !s.requirePool(w, r) {
		return viewer{}, false
	}
	return v, true
}

func (s *Service) agentSkillCatalog(w http.ResponseWriter, r *http.Request) {
	v, ok := s.agentViewer(w, r)
	if !ok {
		return
	}
	page, err := parsePage(r)
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	items, total, err := s.listSkillsPage(r.Context(), v, resourceFilter{Search: page.Search}, page.Page, page.PageSize)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"items": items, "total": total, "page": page.Page, "pageSize": page.PageSize,
	})
}

func (s *Service) agentSkillState(w http.ResponseWriter, r *http.Request) {
	s.agentSkillList(w, r, resourceFilter{})
}

func (s *Service) agentSkillInstalled(w http.ResponseWriter, r *http.Request) {
	s.agentSkillList(w, r, resourceFilter{InstalledOnly: true})
}

func (s *Service) agentSkillFeatured(w http.ResponseWriter, r *http.Request) {
	s.agentSkillList(w, r, resourceFilter{FeaturedOnly: true})
}

func (s *Service) agentSkillList(w http.ResponseWriter, r *http.Request, filter resourceFilter) {
	v, ok := s.agentViewer(w, r)
	if !ok {
		return
	}
	items, err := s.listSkillItems(r.Context(), v, filter)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (s *Service) agentSkillAction(w http.ResponseWriter, r *http.Request, action func(viewer, string) (SkillState, error)) {
	v, ok := s.agentViewer(w, r)
	if !ok {
		return
	}
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	state, err := action(v, id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"ok": true, "state": state})
}

func (s *Service) agentSkillInstall(w http.ResponseWriter, r *http.Request) {
	s.agentSkillAction(w, r, func(v viewer, id string) (SkillState, error) {
		return s.installSkill(r.Context(), v, id)
	})
}

func (s *Service) agentSkillUninstall(w http.ResponseWriter, r *http.Request) {
	s.agentSkillAction(w, r, func(v viewer, id string) (SkillState, error) {
		return s.uninstallSkill(r.Context(), v, id)
	})
}

func (s *Service) agentSkillFavorite(w http.ResponseWriter, r *http.Request) {
	s.agentSkillAction(w, r, func(v viewer, id string) (SkillState, error) {
		return s.setSkillFavorite(r.Context(), v, id, true)
	})
}

func (s *Service) agentSkillUnfavorite(w http.ResponseWriter, r *http.Request) {
	s.agentSkillAction(w, r, func(v viewer, id string) (SkillState, error) {
		return s.setSkillFavorite(r.Context(), v, id, false)
	})
}

func (s *Service) agentSkillEnable(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Enabled *bool `json:"enabled"`
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if input.Enabled == nil {
		resource.Fail(r.Context(), w, resource.Invalid("enabled 必须是布尔值"))
		return
	}
	s.agentSkillAction(w, r, func(v viewer, id string) (SkillState, error) {
		return s.setSkillEnabled(r.Context(), v, id, *input.Enabled)
	})
}

func (s *Service) agentSkillDisable(w http.ResponseWriter, r *http.Request) {
	s.agentSkillAction(w, r, func(v viewer, id string) (SkillState, error) {
		return s.setSkillEnabled(r.Context(), v, id, false)
	})
}

func (s *Service) agentSkillUse(w http.ResponseWriter, r *http.Request) {
	s.agentSkillAction(w, r, func(v viewer, id string) (SkillState, error) {
		return s.useSkill(r.Context(), v, id)
	})
}

func (s *Service) agentExpertCatalog(w http.ResponseWriter, r *http.Request) {
	v, ok := s.agentViewer(w, r)
	if !ok {
		return
	}
	page, err := parsePage(r)
	if err != nil {
		resource.Fail(r.Context(), w, resource.Invalid(err.Error()))
		return
	}
	// 专家目录按旧版口径一次性下发（数量级小）；search 仅作可选筛选。
	items, err := s.listExpertItems(r.Context(), v, resourceFilter{Search: page.Search})
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (s *Service) agentExpertInstalled(w http.ResponseWriter, r *http.Request) {
	s.agentExpertList(w, r, resourceFilter{InstalledOnly: true})
}

func (s *Service) agentExpertFeatured(w http.ResponseWriter, r *http.Request) {
	s.agentExpertList(w, r, resourceFilter{FeaturedOnly: true})
}

func (s *Service) agentExpertList(w http.ResponseWriter, r *http.Request, filter resourceFilter) {
	v, ok := s.agentViewer(w, r)
	if !ok {
		return
	}
	items, err := s.listExpertItems(r.Context(), v, filter)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (s *Service) agentExpertAction(w http.ResponseWriter, r *http.Request, action func(viewer, string) (ExpertState, error)) {
	v, ok := s.agentViewer(w, r)
	if !ok {
		return
	}
	id, err := parseUUIDParam(r, "id")
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	state, err := action(v, id)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{"ok": true, "state": state})
}

func (s *Service) agentExpertInstall(w http.ResponseWriter, r *http.Request) {
	s.agentExpertAction(w, r, func(v viewer, id string) (ExpertState, error) {
		return s.installExpert(r.Context(), v, id)
	})
}

func (s *Service) agentExpertUninstall(w http.ResponseWriter, r *http.Request) {
	s.agentExpertAction(w, r, func(v viewer, id string) (ExpertState, error) {
		return s.uninstallExpert(r.Context(), v, id)
	})
}

func (s *Service) agentExpertEnable(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Enabled *bool `json:"enabled"`
	}
	if err := resource.Decode(w, r, &input); err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if input.Enabled == nil {
		resource.Fail(r.Context(), w, resource.Invalid("enabled 必须是布尔值"))
		return
	}
	s.agentExpertAction(w, r, func(v viewer, id string) (ExpertState, error) {
		return s.setExpertEnabled(r.Context(), v, id, *input.Enabled)
	})
}

func (s *Service) agentExpertDisable(w http.ResponseWriter, r *http.Request) {
	s.agentExpertAction(w, r, func(v viewer, id string) (ExpertState, error) {
		return s.setExpertEnabled(r.Context(), v, id, false)
	})
}

func (s *Service) agentExpertFavorite(w http.ResponseWriter, r *http.Request) {
	s.agentExpertAction(w, r, func(v viewer, id string) (ExpertState, error) {
		return s.setExpertFavorite(r.Context(), v, id, true)
	})
}

func (s *Service) agentExpertUnfavorite(w http.ResponseWriter, r *http.Request) {
	s.agentExpertAction(w, r, func(v viewer, id string) (ExpertState, error) {
		return s.setExpertFavorite(r.Context(), v, id, false)
	})
}

func (s *Service) agentExpertUse(w http.ResponseWriter, r *http.Request) {
	s.agentExpertAction(w, r, func(v viewer, id string) (ExpertState, error) {
		return s.useExpert(r.Context(), v, id)
	})
}
