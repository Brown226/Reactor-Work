package reactorskillmarket

import (
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAdmin(router chi.Router) {
	router.Get("/skills/{id}/curation", s.adminGetSkillCuration)
	router.Put("/skills/{id}/curation", s.adminPutSkillCuration)
}
