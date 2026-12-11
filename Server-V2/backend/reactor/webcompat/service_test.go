package webcompat

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// isDesktopClient 决定 /auth/login 是否跳过 Web 端受众策略。
// 桌面端与 Web 管理台共用这个接口，误判会让受限账号登不进桌面端（或让 Web 端绕过策略）。
func TestIsDesktopClient(t *testing.T) {
	for _, tc := range []struct {
		name   string
		header string
		want   bool
	}{
		{name: "桌面端显式声明", header: "desktop", want: true},
		{name: "大小写不敏感", header: "Desktop", want: true},
		{name: "前后空格", header: "  desktop  ", want: true},
		{name: "浏览器不带该头", header: "", want: false},
		{name: "其他客户端值", header: "web", want: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "/auth/login", nil)
			if tc.header != "" {
				r.Header.Set("X-MAI-Client", tc.header)
			}
			if got := isDesktopClient(r); got != tc.want {
				t.Fatalf("isDesktopClient(%q)=%v want %v", tc.header, got, tc.want)
			}
		})
	}
}
