package reactorfeedbackthread

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

func TestLegacyStatusMappingStable(t *testing.T) {
	want := map[string]string{
		"已提交":  "new",
		"信息不足": "new",
		"已采纳":  "new",
		"开发中":  "new",
		"已解决":  "resolved",
		"已上线":  "resolved",
		"答复关闭": "resolved",
		"已拒绝":  "ignored",
		"已归档":  "ignored",
	}
	for _, status := range legacyStatuses {
		got, ok := legacyStatusToInternal(status)
		if !ok || got != want[status] {
			t.Fatalf("状态 %s 映射=%q ok=%v，期望 %q", status, got, ok, want[status])
		}
	}
	if internalToLegacyStatus("resolved") != "已解决" ||
		internalToLegacyStatus("ignored") != "已拒绝" ||
		internalToLegacyStatus("new") != "已提交" {
		t.Fatal("内部状态到旧版状态映射不稳定")
	}
}

func TestCompatSeverityNormalization(t *testing.T) {
	for input, want := range map[string]string{
		"P1": "P1-高", "P1-高": "P1-高",
		"P2": "P2-中", "P2-中": "P2-中",
		"P3": "P3-低", "P3-低": "P3-低",
		"": "",
	} {
		got, ok := normalizeSeverity(input)
		if !ok || got != want {
			t.Fatalf("severity %q => %q ok=%v，期望 %q", input, got, ok, want)
		}
	}
	if _, ok := normalizeSeverity("高"); ok {
		t.Fatal("非法严重度未被拒绝")
	}
}

func TestCompatRoutesRegistered(t *testing.T) {
	public := chi.NewRouter()
	New().RegisterPublic(public)
	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/v1/feedback/ticket"},
		{http.MethodGet, "/api/v1/feedback/ticket"},
		{http.MethodGet, "/api/v1/feedback/ticket/" + uuid.NewString()},
		{http.MethodPost, "/api/v1/feedback/ticket/" + uuid.NewString() + "/message"},
		{http.MethodPut, "/api/v1/feedback/ticket/" + uuid.NewString() + "/attachment"},
		{http.MethodGet, "/api/v1/feedback/ticket/" + uuid.NewString() + "/attachments/" + uuid.NewString()},
	} {
		if !public.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("公开路由未注册: %s %s", route.method, route.path)
		}
	}

	admin := chi.NewRouter()
	New().RegisterAdmin(admin)
	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/feedback/tickets"},
		{http.MethodGet, "/feedback/tickets/" + uuid.NewString()},
		{http.MethodPatch, "/feedback/tickets/" + uuid.NewString()},
		{http.MethodPost, "/feedback/tickets/" + uuid.NewString() + "/messages"},
		{http.MethodGet, "/feedback/tickets/" + uuid.NewString() + "/attachments/" + uuid.NewString() + "/download"},
	} {
		if !admin.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("管理路由未注册: %s %s", route.method, route.path)
		}
	}
}

func TestCompatAdminStateChangeRequiresAdmin(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(
		http.MethodPatch,
		"/feedback/tickets/"+uuid.NewString(),
		nil,
	))
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("未登录改状态 status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestCompatAdminStaticTicketsRouteDoesNotFallIntoV2DetailRoute(t *testing.T) {
	router := chi.NewRouter()
	router.Get("/feedback/{id}", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	New().RegisterAdmin(router)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/feedback/tickets", nil))
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("旧版 tickets 路由被 V2 详情路由截获: status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestLegacyAdminMountDoesNotShadowV2AdminPrefix(t *testing.T) {
	root := chi.NewRouter()
	root.Mount("/api/admin/v1", http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	legacy := chi.NewRouter()
	legacy.Get("/tickets", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	})
	root.Mount("/api/admin/feedback", legacy)

	v2Response := httptest.NewRecorder()
	root.ServeHTTP(v2Response, httptest.NewRequest(http.MethodGet, "/api/admin/v1/feedback", nil))
	if v2Response.Code != http.StatusNoContent {
		t.Fatalf("V2 管理前缀被旧版反馈前缀遮蔽: status=%d", v2Response.Code)
	}
	legacyResponse := httptest.NewRecorder()
	root.ServeHTTP(legacyResponse, httptest.NewRequest(http.MethodGet, "/api/admin/feedback/tickets", nil))
	if legacyResponse.Code != http.StatusTeapot {
		t.Fatalf("旧版反馈前缀未命中: status=%d", legacyResponse.Code)
	}
}
