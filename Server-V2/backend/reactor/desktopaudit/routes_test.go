package reactordesktoppaudit

import (
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAdmin(router)
	New().RegisterAgent(router)
	for _, route := range []struct{ method, path string }{
		{http.MethodGet, "/desktop-audit"},
		{http.MethodPost, "/desktop/audit/batch"},
	} {
		if !router.Match(chi.NewRouteContext(), route.method, route.path) {
			t.Fatalf("路由未注册: %s %s", route.method, route.path)
		}
	}
}

func TestBatchValidationDoesNotRequireDatabase(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAgent(router)
	tooMany := make([]string, maxBatchEvents+1)
	for index := range tooMany {
		tooMany[index] = `{"eventId":"e` + strconv.Itoa(index) + `","ts":"2026-11-28T02:00:00Z","action":"tool_call"}`
	}
	cases := []string{
		`{}`,
		`{"events":{}}`,
		`{"events":null}`,
		`{"events":[],"uid":"other"}`,
		`{"events":[],"deptId":1}`,
		`{"events":[],"extra":true}`,
		`{"events":[],"batchId":1}`,
		`{"events":[` + strings.Join(tooMany, ",") + `]}`,
	}
	for _, body := range cases {
		request := httptest.NewRequest(http.MethodPost, "/desktop/audit/batch", strings.NewReader(body))
		recorder := httptest.NewRecorder()
		router.ServeHTTP(recorder, request)
		if recorder.Code != http.StatusBadRequest {
			t.Fatalf("body=%s status=%d %s", body, recorder.Code, recorder.Body.String())
		}
	}
}

func TestBatchRequiresIdentity(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAgent(router)
	request := httptest.NewRequest(http.MethodPost, "/desktop/audit/batch", strings.NewReader(`{"events":[]}`))
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusForbidden {
		t.Fatalf("status=%d %s", recorder.Code, recorder.Body.String())
	}
}

func TestParseListParams(t *testing.T) {
	params, err := parseListParams(httptest.NewRequest(http.MethodGet, "/desktop-audit", nil))
	if err != nil {
		t.Fatal(err)
	}
	if params.Page != 1 || params.PageSize != 20 {
		t.Fatalf("默认分页异常: %+v", params)
	}
	params, err = parseListParams(httptest.NewRequest(http.MethodGet,
		"/desktop-audit?page=2&pageSize=50&action=tool_call&uid=u1&from=2026-11-01&to=2026-11-28", nil))
	if err != nil {
		t.Fatal(err)
	}
	if params.Page != 2 || params.PageSize != 50 || params.Action != "tool_call" || params.UID != "u1" {
		t.Fatalf("筛选参数异常: %+v", params)
	}
	if params.From == nil || params.To == nil || params.From.After(*params.To) {
		t.Fatalf("时间参数异常: %+v", params)
	}
	for _, query := range []string{
		"page=0",
		"pageSize=1001",
		"page=x",
		"from=bad",
		"from=2026-11-29&to=2026-11-28",
	} {
		if _, err := parseListParams(httptest.NewRequest(http.MethodGet, "/desktop-audit?"+query, nil)); err == nil {
			t.Fatalf("非法参数未被拒绝: %s", query)
		}
	}
}
