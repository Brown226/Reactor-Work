package reactorskillmarket

import (
	"strings"
	"testing"
)

func curationStrPtr(value string) *string { return &value }

func TestNormalizeCurationIcon(t *testing.T) {
	serverPath := "/api/v1/skill-market/icons/6a590f60-922c-4f79-b0ce-0567f677c92e?v=1796869602314506100"
	cases := []struct {
		name    string
		value   *string
		want    string
		wantErr bool
	}{
		{"空值", nil, "", false},
		{"空白", curationStrPtr("  "), "", false},
		{"emoji", curationStrPtr("📊"), "📊", false},
		{"八字符", curationStrPtr("abcdefgh"), "abcdefgh", false},
		{"九字符", curationStrPtr("abcdefghi"), "", true},
		{"服务端相对路径", curationStrPtr(serverPath), serverPath, false},
		{"绝对地址", curationStrPtr("https://example.com/icon.png"), "https://example.com/icon.png", false},
		{"超长绝对地址", curationStrPtr("https://example.com/" + strings.Repeat("a", 500)), "", true},
		{"超长相对路径", curationStrPtr("/" + strings.Repeat("a", 512)), "", true},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			got, err := normalizeCurationIcon(test.value)
			if test.wantErr {
				if err == nil {
					t.Fatalf("应拒绝，实际返回 %q", *got)
				}
				return
			}
			if err != nil {
				t.Fatalf("不应拒绝: %v", err)
			}
			if test.want == "" {
				if got != nil {
					t.Fatalf("空值应返回 nil，实际 %q", *got)
				}
				return
			}
			if got == nil || *got != test.want {
				t.Fatalf("返回值不符: %v", got)
			}
		})
	}
}
