package reactorldap

import (
	"strings"
	"testing"

	"github.com/chaitin/MonkeyCode/monkeyai/backend/internal/config"
)

func TestOUPath(t *testing.T) {
	cases := []struct {
		name string
		dn   string
		want []string
	}{
		{
			name: "AD 多级 OU",
			dn:   `CN=张三,OU=设计管理部,OU=河北分公司,OU=cnpe,DC=cnpe,DC=cc`,
			want: []string{"cnpe", "河北分公司", "设计管理部"},
		},
		{
			name: "只有 DC",
			dn:   `CN=李四,DC=cnpe,DC=cc`,
			want: nil,
		},
		{
			name: "OU 值含逗号",
			dn:   `CN=王五,OU=Research\, East,DC=cnpe,DC=cc`,
			want: []string{"Research, East"},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ouPath(tc.dn)
			if len(got) != len(tc.want) {
				t.Fatalf("ouPath(%q)=%v, want %v", tc.dn, got, tc.want)
			}
			for index := range got {
				if got[index] != tc.want[index] {
					t.Fatalf("ouPath(%q)=%v, want %v", tc.dn, got, tc.want)
				}
			}
		})
	}
}

func TestNormalizeLogin(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{`CNPE\zhangsan`, "zhangsan"},
		{"  zhangsan  ", "zhangsan"},
		{"zhangsan@cnpe.cc", "zhangsan@cnpe.cc"},
	} {
		if got := normalizeLogin(tc.in); got != tc.want {
			t.Fatalf("normalizeLogin(%q)=%q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestLoginFilterEscapesInput(t *testing.T) {
	service := New(config.LDAPConfig{LoginAttr: "sAMAccountName", EmailAttr: "mail", UserFilter: "(objectClass=user)"}, nil)
	filter := service.loginFilter("a*b")
	if strings.Contains(filter, "a*b") {
		t.Fatalf("登录名未被 LDAP 转义: %s", filter)
	}
	if !strings.Contains(filter, `a\2ab`) {
		t.Fatalf("登录名转义结果不符合预期: %s", filter)
	}
}
