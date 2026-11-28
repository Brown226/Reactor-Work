package reactorplatformops

import (
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestParseWindow(t *testing.T) {
	now := time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		query  string
		rng    string
		length time.Duration
	}{
		{"", "7d", 7 * 24 * time.Hour},
		{"?range=24h", "24h", 24 * time.Hour},
		{"?range=7d", "7d", 7 * 24 * time.Hour},
		{"?range=30d", "30d", 30 * 24 * time.Hour},
	} {
		request := httptest.NewRequest(http.MethodGet, "/metrics/platform/overview"+tc.query, nil)
		window, err := parseWindow(request, now)
		if err != nil {
			t.Fatal(err)
		}
		if window.Range != tc.rng || !window.To.Equal(now) || !window.From.Equal(now.Add(-tc.length)) {
			t.Fatalf("窗口异常: %+v", window)
		}
	}
	if _, err := parseWindow(httptest.NewRequest(http.MethodGet, "/?range=90d", nil), now); err == nil {
		t.Fatal("非法 range 应报错")
	}
}

func TestParsePlatformFilter(t *testing.T) {
	for query, want := range map[string]string{
		"": "", "?platform=all": "", "?platform=desktop": "desktop",
		"?platform=WEB": "web", "?platform=untagged": "untagged",
	} {
		got, err := parsePlatformFilter(httptest.NewRequest(http.MethodGet, "/?"+strings.TrimPrefix(query, "?"), nil))
		if err != nil || got != want {
			t.Fatalf("%s: got=%q err=%v", query, got, err)
		}
	}
	if _, err := parsePlatformFilter(httptest.NewRequest(http.MethodGet, "/?platform=mobile", nil)); err == nil {
		t.Fatal("非法平台应报错")
	}
}

func TestParseLimitOffset(t *testing.T) {
	limit, offset, err := parseLimitOffset(httptest.NewRequest(http.MethodGet, "/", nil))
	if err != nil || limit != 50 || offset != 0 {
		t.Fatalf("默认分页异常: %d %d %v", limit, offset, err)
	}
	limit, offset, err = parseLimitOffset(httptest.NewRequest(http.MethodGet, "/?limit=500&offset=10", nil))
	if err != nil || limit != 500 || offset != 10 {
		t.Fatalf("显式分页异常: %d %d %v", limit, offset, err)
	}
	for _, query := range []string{"limit=0", "limit=501", "limit=x", "offset=-1", "offset=x"} {
		if _, _, err := parseLimitOffset(httptest.NewRequest(http.MethodGet, "/?"+query, nil)); err == nil {
			t.Fatalf("非法分页未被拒绝: %s", query)
		}
	}
}

func TestParseUUIDFilter(t *testing.T) {
	value := "00112233-4455-6677-8899-aabbccddeeff"
	got, err := parseUUIDFilter(httptest.NewRequest(http.MethodGet, "/?uid="+value, nil), "uid")
	if err != nil || got == nil || *got != value {
		t.Fatalf("UUID 过滤异常: %v %v", got, err)
	}
	if _, err := parseUUIDFilter(httptest.NewRequest(http.MethodGet, "/?uid=bad", nil), "uid"); err == nil {
		t.Fatal("非法 UUID 应报错")
	}
}

func TestParseMetricAndInterval(t *testing.T) {
	for query, want := range map[string]string{
		"": "", "?metric=active": "active", "?metric=requests": "requests",
		"?metric=tokens": "tokens", "?metric=credits": "credits", "?metric=cost": "credits",
	} {
		got, err := parseMetric(httptest.NewRequest(http.MethodGet, "/"+query, nil))
		if err != nil {
			t.Fatal(err)
		}
		if want == "" {
			want = "active"
		}
		if got != want {
			t.Fatalf("%s: got=%s want=%s", query, got, want)
		}
	}
	if _, err := parseMetric(httptest.NewRequest(http.MethodGet, "/?metric=users", nil)); err == nil {
		t.Fatal("非法 metric 应报错")
	}
	for query, want := range map[string]string{"": "day", "?interval=hour": "hour", "?interval=day": "day"} {
		got, err := parseInterval(httptest.NewRequest(http.MethodGet, "/"+query, nil))
		if err != nil || got != want {
			t.Fatalf("%s: got=%s err=%v", query, got, err)
		}
	}
	if _, err := parseInterval(httptest.NewRequest(http.MethodGet, "/?interval=week", nil)); err == nil {
		t.Fatal("非法 interval 应报错")
	}
}

func TestParseSearchAndPresenceWindow(t *testing.T) {
	search, err := parseSearch(httptest.NewRequest(http.MethodGet, "/?q=%20abc%20", nil))
	if err != nil || search != "abc" {
		t.Fatalf("搜索参数异常: %q %v", search, err)
	}
	if _, err := parseSearch(httptest.NewRequest(http.MethodGet, "/?q="+strings.Repeat("a", 201), nil)); err == nil {
		t.Fatal("超长搜索应报错")
	}
	for query, want := range map[string]int{"": 15, "?windowMinutes=1": 1, "?windowMinutes=240": 240} {
		got, err := parsePresenceWindow(httptest.NewRequest(http.MethodGet, "/"+query, nil))
		if err != nil || got != want {
			t.Fatalf("%s: got=%d err=%v", query, got, err)
		}
	}
	for _, query := range []string{"windowMinutes=0", "windowMinutes=241", "windowMinutes=x"} {
		if _, err := parsePresenceWindow(httptest.NewRequest(http.MethodGet, "/?"+query, nil)); err == nil {
			t.Fatalf("非法 windowMinutes 未被拒绝: %s", query)
		}
	}
}

func TestParseUsageGroupBy(t *testing.T) {
	for query, want := range map[string]string{
		"": "group", "?group_by=group": "group", "?group_by=model": "model",
		"?group_by=USER": "user", "?group_by=date": "date",
	} {
		got, err := parseUsageGroupBy(httptest.NewRequest(http.MethodGet, "/?"+strings.TrimPrefix(query, "?"), nil))
		if err != nil || got != want {
			t.Fatalf("%s: got=%q want=%q err=%v", query, got, want, err)
		}
	}
	if _, err := parseUsageGroupBy(httptest.NewRequest(http.MethodGet, "/?group_by=dept", nil)); err == nil {
		t.Fatal("非法 group_by 应报错")
	}
}

func TestParseUsageWindow(t *testing.T) {
	now := time.Date(2026, 11, 28, 12, 0, 0, 0, time.UTC)
	shanghai := time.FixedZone("Asia/Shanghai", 8*60*60)

	window, err := parseUsageWindow(httptest.NewRequest(http.MethodGet, "/", nil), now, shanghai)
	if err != nil || window.Range != "7d" || !window.To.Equal(now) {
		t.Fatalf("默认窗口异常: %+v %v", window, err)
	}

	window, err = parseUsageWindow(
		httptest.NewRequest(http.MethodGet, "/?from=2026-11-27&to=2026-11-28", nil),
		now,
		shanghai,
	)
	if err != nil || window.Range != "custom" ||
		window.From.Format(time.RFC3339) != "2026-11-26T16:00:00Z" ||
		window.To.Format(time.RFC3339) != "2026-11-28T16:00:00Z" {
		t.Fatalf("本地整日窗口异常: %+v %v", window, err)
	}

	window, err = parseUsageWindow(
		httptest.NewRequest(http.MethodGet, "/?from=2026-11-27T10:00:00Z&to=2026-11-28T10:00:00Z", nil),
		now,
		shanghai,
	)
	if err != nil || window.From.Format(time.RFC3339) != "2026-11-27T10:00:00Z" ||
		window.To.Format(time.RFC3339) != "2026-11-28T10:00:00Z" {
		t.Fatalf("RFC3339 窗口异常: %+v %v", window, err)
	}

	for _, query := range []string{
		"?from=2026-11-27",
		"?from=2026-11-28&to=2026-11-27",
		"?from=2026-11-27&to=2026-11-28T10:00:00Z",
		"?from=bad&to=2026-11-28",
		"?from=2024-01-01&to=2026-11-28",
	} {
		if _, err := parseUsageWindow(httptest.NewRequest(http.MethodGet, "/"+query, nil), now, shanghai); err == nil {
			t.Fatalf("非法自定义窗口未被拒绝: %s", query)
		}
	}
}

func TestCreditsAndSuccessRate(t *testing.T) {
	total := new(big.Rat)
	for _, value := range []string{"12.500000", "-2.000000", "0.000000"} {
		if err := addCredits(total, value); err != nil {
			t.Fatal(err)
		}
	}
	if got := formatCredits(total); got != "10.500000" {
		t.Fatalf("费用合计异常: %s", got)
	}
	if err := addCredits(total, "bad"); err == nil {
		t.Fatal("非法费用应报错")
	}
	for _, tc := range []struct {
		successful, completed int64
		want                  float64
	}{
		{0, 0, 0}, {1, 2, 0.5}, {2, 3, 0.6667}, {3, 2, 1},
	} {
		if got := successRate(tc.successful, tc.completed); got != tc.want {
			t.Fatalf("成功率异常: %d/%d=%v want=%v", tc.successful, tc.completed, got, tc.want)
		}
	}
}
