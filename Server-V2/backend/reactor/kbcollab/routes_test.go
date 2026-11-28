package reactorkbcollab

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestUserRoutesMountedUnderAgentAPI(t *testing.T) {
	router := chi.NewRouter()
	agent := chi.NewRouter()
	New().RegisterAgent(agent)
	router.Mount("/api/v1", agent)
	kbID := "00000000-0000-4000-8000-000000000001"
	applicationID := "00000000-0000-4000-8000-000000000002"
	userID := "00000000-0000-4000-8000-000000000003"
	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/v1/kb/square"},
		{http.MethodGet, "/api/v1/kb/datasets/" + kbID + "/publication"},
		{http.MethodPost, "/api/v1/kb/datasets/" + kbID + "/publish"},
		{http.MethodPost, "/api/v1/kb/datasets/" + kbID + "/unpublish"},
		{http.MethodPost, "/api/v1/kb/datasets/" + kbID + "/apply"},
		{http.MethodGet, "/api/v1/kb/applications"},
		{http.MethodGet, "/api/v1/kb/applications/received"},
		{http.MethodPost, "/api/v1/kb/applications/" + applicationID + "/approve"},
		{http.MethodPost, "/api/v1/kb/applications/" + applicationID + "/reject"},
		{http.MethodPost, "/api/v1/kb/datasets/" + kbID + "/leave"},
		{http.MethodGet, "/api/v1/kb/datasets/" + kbID + "/members"},
		{http.MethodPost, "/api/v1/kb/datasets/" + kbID + "/members"},
		{http.MethodDelete, "/api/v1/kb/datasets/" + kbID + "/members/" + userID},
	} {
		if !router.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("用户路由未注册: %s %s", route.method, route.path)
		}
	}
}

func TestAdminRoutesMountedUnderAdminAPI(t *testing.T) {
	router := chi.NewRouter()
	admin := chi.NewRouter()
	New().RegisterAdmin(admin)
	router.Mount("/api/admin/v1", admin)
	kbID := "00000000-0000-4000-8000-000000000001"
	applicationID := "00000000-0000-4000-8000-000000000002"
	userID := "00000000-0000-4000-8000-000000000003"
	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/admin/v1/kb/square/reviews"},
		{http.MethodPost, "/api/admin/v1/kb/square/review"},
		{http.MethodGet, "/api/admin/v1/kb/datasets/" + kbID + "/publication"},
		{http.MethodPost, "/api/admin/v1/kb/datasets/" + kbID + "/publish"},
		{http.MethodPost, "/api/admin/v1/kb/datasets/" + kbID + "/unpublish"},
		{http.MethodGet, "/api/admin/v1/kb/applications"},
		{http.MethodPost, "/api/admin/v1/kb/applications/" + applicationID + "/approve"},
		{http.MethodPost, "/api/admin/v1/kb/applications/" + applicationID + "/reject"},
		{http.MethodGet, "/api/admin/v1/kb/datasets/" + kbID + "/members"},
		{http.MethodPost, "/api/admin/v1/kb/datasets/" + kbID + "/members"},
		{http.MethodDelete, "/api/admin/v1/kb/datasets/" + kbID + "/members/" + userID},
	} {
		if !router.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("管理路由未注册: %s %s", route.method, route.path)
		}
	}
}

func TestStaticRoutesWinOverExistingKBRoute(t *testing.T) {
	router := chi.NewRouter()
	kbDetail := func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}
	router.Get("/kb/{id}", kbDetail)
	router.Get("/kb/{id}/documents", kbDetail)
	New().RegisterAgent(router)
	for _, path := range []string{"/kb/square", "/kb/applications", "/kb/applications/received"} {
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
		if recorder.Code == http.StatusNoContent {
			t.Fatalf("静态路由被既有 /kb/{id} 吞掉: %s", path)
		}
	}
}

func TestInputCompatibilityAndValidation(t *testing.T) {
	if got := (publicationReviewInput{DatasetID: " legacy "}).kbID(); got != " legacy " {
		t.Fatalf("旧 datasetId 字段未兼容: %q", got)
	}
	for raw, want := range map[string]string{
		"reader":     "read_only",
		"writer":     "read_write",
		"read_only":  "read_only",
		"read_write": "read_write",
		"":           "read_only",
	} {
		got, err := normalizeMemberLevel(raw)
		if err != nil || got != want {
			t.Fatalf("角色 %q: got=%q want=%q err=%v", raw, got, want, err)
		}
	}
	if _, err := normalizeMemberLevel("owner"); err == nil {
		t.Fatal("成员接口不应允许添加 owner")
	}
	if _, err := normalizeReason(strings.Repeat("中", maxReasonRunes+1), false); err == nil {
		t.Fatal("超长理由应被拒绝")
	}
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(""))
	var input applicationInput
	if err := decodeOptional(recorder, request, &input); err != nil {
		t.Fatalf("空请求体应允许: %v", err)
	}
}
