package reactorplatformops

import (
	"context"
	"net/http"
	"time"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/resource"
	"github.com/go-chi/chi/v5"
)

func (s *Service) registerAdmin(router chi.Router) {
	router.Get("/metrics/platform/overview", s.adminOverview)
	router.Get("/metrics/platform/series", s.adminSeries)
	router.Get("/metrics/platform/heatmap", s.adminHeatmap)
	router.Get("/metrics/platform/presence", s.adminPresence)
	router.Get("/metrics/platform/sessions", s.adminSessions)
	router.Get("/metrics/platform/models", s.adminModels)
	router.Get("/metrics/platform/users", s.adminUsers)
	router.Get("/metrics/usage", s.adminUsage)
}

func (s *Service) adminOverview(w http.ResponseWriter, r *http.Request) {
	parsed, err := parseWindow(r, s.generatedAt())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	overview, err := s.loadOverview(ctx, parsed)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, overview)
}

func (s *Service) adminSeries(w http.ResponseWriter, r *http.Request) {
	parsed, err := parseWindow(r, s.generatedAt())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	metric, err := parseMetric(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	interval, err := parseInterval(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	coverage, err := s.loadCoverage(ctx, parsed)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	series, err := s.loadSeries(ctx, parsed, metric, interval)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, Series{
		GeneratedAt: s.generatedAt(),
		Range:       parsed.Range,
		From:        parsed.From,
		To:          parsed.To,
		Metric:      metric,
		Interval:    interval,
		TimeZone:    s.location().String(),
		Coverage:    coverage,
		Desktop:     series["desktop"],
		Web:         series["web"],
		Untagged:    series["untagged"],
	})
}

func (s *Service) adminHeatmap(w http.ResponseWriter, r *http.Request) {
	parsed, err := parseWindow(r, s.generatedAt())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	coverage, err := s.loadCoverage(ctx, parsed)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	heatmap, err := s.loadHeatmap(ctx, parsed)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, Heatmap{
		GeneratedAt: s.generatedAt(),
		Range:       parsed.Range,
		From:        parsed.From,
		To:          parsed.To,
		TimeZone:    s.location().String(),
		Coverage:    coverage,
		Desktop:     heatmap["desktop"],
		Web:         heatmap["web"],
		Untagged:    heatmap["untagged"],
	})
}

func (s *Service) adminPresence(w http.ResponseWriter, r *http.Request) {
	windowMinutes, err := parsePresenceWindow(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	desktop, web, err := s.loadPresence(ctx, windowMinutes)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	now := s.generatedAt()
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, Presence{
		GeneratedAt:   now,
		AsOf:          now,
		Approx:        true,
		WindowMinutes: windowMinutes,
		Desktop:       desktop,
		Web:           web,
		Basis: PresenceBasis{
			Desktop: "endpoint-heartbeat-or-live-session",
			Web:     "recent-login-or-admin-audit",
		},
	})
}

func (s *Service) adminSessions(w http.ResponseWriter, r *http.Request) {
	parsed, err := parseWindow(r, s.generatedAt())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	platform, err := parsePlatformFilter(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	uid, err := parseUUIDFilter(r, "uid")
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	limit, offset, err := parseLimitOffset(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	coverage, err := s.loadCoverage(ctx, parsed)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	items, total, err := s.loadSessionRows(ctx, parsed, platform, uid, limit, offset)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, SessionsPage{
		GeneratedAt: s.generatedAt(),
		Range:       parsed.Range,
		From:        parsed.From,
		To:          parsed.To,
		TimeZone:    s.location().String(),
		Coverage:    coverage,
		Total:       total,
		Limit:       limit,
		Offset:      offset,
		Items:       items,
	})
}

func (s *Service) adminModels(w http.ResponseWriter, r *http.Request) {
	parsed, err := parseWindow(r, s.generatedAt())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	platform, err := parsePlatformFilter(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	limit, offset, err := parseLimitOffset(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	coverage, err := s.loadCoverage(ctx, parsed)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	items, total, err := s.loadModelRows(ctx, parsed, platform, limit, offset)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, ModelsPage{
		GeneratedAt: s.generatedAt(),
		Range:       parsed.Range,
		From:        parsed.From,
		To:          parsed.To,
		TimeZone:    s.location().String(),
		Coverage:    coverage,
		Total:       total,
		Limit:       limit,
		Offset:      offset,
		Items:       items,
	})
}

func (s *Service) adminUsers(w http.ResponseWriter, r *http.Request) {
	parsed, err := parseWindow(r, s.generatedAt())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	platform, err := parsePlatformFilter(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	search, err := parseSearch(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	limit, offset, err := parseLimitOffset(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()
	coverage, err := s.loadCoverage(ctx, parsed)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	items, total, err := s.loadUserRows(ctx, parsed, platform, search, limit, offset)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, UsersPage{
		GeneratedAt: s.generatedAt(),
		Range:       parsed.Range,
		From:        parsed.From,
		To:          parsed.To,
		TimeZone:    s.location().String(),
		Coverage:    coverage,
		Total:       total,
		Limit:       limit,
		Offset:      offset,
		Items:       items,
	})
}

func (s *Service) adminUsage(w http.ResponseWriter, r *http.Request) {
	parsed, err := parseUsageWindow(r, s.generatedAt(), s.location())
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	groupBy, err := parseUsageGroupBy(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	platform, err := parsePlatformFilter(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	search, err := parseUsageSearch(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	limit, offset, err := parseLimitOffset(r)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	if !s.requirePool(w, r) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	report, err := s.loadUsageReport(ctx, parsed, groupBy, platform, search, limit, offset)
	if err != nil {
		resource.Fail(r.Context(), w, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	resource.JSON(r.Context(), w, http.StatusOK, report)
}
