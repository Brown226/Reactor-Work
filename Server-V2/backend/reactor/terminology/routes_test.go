package reactorterminology

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func terminologyRequest(t *testing.T, handler http.Handler, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	return recorder
}

func TestTerminologyValidationRoutes(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	for _, tc := range []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"创建缺少 term", http.MethodPost, "/terminology", `{}`},
		{"创建非法别名", http.MethodPost, "/terminology", `{"term":"词","aliases":123}`},
		{"更新非法 id", http.MethodPatch, "/terminology/abc", `{}`},
		{"批量删除空 ids", http.MethodPost, "/terminology/bulk-delete", `{"ids":[]}`},
		{"导入空 items", http.MethodPost, "/terminology/import", `{"items":[]}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			recorder := terminologyRequest(t, router, tc.method, tc.path, tc.body)
			if recorder.Code != http.StatusBadRequest {
				t.Fatalf("status=%d, body=%s", recorder.Code, recorder.Body.String())
			}
		})
	}
}

func TestTerminologyAgentWithoutDatabase(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAgent(router)
	recorder := terminologyRequest(t, router, http.MethodGet, "/terminology/index", "")
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("status=%d, body=%s", recorder.Code, recorder.Body.String())
	}
}

func TestTerminologyRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	match := func(method, path string) bool {
		return router.Match(chi.NewRouteContext(), method, path)
	}
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/terminology"},
		{http.MethodPost, "/terminology"},
		{http.MethodGet, "/terminology/categories"},
		{http.MethodPost, "/terminology/bulk-delete"},
		{http.MethodPost, "/terminology/import"},
		{http.MethodGet, "/terminology/1"},
		{http.MethodPatch, "/terminology/1"},
		{http.MethodDelete, "/terminology/1"},
	} {
		if !match(route.method, route.path) {
			t.Fatalf("路由未注册: %s %s", route.method, route.path)
		}
	}
	agent := chi.NewRouter()
	New().RegisterAgent(agent)
	if !agent.Match(chi.NewRouteContext(), http.MethodGet, "/terminology/index") {
		t.Fatal("Agent 路由未注册: GET /terminology/index")
	}
}
