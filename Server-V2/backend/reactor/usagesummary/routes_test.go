package reactorusagesummary

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
)

func TestRoutesRegistered(t *testing.T) {
	router := chi.NewRouter()
	New().RegisterAgent(router)
	if !router.Match(chi.NewRouteContext(), http.MethodGet, "/desktop/usage/summary") {
		t.Fatal("路由未注册: GET /desktop/usage/summary")
	}
	if !router.Match(chi.NewRouteContext(), http.MethodGet, "/desktop/quota/me") {
		t.Fatal("路由未注册: GET /desktop/quota/me")
	}
}

func TestParseRange(t *testing.T) {
	now := time.Date(2026, 11, 28, 15, 0, 0, 0, time.Local)
	request := func(from, to string) *http.Request {
		req := httptest.NewRequest(http.MethodGet, "/desktop/usage/summary", nil)
		if from != "" {
			req.URL.RawQuery += "from=" + from
		}
		if to != "" {
			if req.URL.RawQuery != "" {
				req.URL.RawQuery += "&"
			}
			req.URL.RawQuery += "to=" + to
		}
		return req
	}

	t.Run("缺省回退本月", func(t *testing.T) {
		from, to, err := parseRange(request("", ""), now)
		if err != nil {
			t.Fatalf("缺省区间不应报错: %v", err)
		}
		if from.Month() != time.November || from.Day() != 1 {
			t.Fatalf("from 应为本月 1 号: %v", from)
		}
		if !to.Equal(now) {
			t.Fatalf("to 应为当前时间: %v", to)
		}
	})

	t.Run("显式 RFC3339", func(t *testing.T) {
		from, _, err := parseRange(request("2026-11-01T00:00:00Z", ""), now)
		if err != nil {
			t.Fatalf("显式区间不应报错: %v", err)
		}
		if from.Month() != time.November || from.Day() != 1 {
			t.Fatalf("from 解析错误: %v", from)
		}
	})

	t.Run("非法时间 400", func(t *testing.T) {
		_, _, err := parseRange(request("not-a-time", ""), now)
		if err == nil {
			t.Fatal("非法时间应返回错误")
		}
	})

	t.Run("to 早于 from 400", func(t *testing.T) {
		_, _, err := parseRange(
			request("2026-11-02T00:00:00Z", "2026-11-01T00:00:00Z"), now)
		if err == nil {
			t.Fatal("to <= from 应返回错误")
		}
	})
}
