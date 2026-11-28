package reactorterminology

import (
	"net/http"
	"strings"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
)

func (s *Service) agentIndex(w http.ResponseWriter, r *http.Request) {
	if !s.ready(w, r) {
		return
	}
	items, maxUpdatedAt, err := s.listAgentIndex(r.Context())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	var maxUpdatedAtText *string
	if maxUpdatedAt != nil {
		if requestNotModified(r, maxUpdatedAt) {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		text := maxUpdatedAt.UTC().Format(time.RFC3339Nano)
		maxUpdatedAtText = &text
		w.Header().Set("Last-Modified", maxUpdatedAt.UTC().Format(http.TimeFormat))
	}
	resource.JSON(r.Context(), w, http.StatusOK, map[string]any{
		"items": items, "total": len(items), "maxUpdatedAt": maxUpdatedAtText,
	})
}

func requestNotModified(r *http.Request, maxUpdatedAt *time.Time) bool {
	raw := strings.TrimSpace(r.Header.Get("If-Modified-Since"))
	if raw == "" {
		return false
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, http.TimeFormat} {
		if since, err := time.Parse(layout, raw); err == nil {
			return !maxUpdatedAt.After(since)
		}
	}
	return false
}
