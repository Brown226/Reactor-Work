package reactorquotaalert

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

func TestRoutesRegistered(t *testing.T) {
	admin := chi.NewRouter()
	New().RegisterAdmin(admin)
	agent := chi.NewRouter()
	New().RegisterAgent(agent)

	for _, route := range []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/quota-alert-rules"},
		{http.MethodPost, "/quota-alert-rules"},
		{http.MethodPatch, "/quota-alert-rules/" + uuid.NewString()},
		{http.MethodDelete, "/quota-alert-rules/" + uuid.NewString()},
		{http.MethodGet, "/quota-alerts"},
		{http.MethodPost, "/quota-alerts/" + uuid.NewString() + "/ack"},
	} {
		if !admin.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("管理端路由未注册: %s %s", route.method, route.path)
		}
	}
	if !agent.Match(chi.NewRouteContext(), http.MethodGet, "/billing/alerts") {
		t.Fatal("Agent 路由未注册: GET /billing/alerts")
	}
}

func TestAdminValidationDoesNotRequireDatabase(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	for _, tc := range []struct {
		name   string
		method string
		path   string
		body   string
	}{
		{"阈值过低", http.MethodPost, "/quota-alert-rules", `{"scopeType":"all","thresholdPercent":0}`},
		{"阈值过高", http.MethodPost, "/quota-alert-rules", `{"scopeType":"all","thresholdPercent":101}`},
		{"缺少阈值", http.MethodPost, "/quota-alert-rules", `{"scopeType":"all"}`},
		{"未知范围", http.MethodPost, "/quota-alert-rules", `{"scopeType":"team","thresholdPercent":50}`},
		{"分组缺少 ID", http.MethodPost, "/quota-alert-rules", `{"scopeType":"group","thresholdPercent":50}`},
		{"全局范围带 ID", http.MethodPost, "/quota-alert-rules", `{"scopeType":"all","scopeId":"11111111-1111-1111-1111-111111111111","thresholdPercent":50}`},
		{"更新空对象", http.MethodPatch, "/quota-alert-rules/" + uuid.NewString(), `{}`},
		{"更新非法 ID", http.MethodPatch, "/quota-alert-rules/not-a-uuid", `{"enabled":false}`},
		{"删除非法 ID", http.MethodDelete, "/quota-alert-rules/not-a-uuid", ``},
		{"非法 ruleId", http.MethodGet, "/quota-alerts?ruleId=bad", ``},
		{"非法 pageSize", http.MethodGet, "/quota-alerts?pageSize=0", ``},
		{"确认非法 ID", http.MethodPost, "/quota-alerts/not-a-uuid/ack", ``},
	} {
		t.Run(tc.name, func(t *testing.T) {
			response := quotaRequest(router, tc.method, tc.path, tc.body)
			if response.Code != http.StatusBadRequest {
				t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
			}
		})
	}
}

func TestAdminWithoutDatabase(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	for _, path := range []string{"/quota-alert-rules", "/quota-alerts"} {
		response := quotaRequest(router, http.MethodGet, path, "")
		if response.Code != http.StatusInternalServerError {
			t.Fatalf("%s status=%d body=%s", path, response.Code, response.Body.String())
		}
	}
	response := quotaRequest(router, http.MethodPost, "/quota-alert-rules",
		`{"scopeType":"all","thresholdPercent":80}`)
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("合法规则在空库入口应返回 500: %d %s", response.Code, response.Body.String())
	}
}

func TestAgentRequiresIdentity(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAgent(router)
	response := quotaRequest(router, http.MethodGet, "/billing/alerts", "")
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

func quotaRequest(router http.Handler, method, path, body string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)
	return response
}
