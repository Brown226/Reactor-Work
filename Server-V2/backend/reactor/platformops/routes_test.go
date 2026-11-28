package reactorplatformops

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	for _, route := range []string{
		"/metrics/platform/overview",
		"/metrics/platform/series",
		"/metrics/platform/heatmap",
		"/metrics/platform/presence",
		"/metrics/platform/sessions",
		"/metrics/platform/models",
		"/metrics/platform/users",
		"/metrics/usage",
	} {
		if !router.Match(chi.NewRouteContext(), http.MethodGet, route) {
			t.Fatalf("路由未注册: GET %s", route)
		}
	}
}

func TestValidationRejectsBeforeDatabase(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	for _, path := range []string{
		"/metrics/platform/overview?range=90d",
		"/metrics/platform/series?range=7d&metric=users",
		"/metrics/platform/series?range=7d&interval=week",
		"/metrics/platform/presence?windowMinutes=0",
		"/metrics/platform/sessions?range=7d&platform=mobile",
		"/metrics/platform/sessions?range=7d&uid=bad",
		"/metrics/platform/sessions?range=7d&limit=501",
		"/metrics/platform/users?range=7d&q=" + strings.Repeat("a", 201),
		"/metrics/usage?group_by=dept",
		"/metrics/usage?from=2026-11-27",
		"/metrics/usage?from=2026-11-28&to=2026-11-27",
		"/metrics/usage?range=7d&platform=mobile",
		"/metrics/usage?range=7d&search=" + strings.Repeat("a", 201),
	} {
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("%s: status=%d %s", path, recorder.Code, recorder.Body.String())
		}
	}
}

func TestRequiresPoolAfterValidation(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	for _, path := range []string{
		"/metrics/platform/overview?range=7d",
		"/metrics/platform/series?range=7d&metric=requests",
		"/metrics/platform/heatmap?range=7d",
		"/metrics/platform/presence?windowMinutes=15",
		"/metrics/platform/sessions?range=7d",
		"/metrics/platform/models?range=7d",
		"/metrics/platform/users?range=7d",
		"/metrics/usage?range=7d&group_by=group",
	} {
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
		if recorder.Code != http.StatusInternalServerError {
			t.Fatalf("%s: status=%d %s", path, recorder.Code, recorder.Body.String())
		}
	}
}
