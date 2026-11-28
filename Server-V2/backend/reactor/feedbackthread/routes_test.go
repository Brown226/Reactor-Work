package reactorfeedbackthread

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

func TestRoutesRegistered(t *testing.T) {
	admin := chi.NewRouter()
	New().RegisterAdmin(admin)
	agent := chi.NewRouter()
	New().RegisterAgent(agent)

	for _, router := range []chi.Router{admin, agent} {
		for _, route := range []struct {
			method string
			path   string
		}{
			{http.MethodGet, "/feedback/11111111-1111-1111-1111-111111111111/messages"},
			{http.MethodPost, "/feedback/11111111-1111-1111-1111-111111111111/messages"},
		} {
			if !router.Match(chi.NewRouteContext(), route.method, route.path) {
				t.Fatalf("路由未注册: %s %s", route.method, route.path)
			}
		}
	}
}

func TestAdminRoutesValidateBeforeDatabase(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)

	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/feedback/not-a-uuid/messages", nil))
	if response.Code != http.StatusBadRequest {
		t.Fatalf("非法反馈 ID status=%d body=%s", response.Code, response.Body.String())
	}

	response = httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(
		http.MethodGet,
		"/feedback/"+uuid.NewString()+"/messages",
		nil,
	))
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("未初始化数据库 status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestAgentRequiresIdentityBeforeDatabase(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAgent(router)
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(
		http.MethodGet,
		"/feedback/"+uuid.NewString()+"/messages",
		nil,
	))
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("缺少身份 status=%d body=%s", response.Code, response.Body.String())
	}
}
